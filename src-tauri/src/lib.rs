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
//! 3. **Files enter only through a native dialog**, run here in Rust (see
//!    [`commands::library`] and [`commands::documents`]), so a path can only be
//!    one the user picked with their own hands. A renderer that lies about a
//!    path it was never given has nothing to lie with.
//!
//! ## Why the plugins are initialised the way they are
//!
//! Both plugins are called from Rust, through their own Rust APIs, from inside a
//! Luma command. That has a consequence worth stating: **no capability entry is
//! needed for either of them**. Tauri's ACL gates the *IPC commands* a plugin
//! registers, and the JS side never calls them — the renderer calls
//! `open_external`, and Rust calls the opener. The capability file therefore
//! lists Luma's own commands and nothing else, which means a plugin that
//! arrives with a dangerous default cannot be reached from the page by adding a
//! permission to a JSON file.
//!
//! The opener is additionally built with `open_js_links_on_click(false)`. Left
//! on, it injects a script that hands `<a target="_blank">` hrefs to the OS,
//! which would be a path from page content to an OS launch that never passes
//! through [`commands::system`] and its guard. It is the sort of default that is
//! reasonable for a notes app and wrong for one that renders metadata it did not
//! author.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod commands;
pub mod protocol;
pub mod state;
pub mod tool_run;

#[cfg(target_os = "linux")]
mod linux_icon;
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
        // See the module header: the JS link interception is off because every
        // external launch must go through `commands::system::open_external`.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        // The one place local bytes reach the WebView. Registered before the
        // app is built, because Tauri requires the scheme to exist when the
        // first WebView does.
        .register_asynchronous_uri_scheme_protocol(protocol::SCHEME, protocol::handle)
        .setup(move |app| {
            let cache_dir = app.path().app_cache_dir()?;
            let state = AppState::new(cache_dir);

            // The executable's own directory comes first in the search path, so
            // a build that ships ffmpeg beside the binary uses that one. See
            // `luma_media::tool` for why PATH is not consulted.
            let executable_dir = std::env::current_exe()
                .ok()
                .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf))
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            let tools = ToolPaths::locate(&executable_dir);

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

            app.manage(state);
            app.manage(tools);
            app.manage(startup);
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
            let state = handle.state::<AppState>();
            let opened = commands::library::open_paths(&state, paths);
            if !opened.is_empty() {
                let _ = handle.emit(commands::library::OPENED_EVENT, opened);
            }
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
