//! Luma's desktop shell: the whole of what runs outside the WebView.
//!
//! ## What this file is
//!
//! Wiring, and nothing else. It creates the shared state, resolves the media
//! tools once, registers the `luma://` scheme, and lists the commands the
//! renderer may call. Every decision it could have made lives one module down:
//! [`state`] owns what is held between commands, [`tool_run`] owns how a media
//! tool is executed, [`protocol`] owns how bytes reach a media element, and
//! [`commands`] owns the boundary itself. A `lib.rs` that grew logic would be a
//! `lib.rs` that had stopped being reviewable as a list.
//!
//! ## The three things that make the boundary
//!
//! 1. **`invoke_handler`, below, is the entire surface.** There is no dynamic
//!    dispatch, no command registry keyed by a string, and no way for the
//!    renderer to reach a function that is not in that list. § 66's "arbitrary
//!    command execution" is answered by there being nothing to execute: no
//!    command takes a program, a command line, or a shell string.
//! 2. **A path is only ever acted on if the user put it there.** *Playback* is
//!    named by the opaque id [`luma_stream::MediaRegistry`] minted, so the URL a
//!    media element is given carries no path at all. The commands that do take a
//!    path — `register_media`, `list_media_files`, `reveal_in_file_manager`,
//!    `probe_media`'s `{ path }` variant — each check that it sits inside a root
//!    the user granted, canonicalised so a symlink fails the check as well as a
//!    `..`. `commands/mod.rs` states the rule in full, including why a scan
//!    cannot use ids and has to take the path-shaped route.
//! 3. **Grants originate outside the renderer.** Rust handles the native
//!    picker, drag and drop, launch arguments and persisted grants. External
//!    links go through the guarded Rust command, with no JS opener plugin.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod commands;
pub mod grants;
pub mod media_server;
pub mod protocol;
pub mod state;
pub mod tool_run;

#[cfg(target_os = "linux")]
mod linux_icon;
#[cfg(target_os = "linux")]
mod linux_mpv;
#[cfg(target_os = "linux")]
mod linux_window;

#[cfg(not(target_os = "android"))]
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[cfg(not(target_os = "android"))]
use crate::commands::library::StartupMedia;
#[cfg(not(target_os = "android"))]
use crate::state::AppState;
#[cfg(not(target_os = "android"))]
use crate::tool_run::ToolPaths;

/// Android uses the WebView document picker and File/Blob playback. Avoid
/// initializing desktop command handlers, filesystem tools or GTK plugins.
#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("Luma could not start");
}

/// Build and run the desktop application.
#[cfg(not(target_os = "android"))]
///
/// Called from `main.rs`, which does nothing else — keeping the entry point this
/// thin is what lets the desktop build and the mobile-capable lib coexist, and
/// it is why `cargo test` here links a library rather than an application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    linux_icon::configure();
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let (context, deferred) = {
        let mut context = context;
        let deferred = linux_window::defer_main_window(&mut context);
        (context, deferred)
    };

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Fallback for platforms where the loopback server could not start.
        .register_asynchronous_uri_scheme_protocol(protocol::SCHEME, protocol::handle)
        .setup(move |app| {
            let cache_dir = app.path().app_cache_dir()?;
            let data_dir = app.path().app_local_data_dir().ok();
            let state = AppState::with_data_dir(cache_dir, data_dir);
            match media_server::MediaServerHandle::start(std::sync::Arc::clone(&state.registry)) {
                Ok(server) => state.attach_media_server(server),
                Err(err) => eprintln!("Luma loopback media server failed to start: {err}"),
            }

            // Never fall back to `.` (CWD) when `current_exe` fails — searching
            // an untrusted working directory would reintroduce binary hijacking.
            let executable_dir = std::env::current_exe()
                .ok()
                .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf));
            let tools = ToolPaths::locate_opt(executable_dir.as_deref());

            // § 48: a file manager launching Luma with a path. Read here rather
            // than in the renderer, because an argument is a path from outside
            // the window and the renderer must never be the thing that names
            // one. The files are registered now and collected by the frontend
            // once it is ready; see `StartupMedia` for why that is a pull.
            let launched_with = commands::library::files_from_arguments(std::env::args_os());
            let startup = StartupMedia::default();
            if !launched_with.is_empty() {
                startup.put(commands::library::open_paths(&state, launched_with));
            }

            let mpv_host =
                commands::mpv::MpvHost::initialize(app.handle().clone(), executable_dir.as_deref());
            #[cfg(target_os = "linux")]
            mpv_host.attach_linux_surface(app);

            app.manage(state);
            app.manage(tools);
            app.manage(startup);
            app.manage(mpv_host);
            #[cfg(target_os = "linux")]
            if deferred {
                linux_window::show_with_kwin_frame(app)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Opening files. The dialogs run here; see `commands::library`.
            commands::library::pick_and_grant_folder,
            commands::library::pick_and_open_files,
            commands::library::register_media,
            commands::library::close_media,
            commands::library::granted_folders,
            commands::library::granted_state,
            commands::library::revoke_granted_folder,
            commands::library::revoke_granted_file,
            commands::library::clear_persisted_grants,
            commands::library::set_persist_grants,
            commands::library::list_media_files,
            commands::library::take_startup_media,
            // Media tools, run as short jobs with progress events.
            commands::media::probe_media,
            commands::media::generate_thumbnail,
            commands::media::generate_waveform,
            commands::media::start_remux,
            commands::media::start_transcode,
            commands::media::cancel_job,
            // What this build can run, and what version it is. See `media_tools`
            // for why `probeEngine` has to be answered from this side.
            commands::media::media_tools,
            commands::media::media_tool_versions,
            // The dialogs and document reads that are not about media: a
            // subtitle or playlist to read, one already open to re-read (a drop,
            // § 三十七), a document to write, a question to ask.
            commands::documents::pick_and_read_text,
            commands::documents::read_text_source,
            commands::documents::save_text,
            commands::documents::confirm,
            // The operating system, in the ways Luma acts on it and the two it
            // only asks about.
            commands::system::open_external,
            commands::system::reveal_in_file_manager,
            commands::system::platform_info,
            commands::system::home_directory,
            commands::system::is_window_fullscreen,
            commands::system::set_window_fullscreen,
            // Native libmpv decoding & OpenGL overlay engine.
            commands::mpv::mpv_status,
            commands::mpv::mpv_snapshot,
            commands::mpv::mpv_load,
            commands::mpv::mpv_command,
            commands::mpv::mpv_set_viewport,
            commands::mpv::mpv_set_video_transform,
            commands::mpv::mpv_set_options,
            commands::mpv::mpv_capture_frame,
        ]);

    let app = match builder.build(context) {
        Ok(app) => app,
        Err(error) => {
            // A window that cannot be created is not something a user can act
            // on, and there is no UI to report it in. Printing it is the only
            // honest option, and exiting non-zero is what makes it visible to a
            // launcher rather than looking like a silent no-op.
            eprintln!("Luma could not start: {error}");
            std::process::exit(1);
        }
    };

    app.run(|handle, event| match event {
        // § 48: files dropped on the window. Handled here, in the event loop,
        // for the same reason the command line is: a dropped path is a path
        // from outside the window, and the renderer must never be the thing that
        // names one. The user's gesture is the grant; what crosses into the page
        // is the id.
        RunEvent::WindowEvent {
            event: WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }),
            ..
        } => {
            let app_handle = handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app_handle.state::<AppState>();
                let opened = commands::library::open_paths(&state, paths);
                if !opened.is_empty() {
                    let _ = app_handle.emit(commands::library::OPENED_EVENT, opened);
                }
            });
        }

        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .collect();
            let opened = commands::library::open_paths(&handle.state::<AppState>(), paths);
            if let Some(files) = handle.state::<StartupMedia>().receive(opened) {
                let _ = handle.emit("luma://launch", files);
            }
        }

        RunEvent::Exit => {
            handle.state::<commands::mpv::MpvHost>().shutdown();
            let state = handle.state::<AppState>();
            // Order matters. A running transcode holds open files inside the
            // session directory, and on Windows removing a directory with an
            // open handle in it fails — so the jobs are stopped first and the
            // sweep second. Both are best-effort: this runs on the way out, and
            // an app that refused to exit because it could not delete a
            // thumbnail would be worse than one that left it.
            state.cancel_all();
            state.sweep();
        }

        _ => {}
    });
}
