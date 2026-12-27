//! Safe, dynamically-loaded `libmpv` playback core and OpenGL render bridge.
//!
//! If `libmpv` is missing from the host or bundle, [`probe_availability`] and
//! [`MpvCore::new`] return cleanly without aborting so Luma can fall back to
//! the system WebView engine seamlessly.

#![warn(missing_docs)]

mod ffi;

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ffi::{
    ensure_c_numeric_locale, gl_get_proc_address_trampoline, GlLoader, MpvApi, MpvEventEndFile,
    MpvEventProperty, MpvEventStartFile, MpvHandle, MpvOpenGlFbo, MpvOpenGlInitParams,
    MpvRenderContext, MpvRenderParam, MPV_END_FILE_REASON_EOF, MPV_END_FILE_REASON_ERROR,
    MPV_END_FILE_REASON_QUIT, MPV_END_FILE_REASON_STOP, MPV_ERROR_SUCCESS, MPV_EVENT_END_FILE,
    MPV_EVENT_FILE_LOADED, MPV_EVENT_NONE, MPV_EVENT_PLAYBACK_RESTART, MPV_EVENT_PROPERTY_CHANGE,
    MPV_EVENT_SEEK, MPV_EVENT_SHUTDOWN, MPV_EVENT_START_FILE, MPV_EVENT_VIDEO_RECONFIG,
    MPV_FORMAT_DOUBLE, MPV_FORMAT_FLAG, MPV_FORMAT_INT64, MPV_FORMAT_NONE,
    MPV_RENDER_API_TYPE_OPENGL, MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
    MPV_RENDER_PARAM_FLIP_Y, MPV_RENDER_PARAM_INVALID, MPV_RENDER_PARAM_OPENGL_FBO,
    MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, MPV_RENDER_PARAM_SKIP_RENDERING, MPV_RENDER_UPDATE_FRAME,
};

/// Availability and runtime version details for the native `libmpv` engine.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvAvailability {
    /// Whether `libmpv` was successfully loaded.
    pub available: bool,
    /// Human-readable mpv version (e.g. `mpv 0.42.0`).
    pub version: Option<String>,
    /// Client C API version (e.g. `2.6`).
    pub api_version: Option<String>,
    /// Resolved dynamic library path or soname.
    pub library_path: Option<String>,
    /// Whether hardware decoding (`hwdec=auto-safe`) can be requested.
    pub hwdec_supported: bool,
    /// Whether the native OpenGL render surface has been initialized.
    pub render_ready: bool,
}

/// Normalized track record read from mpv's `track-list` property.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MpvTrack {
    /// Numeric mpv track id (`1`, `2`, ...).
    pub id: i64,
    /// Track type (`"video"`, `"audio"`, `"sub"`).
    pub track_type: String,
    /// Optional human title from container metadata.
    pub title: Option<String>,
    /// Optional BCP-47 / ISO language tag.
    pub lang: Option<String>,
    /// Decoder / codec name (e.g. `hevc`, `eac3`, `ass`, `hdmv_pgs_subtitle`).
    pub codec: Option<String>,
    /// Whether this track is currently selected.
    pub selected: bool,
    /// Whether the container marked this track as default.
    pub default: bool,
    /// Whether the container marked this track as forced.
    pub forced: bool,
    /// Whether the track is external.
    pub external: bool,
    /// Whether the track is an attached cover-art image rather than video.
    pub image: bool,
    /// Video width in pixels when known.
    pub width: Option<i64>,
    /// Video height in pixels when known.
    pub height: Option<i64>,
    /// Video frame rate when known.
    pub fps: Option<f64>,
    /// Audio channel count when known.
    pub channels: Option<i64>,
    /// Audio sample rate in Hz when known.
    pub sample_rate: Option<i64>,
}

/// Normalized chapter marker read from mpv's `chapter-list`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MpvChapter {
    /// Stable synthetic chapter identifier (`ch-0`, `ch-1`, ...).
    pub id: String,
    /// Chapter title.
    pub title: String,
    /// Chapter start time in seconds.
    pub start_time: f64,
    /// Optional chapter end time in seconds.
    pub end_time: Option<f64>,
}

/// Complete playback state snapshot queried from a running `MpvCore`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MpvSnapshot {
    /// Current state (`idle`, `loading`, `buffering`, `playing`, `paused`, `ended`).
    pub status: String,
    /// Current playback time in seconds.
    pub position: f64,
    /// Media duration in seconds when known and finite.
    pub duration: Option<f64>,
    /// End of buffered demuxer cache in seconds when known.
    pub buffered_end: Option<f64>,
    /// Linear volume (`0.0..=1.0`).
    pub volume: f64,
    /// Whether audio output is muted.
    pub muted: bool,
    /// Playback speed multiplier (`0.25..=4.0`).
    pub rate: f64,
    /// Active video width in pixels.
    pub width: Option<i64>,
    /// Active video height in pixels.
    pub height: Option<i64>,
    /// Active video codec name.
    pub video_codec: Option<String>,
    /// Active audio codec name.
    pub audio_codec: Option<String>,
    /// Container demuxer format name.
    pub file_format: Option<String>,
    /// Active audio track id (`aid`), if selected.
    pub active_audio_id: Option<i64>,
    /// Active primary subtitle track id (`sid`), if selected.
    pub active_sub_id: Option<i64>,
    /// Active secondary subtitle track id (`secondary-sid`), if selected.
    pub active_secondary_sub_id: Option<i64>,
    /// Container tracks reported by mpv.
    pub tracks: Vec<MpvTrack>,
    /// Container chapters reported by mpv.
    pub chapters: Vec<MpvChapter>,
}

/// Asynchronous events emitted by the mpv event-loop thread.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum MpvEvent {
    /// Playback lifecycle status changed (`idle`, `loading`, `buffering`, `playing`, `paused`, `ended`).
    StateChanged {
        /// New normalized playback status string.
        status: String,
    },
    /// Throttled playback position and cache progress update.
    TimeUpdate {
        /// Current playback time in seconds.
        position: f64,
        /// Duration in seconds when known.
        duration: Option<f64>,
        /// Buffered end timestamp in seconds when known.
        buffered_end: Option<f64>,
    },
    /// Media headers parsed and decoding started.
    MediaLoaded {
        /// Duration in seconds when known.
        duration: Option<f64>,
        /// Video width in pixels when present.
        width: Option<i64>,
        /// Video height in pixels when present.
        height: Option<i64>,
        /// Video codec name.
        video_codec: Option<String>,
        /// Audio codec name.
        audio_codec: Option<String>,
        /// Container format name.
        file_format: Option<String>,
        /// Normalized track list.
        tracks: Vec<MpvTrack>,
        /// Normalized chapter list.
        chapters: Vec<MpvChapter>,
        /// Currently selected audio track id.
        active_audio_id: Option<i64>,
        /// Currently selected primary subtitle track id.
        active_sub_id: Option<i64>,
        /// Currently selected secondary subtitle track id.
        active_secondary_sub_id: Option<i64>,
    },
    /// Track list or active track selection changed.
    TracksChanged {
        /// Updated track list.
        tracks: Vec<MpvTrack>,
        /// Currently selected audio track id.
        active_audio_id: Option<i64>,
        /// Currently selected primary subtitle track id.
        active_sub_id: Option<i64>,
        /// Currently selected secondary subtitle track id.
        active_secondary_sub_id: Option<i64>,
    },
    /// Volume or mute state changed.
    VolumeChanged {
        /// Linear volume (`0.0..=1.0`).
        volume: f64,
        /// Whether audio output is muted.
        muted: bool,
    },
    /// Playback speed changed.
    RateChanged {
        /// Playback rate multiplier.
        rate: f64,
    },
    /// Playback naturally reached EOF.
    Ended,
    /// Playback failed with a libmpv error.
    Error {
        /// Human-readable libmpv error message.
        message: String,
        /// Raw libmpv error code.
        code: i32,
    },
}

/// Initialization parameters for [`MpvCore`].
#[derive(Debug, Clone)]
pub struct MpvInitConfig {
    /// Video output driver (`"libmpv"` for embedded OpenGL, `"null"` for headless tests).
    pub vo: &'static str,
    /// Optional audio output driver override (`None` = OS default, `Some("null")` for tests).
    pub ao: Option<&'static str>,
    /// Whether hardware decoding (`hwdec=auto-safe`) is initially enabled.
    pub hwdec: bool,
}

impl Default for MpvInitConfig {
    fn default() -> Self {
        Self {
            vo: "libmpv",
            ao: None,
            hwdec: true,
        }
    }
}

/// Probe whether `libmpv` can be dynamically loaded on this machine.
pub fn probe_availability(executable_dir: Option<&Path>) -> MpvAvailability {
    match MpvApi::load(executable_dir) {
        Ok((api, library_path)) => {
            // SAFETY: `mpv_client_api_version` is a pure read-only getter.
            let raw_ver = unsafe { (api.client_api_version)() };
            let major = (raw_ver >> 16) & 0xffff;
            let minor = raw_ver & 0xffff;
            let api_version = format!("{major}.{minor}");

            // Query full mpv version string if a quick handle can be created.
            ensure_c_numeric_locale();
            let version = unsafe {
                let handle = (api.create)();
                if handle.is_null() {
                    None
                } else {
                    let v = get_property_string_raw(&api, handle, "mpv-version");
                    (api.terminate_destroy)(handle);
                    v
                }
            };

            MpvAvailability {
                available: true,
                version,
                api_version: Some(api_version),
                library_path: Some(library_path),
                hwdec_supported: true,
                render_ready: false,
            }
        }
        Err(_) => MpvAvailability {
            available: false,
            version: None,
            api_version: None,
            library_path: None,
            hwdec_supported: false,
            render_ready: false,
        },
    }
}

struct SendMpvHandle(*mut MpvHandle);
// SAFETY: libmpv client API is explicitly thread-safe per `/usr/include/mpv/client.h`.
unsafe impl Send for SendMpvHandle {}
unsafe impl Sync for SendMpvHandle {}

struct RenderState {
    ctx: *mut MpvRenderContext,
    _gl_loader: Box<GlLoader>,
    update_cb_ptr: *mut UpdateCallbackBox,
}

// SAFETY: Access to `RenderState` is serialized by `Mutex`, and all GL calls
// are documented to run on the thread holding the current GL context.
unsafe impl Send for RenderState {}

struct UpdateCallbackBox {
    callback: Box<dyn Fn() + Send + Sync + 'static>,
}

unsafe extern "C" fn render_update_trampoline(cb_ctx: *mut c_void) {
    if cb_ctx.is_null() {
        return;
    }
    // Catch panics so we never unwind across an FFI boundary.
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let wrapper = unsafe { &*(cb_ctx as *const UpdateCallbackBox) };
        (wrapper.callback)();
    }));
}

struct MpvShared {
    api: Arc<MpvApi>,
    handle: SendMpvHandle,
    render: Mutex<Option<RenderState>>,
    render_ready: AtomicBool,
    shutdown: AtomicBool,
    // Commands may run on blocking workers while the main window closes.
    client_calls: RwLock<()>,
    library_path: String,
    api_version: String,
    mpv_version: Option<String>,
}

/// Safe, thread-safe controller for an embedded `libmpv` instance.
pub struct MpvCore {
    shared: Arc<MpvShared>,
    event_thread: Mutex<Option<JoinHandle<()>>>,
}

const OBS_PAUSE: u64 = 1;
const OBS_PAUSED_FOR_CACHE: u64 = 2;
const OBS_CORE_IDLE: u64 = 3;
const OBS_TIME_POS: u64 = 4;
const OBS_DURATION: u64 = 5;
const OBS_VOLUME: u64 = 6;
const OBS_MUTE: u64 = 7;
const OBS_SPEED: u64 = 8;
const OBS_TRACK_COUNT: u64 = 9;
const OBS_AID: u64 = 10;
const OBS_SID: u64 = 11;
const OBS_SECONDARY_SID: u64 = 12;

impl MpvCore {
    /// Load `libmpv`, initialize a hardened playback core, and start the event loop.
    pub fn new<F>(
        executable_dir: Option<&Path>,
        config: MpvInitConfig,
        on_event: F,
    ) -> Result<Self, String>
    where
        F: Fn(i64, MpvEvent) + Send + Sync + 'static,
    {
        let (api, library_path) = MpvApi::load(executable_dir)?;
        ensure_c_numeric_locale();

        // SAFETY: `LC_NUMERIC=C` has been set and `mpv_create` allocates a new core.
        let handle = unsafe { (api.create)() };
        if handle.is_null() {
            return Err("mpv_create returned null".to_string());
        }

        // Security-hardened embedded defaults: no external or built-in Lua scripts,
        // no ytdl subprocesses, no user config files, no built-in OSD/OSC/keyboard hijack.
        // `gpu-hwdec-interop=no` + copy-back hwdec prevents libmpv from probing CUDA
        // (which forks `nvidia-modprobe` on non-NVIDIA Linux machines) or stalling on
        // missing Wayland/X11 native display interop handles during `GtkGLArea` realize.
        let hwdec_value = preferred_hwdec_value(config.hwdec);
        // Luma grants access to specific files. A container must not expand
        // that grant to a referenced playlist, an adjacent file or a script.
        for (name, value) in [
            ("config", "no"),
            ("load-scripts", "no"),
            ("ytdl", "no"),
            ("autoload-files", "no"),
            ("access-references", "no"),
            ("load-unsafe-playlists", "no"),
            ("tls-verify", "yes"),
        ] {
            if set_option_string_raw(&api, handle, name, value) < MPV_ERROR_SUCCESS {
                unsafe { (api.terminate_destroy)(handle) };
                return Err(format!("Cannot set required mpv option {name}"));
            }
        }
        let base_options = [
            ("vo", config.vo),
            ("network-timeout", "15"),
            ("load-stats-overlay", "no"),
            ("load-console", "no"),
            ("load-select", "no"),
            ("load-positioning", "no"),
            ("load-commands", "no"),
            ("load-context-menu", "no"),
            ("load-auto-profiles", "no"),
            ("osc", "no"),
            ("osd-level", "0"),
            ("input-default-bindings", "no"),
            ("input-vo-keyboard", "no"),
            ("input-cursor", "no"),
            ("idle", "yes"),
            ("keep-open", "no"),
            ("sub-auto", "no"),
            ("video-timing-offset", "0"),
            ("audio-client-name", "Luma"),
            ("gpu-hwdec-interop", "no"),
            ("hwdec", hwdec_value),
        ];

        for (key, value) in base_options {
            let _ = set_option_string_raw(&api, handle, key, value);
        }
        if let Some(ao) = config.ao {
            let _ = set_option_string_raw(&api, handle, "ao", ao);
        }

        // SAFETY: Handle was created above and options are set.
        let init_rc = unsafe { (api.initialize)(handle) };
        if init_rc < MPV_ERROR_SUCCESS {
            let msg = api.error_message(init_rc);
            unsafe { (api.terminate_destroy)(handle) };
            return Err(format!("mpv_initialize failed: {msg}"));
        }

        let raw_ver = unsafe { (api.client_api_version)() };
        let api_version = format!("{}.{}", (raw_ver >> 16) & 0xffff, raw_ver & 0xffff);
        let mpv_version = get_property_string_raw(&api, handle, "mpv-version");

        // Register property observations for reactive frontend updates.
        let observed: [(u64, &str, c_int); 12] = [
            (OBS_PAUSE, "pause", MPV_FORMAT_FLAG),
            (OBS_PAUSED_FOR_CACHE, "paused-for-cache", MPV_FORMAT_FLAG),
            (OBS_CORE_IDLE, "core-idle", MPV_FORMAT_FLAG),
            (OBS_TIME_POS, "time-pos", MPV_FORMAT_DOUBLE),
            (OBS_DURATION, "duration", MPV_FORMAT_DOUBLE),
            (OBS_VOLUME, "volume", MPV_FORMAT_DOUBLE),
            (OBS_MUTE, "mute", MPV_FORMAT_FLAG),
            (OBS_SPEED, "speed", MPV_FORMAT_DOUBLE),
            (OBS_TRACK_COUNT, "track-list/count", MPV_FORMAT_INT64),
            (OBS_AID, "aid", MPV_FORMAT_NONE),
            (OBS_SID, "sid", MPV_FORMAT_NONE),
            (OBS_SECONDARY_SID, "secondary-sid", MPV_FORMAT_NONE),
        ];
        for (userdata, name, fmt) in observed {
            if let Ok(cname) = CString::new(name) {
                unsafe {
                    (api.observe_property)(handle, userdata, cname.as_ptr(), fmt);
                }
            }
        }

        let shared = Arc::new(MpvShared {
            api,
            handle: SendMpvHandle(handle),
            render: Mutex::new(None),
            render_ready: AtomicBool::new(false),
            shutdown: AtomicBool::new(false),
            client_calls: RwLock::new(()),
            library_path,
            api_version,
            mpv_version,
        });

        let thread_shared = Arc::clone(&shared);
        let join = thread::Builder::new()
            .name("luma-mpv-events".to_string())
            .spawn(move || run_event_loop(thread_shared, on_event))
            .map_err(|err| {
                // The event thread never started and there are no clients yet.
                unsafe { (shared.api.terminate_destroy)(handle) };
                format!("failed to spawn mpv event loop: {err}")
            })?;

        Ok(Self {
            shared,
            event_thread: Mutex::new(Some(join)),
        })
    }

    /// Return current availability & runtime info including whether GL rendering is ready.
    ///
    /// Strictly lock-free so synchronous status checks can never contend with GL rendering.
    pub fn availability(&self) -> MpvAvailability {
        MpvAvailability {
            available: !self.shared.shutdown.load(Ordering::Acquire),
            version: self.shared.mpv_version.clone(),
            api_version: Some(self.shared.api_version.clone()),
            library_path: Some(self.shared.library_path.clone()),
            hwdec_supported: true,
            render_ready: self.shared.render_ready.load(Ordering::Acquire),
        }
    }

    /// Initialize libmpv's OpenGL render context on the thread with a current GL context.
    pub fn init_gl_renderer<F>(&self, on_update: F) -> Result<(), String>
    where
        F: Fn() + Send + Sync + 'static,
    {
        let mut guard = self
            .shared
            .render
            .lock()
            .map_err(|_| "render lock poisoned".to_string())?;
        if self.shared.shutdown.load(Ordering::Acquire) {
            return Err("mpv core is shut down".to_string());
        }
        if guard.is_some() {
            return Ok(());
        }

        let gl_loader = Box::new(GlLoader::load());
        let gl_loader_ptr: *const GlLoader = &*gl_loader;

        let mut gl_init = MpvOpenGlInitParams {
            get_proc_address: Some(gl_get_proc_address_trampoline),
            get_proc_address_ctx: gl_loader_ptr as *mut c_void,
        };

        let mut params = [
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_API_TYPE,
                data: MPV_RENDER_API_TYPE_OPENGL.as_ptr() as *mut c_void,
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
                data: (&mut gl_init as *mut MpvOpenGlInitParams).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_INVALID,
                data: std::ptr::null_mut(),
            },
        ];

        let mut ctx: *mut MpvRenderContext = std::ptr::null_mut();
        // SAFETY: Caller guarantees an OpenGL context is current on this thread.
        let rc = unsafe {
            (self.shared.api.render_context_create)(
                &mut ctx,
                self.shared.handle.0,
                params.as_mut_ptr(),
            )
        };
        if rc < MPV_ERROR_SUCCESS || ctx.is_null() {
            return Err(format!(
                "mpv_render_context_create failed: {}",
                self.shared.api.error_message(rc)
            ));
        }

        let cb_box = Box::into_raw(Box::new(UpdateCallbackBox {
            callback: Box::new(on_update),
        }));

        // SAFETY: `cb_box` remains alive until `free_gl_renderer` clears the callback and frees `ctx`.
        unsafe {
            (self.shared.api.render_context_set_update_callback)(
                ctx,
                Some(render_update_trampoline),
                cb_box.cast::<c_void>(),
            );
        }

        *guard = Some(RenderState {
            ctx,
            _gl_loader: gl_loader,
            update_cb_ptr: cb_box,
        });
        self.shared.render_ready.store(true, Ordering::Release);
        Ok(())
    }

    /// Render the current video frame into the currently bound OpenGL framebuffer.
    ///
    /// Must only be called on the thread holding the same GL context that called
    /// [`Self::init_gl_renderer`] (e.g., inside `GtkGLArea::connect_render`).
    pub fn render_gl_frame(&self, pixel_width: i32, pixel_height: i32) -> Result<(), String> {
        let guard = self
            .shared
            .render
            .lock()
            .map_err(|_| "render lock poisoned".to_string())?;
        let Some(state) = guard.as_ref() else {
            return Ok(());
        };

        let w = pixel_width.max(1);
        let h = pixel_height.max(1);

        // Drain pending render flags before drawing.
        unsafe {
            let _ = (self.shared.api.render_context_update)(state.ctx);
        }

        let fbo_id = state._gl_loader.current_fbo();
        let mut fbo = MpvOpenGlFbo {
            fbo: fbo_id,
            w,
            h,
            internal_format: 0,
        };
        let mut flip_y: c_int = 1;
        let mut block_for_target_time: c_int = 0;

        let mut params = [
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_OPENGL_FBO,
                data: (&mut fbo as *mut MpvOpenGlFbo).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_FLIP_Y,
                data: (&mut flip_y as *mut c_int).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                data: (&mut block_for_target_time as *mut c_int).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_INVALID,
                data: std::ptr::null_mut(),
            },
        ];

        let rc = unsafe { (self.shared.api.render_context_render)(state.ctx, params.as_mut_ptr()) };
        if rc < MPV_ERROR_SUCCESS {
            return Err(self.shared.api.error_message(rc));
        }
        Ok(())
    }

    /// Drain pending mpv render updates without drawing when the video viewport is hidden
    /// (e.g. background MiniPlayerBar or audio-only screen).
    ///
    /// Prevents mpv's VO frame queue from backing up and stalling subsequent control commands.
    /// Caller must have the GL context current on this thread.
    pub fn skip_gl_frame_if_needed(&self) {
        let Ok(guard) = self.shared.render.lock() else {
            return;
        };
        let Some(state) = guard.as_ref() else {
            return;
        };
        let flags = unsafe { (self.shared.api.render_context_update)(state.ctx) };
        if (flags & MPV_RENDER_UPDATE_FRAME) == 0 {
            return;
        }
        let mut skip_rendering: c_int = 1;
        let mut block_for_target_time: c_int = 0;
        let mut params = [
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_SKIP_RENDERING,
                data: (&mut skip_rendering as *mut c_int).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                data: (&mut block_for_target_time as *mut c_int).cast::<c_void>(),
            },
            MpvRenderParam {
                r#type: MPV_RENDER_PARAM_INVALID,
                data: std::ptr::null_mut(),
            },
        ];
        unsafe {
            let _ = (self.shared.api.render_context_render)(state.ctx, params.as_mut_ptr());
        }
    }

    /// Free the OpenGL render context. Must be called before destroying the GL context or core.
    pub fn free_gl_renderer(&self) {
        let mut render = self.shared.render.lock().unwrap_or_else(|e| e.into_inner());
        self.shared.render_ready.store(false, Ordering::Release);
        if let Some(state) = render.take() {
            // SAFETY: Detach update callback before freeing context, then reclaim the Box.
            unsafe {
                (self.shared.api.render_context_set_update_callback)(
                    state.ctx,
                    None,
                    std::ptr::null_mut(),
                );
                (self.shared.api.render_context_free)(state.ctx);
                if !state.update_cb_ptr.is_null() {
                    drop(Box::from_raw(state.update_cb_ptr));
                }
            }
        }
    }

    /// Load a validated local file path or network stream URL.
    /// Returns the unique libmpv playlist entry id used by the event loop.
    pub fn load_target(&self, target: &str, autoplay: bool) -> Result<i64, String> {
        self.set_flag_property("pause", !autoplay)?;
        self.run_command(&["loadfile", target, "replace"])?;
        // The shell serializes replacement and stop. Only a single entry can
        // exist here, as automatic references and playlists are disabled.
        let _call = self.client_call()?;
        get_property_i64_raw(&self.shared.api, self.shared.handle.0, "playlist/0/id")
            .ok_or_else(|| "mpv did not register a playlist entry".to_string())
    }

    /// Start or resume playback.
    pub fn play(&self) -> Result<(), String> {
        self.set_flag_property("pause", false)
    }

    /// Pause playback.
    pub fn pause(&self) -> Result<(), String> {
        self.set_flag_property("pause", true)
    }

    /// Stop playback and enter idle mode.
    pub fn stop(&self) -> Result<(), String> {
        self.run_command(&["stop"])
    }

    /// Seek to an absolute timestamp in seconds.
    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        let clamped = if seconds.is_finite() {
            seconds.max(0.0)
        } else {
            0.0
        };
        let value = format!("{clamped:.3}");
        self.run_command(&["seek", &value, "absolute"])
    }

    /// Step forward (`delta > 0`) or backward (`delta < 0`) by single video frames.
    pub fn step_frames(&self, delta: i32) -> Result<(), String> {
        let steps = delta.unsigned_abs().min(30);
        let cmd = if delta >= 0 {
            "frame-step"
        } else {
            "frame-back-step"
        };
        for _ in 0..steps {
            self.run_command(&[cmd])?;
        }
        Ok(())
    }

    /// Set linear audio volume (`0.0..=1.0`, mapped to mpv `0..=100`).
    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        let pct = (volume.clamp(0.0, 1.0) * 100.0).round();
        self.set_double_property("volume", pct)
    }

    /// Set mute flag.
    pub fn set_muted(&self, muted: bool) -> Result<(), String> {
        self.set_flag_property("mute", muted)
    }

    /// Set playback speed multiplier (`0.25..=4.0`).
    pub fn set_rate(&self, rate: f64) -> Result<(), String> {
        let clamped = if rate.is_finite() {
            rate.clamp(0.25, 4.0)
        } else {
            1.0
        };
        self.set_double_property("speed", clamped)
    }

    /// Select an audio track by numeric mpv id, or disable audio with `None`.
    pub fn select_audio_track(&self, id: Option<i64>) -> Result<(), String> {
        let value = id
            .map(|v| v.to_string())
            .unwrap_or_else(|| "no".to_string());
        self.set_string_property("aid", &value)
    }

    /// Select a primary or secondary embedded subtitle track, or disable with `None`.
    pub fn select_subtitle_track(&self, id: Option<i64>, secondary: bool) -> Result<(), String> {
        let prop = if secondary { "secondary-sid" } else { "sid" };
        let value = id
            .map(|v| v.to_string())
            .unwrap_or_else(|| "no".to_string());
        self.set_string_property(prop, &value)
    }

    /// Update video fit mode (`contain`, `cover`, `fill`) and rotation (`0|90|180|270`).
    pub fn set_video_transform(&self, fit: &str, rotation: i32) -> Result<(), String> {
        match fit {
            "cover" => {
                self.set_string_property("keepaspect", "yes")?;
                self.set_double_property("panscan", 1.0)?;
            }
            "fill" => {
                self.set_string_property("keepaspect", "no")?;
                self.set_double_property("panscan", 0.0)?;
            }
            _ => {
                self.set_string_property("keepaspect", "yes")?;
                self.set_double_property("panscan", 0.0)?;
            }
        }
        let normalized = rotation.rem_euclid(360);
        let snapped = ((normalized + 45) / 90 * 90) % 360;
        self.set_string_property("video-rotate", &snapped.to_string())
    }

    /// Toggle hardware decoding (`vaapi-copy`/`auto-copy` vs `no`).
    pub fn set_hwdec(&self, enabled: bool) -> Result<(), String> {
        self.set_string_property("hwdec", preferred_hwdec_value(enabled))
    }

    /// Save the current decoded video frame as a PNG image at `output_path`.
    pub fn screenshot_to_file(&self, output_path: &Path) -> Result<(), String> {
        let path_str = output_path.to_string_lossy();
        self.run_command(&["screenshot-to-file", &path_str, "video"])
    }

    /// Read all tracks currently exposed by mpv.
    pub fn tracks(&self) -> Vec<MpvTrack> {
        let Ok(_call) = self.client_call() else {
            return Vec::new();
        };
        read_tracks(&self.shared.api, self.shared.handle.0)
    }

    /// Read all chapters currently exposed by mpv.
    pub fn chapters(&self) -> Vec<MpvChapter> {
        let Ok(_call) = self.client_call() else {
            return Vec::new();
        };
        read_chapters(&self.shared.api, self.shared.handle.0)
    }

    /// Read a complete playback snapshot from mpv.
    pub fn snapshot(&self) -> MpvSnapshot {
        let Ok(_call) = self.client_call() else {
            return MpvSnapshot {
                status: "idle".to_string(),
                ..self.loading_snapshot()
            };
        };
        read_snapshot(&self.shared.api, self.shared.handle.0)
    }

    /// Return a lightweight loading placeholder snapshot without issuing blocking
    /// property queries while `loadfile` is still opening the media.
    pub fn loading_snapshot(&self) -> MpvSnapshot {
        MpvSnapshot {
            status: "loading".to_string(),
            position: 0.0,
            duration: None,
            buffered_end: None,
            volume: 1.0,
            muted: false,
            rate: 1.0,
            width: None,
            height: None,
            video_codec: None,
            audio_codec: None,
            file_format: None,
            active_audio_id: None,
            active_sub_id: None,
            active_secondary_sub_id: None,
            tracks: Vec::new(),
            chapters: Vec::new(),
        }
    }

    /// Shut down the event loop, free any active GL context, and destroy the mpv core.
    pub fn shutdown(&self) {
        if self.shared.shutdown.swap(true, Ordering::AcqRel) {
            return;
        }
        // Wake up event thread and wait for it to stop touching the handle.
        unsafe {
            (self.shared.api.wakeup)(self.shared.handle.0);
        }
        if let Ok(mut guard) = self.event_thread.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
        // Always free GL render context BEFORE destroying mpv core per render.h.
        self.free_gl_renderer();
        // Drain in-flight reads and commands after the renderer and event
        // loop have stopped. Later readers will observe shutdown and bail.
        let _exclusive = self
            .shared
            .client_calls
            .write()
            .unwrap_or_else(|e| e.into_inner());
        unsafe { (self.shared.api.terminate_destroy)(self.shared.handle.0) };
    }

    fn client_call(&self) -> Result<RwLockReadGuard<'_, ()>, String> {
        let guard = self
            .shared
            .client_calls
            .read()
            .map_err(|_| "mpv lock poisoned")?;
        if self.shared.shutdown.load(Ordering::Acquire) {
            return Err("mpv core is shut down".to_string());
        }
        Ok(guard)
    }

    fn run_command(&self, args: &[&str]) -> Result<(), String> {
        let _call = self.client_call()?;
        let cstrings: Vec<CString> = args
            .iter()
            .map(|arg| CString::new(*arg).map_err(|_| "argument contains NUL byte".to_string()))
            .collect::<Result<_, _>>()?;
        let mut ptrs: Vec<*const c_char> = cstrings.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        let rc = unsafe { (self.shared.api.command)(self.shared.handle.0, ptrs.as_ptr()) };
        if rc < MPV_ERROR_SUCCESS {
            return Err(self.shared.api.error_message(rc));
        }
        Ok(())
    }

    fn set_string_property(&self, name: &str, value: &str) -> Result<(), String> {
        let _call = self.client_call()?;
        let cname = CString::new(name).map_err(|_| "invalid property name".to_string())?;
        let cval = CString::new(value).map_err(|_| "invalid property value".to_string())?;
        let rc = unsafe {
            (self.shared.api.set_property_string)(
                self.shared.handle.0,
                cname.as_ptr(),
                cval.as_ptr(),
            )
        };
        if rc < MPV_ERROR_SUCCESS {
            return Err(self.shared.api.error_message(rc));
        }
        Ok(())
    }

    fn set_flag_property(&self, name: &str, value: bool) -> Result<(), String> {
        let _call = self.client_call()?;
        let cname = CString::new(name).map_err(|_| "invalid property name".to_string())?;
        let mut flag: c_int = if value { 1 } else { 0 };
        let rc = unsafe {
            (self.shared.api.set_property)(
                self.shared.handle.0,
                cname.as_ptr(),
                MPV_FORMAT_FLAG,
                (&mut flag as *mut c_int).cast::<c_void>(),
            )
        };
        if rc < MPV_ERROR_SUCCESS {
            return Err(self.shared.api.error_message(rc));
        }
        Ok(())
    }

    fn set_double_property(&self, name: &str, value: f64) -> Result<(), String> {
        let _call = self.client_call()?;
        let cname = CString::new(name).map_err(|_| "invalid property name".to_string())?;
        let mut val = value;
        let rc = unsafe {
            (self.shared.api.set_property)(
                self.shared.handle.0,
                cname.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut val as *mut f64).cast::<c_void>(),
            )
        };
        if rc < MPV_ERROR_SUCCESS {
            return Err(self.shared.api.error_message(rc));
        }
        Ok(())
    }
}

impl Drop for MpvCore {
    fn drop(&mut self) {
        self.shutdown();
    }
}

// --- Event loop & property helpers ---

fn preferred_hwdec_value(enabled: bool) -> &'static str {
    if !enabled {
        return "no";
    }
    #[cfg(target_os = "linux")]
    {
        // Avoid probing CUDA (which forks `nvidia-modprobe` and can stall in D+ state)
        // on AMD / Intel Linux machines without an NVIDIA control device.
        if Path::new("/dev/nvidiactl").exists() {
            "auto-copy"
        } else {
            "vaapi-copy"
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        "auto-copy"
    }
}

#[derive(PartialEq)]
struct TracksSignature {
    tracks: Vec<MpvTrack>,
    active_audio_id: Option<i64>,
    active_sub_id: Option<i64>,
    active_secondary_sub_id: Option<i64>,
}

fn run_event_loop<F>(shared: Arc<MpvShared>, dispatch: F)
where
    F: Fn(i64, MpvEvent) + Send + Sync + 'static,
{
    let mut last_time_emit = Instant::now() - Duration::from_secs(1);
    let mut last_duration_emit: Option<f64> = None;
    let mut last_status = String::from("idle");
    let mut last_tracks_state: Option<TracksSignature> = None;
    let mut entry_id = 0;

    while !shared.shutdown.load(Ordering::Acquire) {
        // Wait up to 250ms per tick so shutdown is responsive even without wakeup.
        let ev_ptr = unsafe { (shared.api.wait_event)(shared.handle.0, 0.25) };
        if ev_ptr.is_null() {
            continue;
        }
        let ev = unsafe { &*ev_ptr };
        if shared.shutdown.load(Ordering::Acquire) {
            break;
        }

        if ev.event_id == MPV_EVENT_START_FILE && !ev.data.is_null() {
            // SAFETY: mpv_event_start_file is valid up to the next wait_event.
            entry_id = unsafe { (*ev.data.cast::<MpvEventStartFile>()).playlist_entry_id };
        }
        let on_event = |event| dispatch(entry_id, event);
        match ev.event_id {
            MPV_EVENT_NONE => {}
            MPV_EVENT_SHUTDOWN => break,
            MPV_EVENT_START_FILE => {
                last_duration_emit = None;
                last_tracks_state = None;
                last_status = "loading".to_string();
                on_event(MpvEvent::StateChanged {
                    status: last_status.clone(),
                });
            }
            MPV_EVENT_FILE_LOADED => {
                let snap = read_snapshot(&shared.api, shared.handle.0);
                last_duration_emit = snap.duration;
                last_tracks_state = Some(TracksSignature {
                    tracks: snap.tracks.clone(),
                    active_audio_id: snap.active_audio_id,
                    active_sub_id: snap.active_sub_id,
                    active_secondary_sub_id: snap.active_secondary_sub_id,
                });
                on_event(MpvEvent::MediaLoaded {
                    duration: snap.duration,
                    width: snap.width,
                    height: snap.height,
                    video_codec: snap.video_codec,
                    audio_codec: snap.audio_codec,
                    file_format: snap.file_format,
                    tracks: snap.tracks,
                    chapters: snap.chapters,
                    active_audio_id: snap.active_audio_id,
                    active_sub_id: snap.active_sub_id,
                    active_secondary_sub_id: snap.active_secondary_sub_id,
                });
                last_status = snap.status.clone();
                on_event(MpvEvent::StateChanged {
                    status: snap.status,
                });
            }
            MPV_EVENT_VIDEO_RECONFIG => {
                let tracks = read_tracks(&shared.api, shared.handle.0);
                let (aid, sid, secondary_sid) = read_active_track_ids(&shared.api, shared.handle.0);
                on_event(MpvEvent::TracksChanged {
                    tracks,
                    active_audio_id: aid,
                    active_sub_id: sid,
                    active_secondary_sub_id: secondary_sid,
                });
            }
            MPV_EVENT_SEEK => {
                if last_status != "buffering" {
                    last_status = "buffering".to_string();
                    on_event(MpvEvent::StateChanged {
                        status: last_status.clone(),
                    });
                }
            }
            MPV_EVENT_PLAYBACK_RESTART => {
                let next_status = compute_status(&shared.api, shared.handle.0);
                if next_status != last_status {
                    last_status = next_status.clone();
                    on_event(MpvEvent::StateChanged {
                        status: next_status,
                    });
                }
                let position = get_property_double_raw(&shared.api, shared.handle.0, "time-pos")
                    .unwrap_or(0.0)
                    .max(0.0);
                let duration = read_duration(&shared.api, shared.handle.0);
                let buffered_end = read_buffered_end(&shared.api, shared.handle.0, position);
                last_time_emit = Instant::now();
                on_event(MpvEvent::TimeUpdate {
                    position,
                    duration,
                    buffered_end,
                });
            }
            MPV_EVENT_END_FILE => {
                if !ev.data.is_null() {
                    let end = unsafe { &*(ev.data as *const MpvEventEndFile) };
                    let on_event = |event| dispatch(end.playlist_entry_id, event);
                    match end.reason {
                        MPV_END_FILE_REASON_EOF => {
                            last_status = "ended".to_string();
                            on_event(MpvEvent::StateChanged {
                                status: last_status.clone(),
                            });
                            on_event(MpvEvent::Ended);
                        }
                        MPV_END_FILE_REASON_ERROR => {
                            let message = shared.api.error_message(end.error);
                            last_status = "idle".to_string();
                            on_event(MpvEvent::Error {
                                message,
                                code: end.error,
                            });
                        }
                        MPV_END_FILE_REASON_STOP | MPV_END_FILE_REASON_QUIT => {
                            last_status = "idle".to_string();
                            on_event(MpvEvent::StateChanged {
                                status: last_status.clone(),
                            });
                        }
                        _ => {}
                    }
                }
            }
            MPV_EVENT_PROPERTY_CHANGE => {
                if ev.data.is_null() {
                    continue;
                }
                let prop = unsafe { &*(ev.data as *const MpvEventProperty) };
                match ev.reply_userdata {
                    OBS_PAUSE | OBS_PAUSED_FOR_CACHE | OBS_CORE_IDLE => {
                        let next_status = compute_status(&shared.api, shared.handle.0);
                        if next_status != last_status {
                            last_status = next_status.clone();
                            on_event(MpvEvent::StateChanged {
                                status: next_status,
                            });
                        }
                    }
                    OBS_TIME_POS => {
                        if prop.format == MPV_FORMAT_DOUBLE && !prop.data.is_null() {
                            let now = Instant::now();
                            if now.duration_since(last_time_emit) >= Duration::from_millis(200) {
                                last_time_emit = now;
                                let position = unsafe { *(prop.data as *const f64) }.max(0.0);
                                let duration = read_duration(&shared.api, shared.handle.0);
                                let buffered_end =
                                    read_buffered_end(&shared.api, shared.handle.0, position);
                                on_event(MpvEvent::TimeUpdate {
                                    position,
                                    duration,
                                    buffered_end,
                                });
                            }
                        }
                    }
                    OBS_DURATION => {
                        let duration = read_duration(&shared.api, shared.handle.0);
                        let changed = match (last_duration_emit, duration) {
                            (Some(prev), Some(curr)) => (prev - curr).abs() >= 0.25,
                            (None, None) => false,
                            _ => true,
                        };
                        if changed {
                            last_duration_emit = duration;
                            let position =
                                get_property_double_raw(&shared.api, shared.handle.0, "time-pos")
                                    .unwrap_or(0.0)
                                    .max(0.0);
                            let buffered_end =
                                read_buffered_end(&shared.api, shared.handle.0, position);
                            on_event(MpvEvent::TimeUpdate {
                                position,
                                duration,
                                buffered_end,
                            });
                        }
                    }
                    OBS_VOLUME | OBS_MUTE => {
                        let volume =
                            (get_property_double_raw(&shared.api, shared.handle.0, "volume")
                                .unwrap_or(100.0)
                                / 100.0)
                                .clamp(0.0, 1.0);
                        let muted = get_property_flag_raw(&shared.api, shared.handle.0, "mute")
                            .unwrap_or(false);
                        on_event(MpvEvent::VolumeChanged { volume, muted });
                    }
                    OBS_SPEED => {
                        if prop.format == MPV_FORMAT_DOUBLE && !prop.data.is_null() {
                            let rate = unsafe { *(prop.data as *const f64) };
                            if rate.is_finite() && rate > 0.0 {
                                on_event(MpvEvent::RateChanged { rate });
                            }
                        }
                    }
                    OBS_TRACK_COUNT | OBS_AID | OBS_SID | OBS_SECONDARY_SID => {
                        if get_property_flag_raw(&shared.api, shared.handle.0, "idle-active")
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let tracks = read_tracks(&shared.api, shared.handle.0);
                        let (aid, sid, secondary_sid) =
                            read_active_track_ids(&shared.api, shared.handle.0);
                        let next_state = TracksSignature {
                            tracks: tracks.clone(),
                            active_audio_id: aid,
                            active_sub_id: sid,
                            active_secondary_sub_id: secondary_sid,
                        };
                        if last_tracks_state.as_ref() != Some(&next_state) {
                            last_tracks_state = Some(next_state);
                            on_event(MpvEvent::TracksChanged {
                                tracks,
                                active_audio_id: aid,
                                active_sub_id: sid,
                                active_secondary_sub_id: secondary_sid,
                            });
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

fn set_option_string_raw(api: &MpvApi, handle: *mut MpvHandle, name: &str, value: &str) -> c_int {
    let Ok(cname) = CString::new(name) else {
        return -4;
    };
    let Ok(cval) = CString::new(value) else {
        return -4;
    };
    unsafe { (api.set_option_string)(handle, cname.as_ptr(), cval.as_ptr()) }
}

fn get_property_string_raw(api: &MpvApi, handle: *mut MpvHandle, name: &str) -> Option<String> {
    let cname = CString::new(name).ok()?;
    let ptr = unsafe { (api.get_property_string)(handle, cname.as_ptr()) };
    if ptr.is_null() {
        return None;
    }
    let result = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe { (api.free)(ptr.cast::<c_void>()) };
    Some(result)
}

fn get_property_flag_raw(api: &MpvApi, handle: *mut MpvHandle, name: &str) -> Option<bool> {
    let cname = CString::new(name).ok()?;
    let mut flag: c_int = 0;
    let rc = unsafe {
        (api.get_property)(
            handle,
            cname.as_ptr(),
            MPV_FORMAT_FLAG,
            (&mut flag as *mut c_int).cast::<c_void>(),
        )
    };
    if rc < MPV_ERROR_SUCCESS {
        None
    } else {
        Some(flag != 0)
    }
}

fn get_property_double_raw(api: &MpvApi, handle: *mut MpvHandle, name: &str) -> Option<f64> {
    let cname = CString::new(name).ok()?;
    let mut val: f64 = 0.0;
    let rc = unsafe {
        (api.get_property)(
            handle,
            cname.as_ptr(),
            MPV_FORMAT_DOUBLE,
            (&mut val as *mut f64).cast::<c_void>(),
        )
    };
    if rc < MPV_ERROR_SUCCESS || !val.is_finite() {
        None
    } else {
        Some(val)
    }
}

fn get_property_i64_raw(api: &MpvApi, handle: *mut MpvHandle, name: &str) -> Option<i64> {
    let cname = CString::new(name).ok()?;
    let mut val: i64 = 0;
    let rc = unsafe {
        (api.get_property)(
            handle,
            cname.as_ptr(),
            MPV_FORMAT_INT64,
            (&mut val as *mut i64).cast::<c_void>(),
        )
    };
    if rc < MPV_ERROR_SUCCESS {
        None
    } else {
        Some(val)
    }
}

fn compute_status(api: &MpvApi, handle: *mut MpvHandle) -> String {
    if get_property_flag_raw(api, handle, "idle-active").unwrap_or(false) {
        return "idle".to_string();
    }
    if get_property_flag_raw(api, handle, "eof-reached").unwrap_or(false) {
        return "ended".to_string();
    }
    if get_property_flag_raw(api, handle, "paused-for-cache").unwrap_or(false)
        || get_property_flag_raw(api, handle, "seeking").unwrap_or(false)
    {
        return "buffering".to_string();
    }
    if get_property_flag_raw(api, handle, "pause").unwrap_or(false) {
        return "paused".to_string();
    }
    if get_property_flag_raw(api, handle, "core-idle").unwrap_or(false) {
        return "loading".to_string();
    }
    "playing".to_string()
}

fn read_duration(api: &MpvApi, handle: *mut MpvHandle) -> Option<f64> {
    get_property_double_raw(api, handle, "duration").filter(|d| *d > 0.0 && d.is_finite())
}

fn read_buffered_end(api: &MpvApi, handle: *mut MpvHandle, position: f64) -> Option<f64> {
    let cache = get_property_double_raw(api, handle, "demuxer-cache-duration")?;
    if cache >= 0.0 && cache.is_finite() {
        Some(position + cache)
    } else {
        None
    }
}

fn parse_track_id(value: Option<String>) -> Option<i64> {
    value?.trim().parse::<i64>().ok()
}

fn read_active_track_ids(
    api: &MpvApi,
    handle: *mut MpvHandle,
) -> (Option<i64>, Option<i64>, Option<i64>) {
    (
        parse_track_id(get_property_string_raw(api, handle, "aid")),
        parse_track_id(get_property_string_raw(api, handle, "sid")),
        parse_track_id(get_property_string_raw(api, handle, "secondary-sid")),
    )
}

fn read_tracks(api: &MpvApi, handle: *mut MpvHandle) -> Vec<MpvTrack> {
    let Some(raw) = get_property_string_raw(api, handle, "track-list") else {
        return Vec::new();
    };
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_i64()?;
            let track_type = item.get("type")?.as_str()?.to_string();
            Some(MpvTrack {
                id,
                track_type,
                title: item
                    .get("title")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                lang: item
                    .get("lang")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                codec: item
                    .get("codec")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                selected: item
                    .get("selected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                default: item
                    .get("default")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                forced: item.get("forced").and_then(Value::as_bool).unwrap_or(false),
                external: item
                    .get("external")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                image: item.get("image").and_then(Value::as_bool).unwrap_or(false),
                width: item.get("demux-w").and_then(Value::as_i64),
                height: item.get("demux-h").and_then(Value::as_i64),
                fps: item.get("demux-fps").and_then(Value::as_f64),
                channels: item.get("demux-channel-count").and_then(Value::as_i64),
                sample_rate: item.get("demux-samplerate").and_then(Value::as_i64),
            })
        })
        .collect()
}

fn read_chapters(api: &MpvApi, handle: *mut MpvHandle) -> Vec<MpvChapter> {
    let Some(raw) = get_property_string_raw(api, handle, "chapter-list") else {
        return Vec::new();
    };
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let mut parsed: Vec<(String, f64)> = items
        .into_iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let start = item.get("time")?.as_f64()?;
            if !start.is_finite() {
                return None;
            }
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("Chapter {}", idx + 1));
            Some((title, start.max(0.0)))
        })
        .collect();
    parsed.sort_by(|a, b| a.1.total_cmp(&b.1));
    let total = parsed.len();
    parsed
        .iter()
        .enumerate()
        .map(|(idx, (title, start_time))| MpvChapter {
            id: format!("ch-{idx}"),
            title: title.clone(),
            start_time: *start_time,
            end_time: if idx + 1 < total {
                Some(parsed[idx + 1].1)
            } else {
                None
            },
        })
        .collect()
}

fn read_snapshot(api: &MpvApi, handle: *mut MpvHandle) -> MpvSnapshot {
    let position = get_property_double_raw(api, handle, "time-pos")
        .unwrap_or(0.0)
        .max(0.0);
    let duration = read_duration(api, handle);
    let buffered_end = read_buffered_end(api, handle, position);
    let volume =
        (get_property_double_raw(api, handle, "volume").unwrap_or(100.0) / 100.0).clamp(0.0, 1.0);
    let muted = get_property_flag_raw(api, handle, "mute").unwrap_or(false);
    let rate = get_property_double_raw(api, handle, "speed").unwrap_or(1.0);
    let width = get_property_i64_raw(api, handle, "video-params/w");
    let height = get_property_i64_raw(api, handle, "video-params/h");
    let video_codec = get_property_string_raw(api, handle, "video-codec");
    let audio_codec = get_property_string_raw(api, handle, "audio-codec-name");
    let file_format = get_property_string_raw(api, handle, "file-format");
    let (active_audio_id, active_sub_id, active_secondary_sub_id) =
        read_active_track_ids(api, handle);

    MpvSnapshot {
        status: compute_status(api, handle),
        position,
        duration,
        buffered_end,
        volume,
        muted,
        rate,
        width,
        height,
        video_codec,
        audio_codec,
        file_format,
        active_audio_id,
        active_sub_id,
        active_secondary_sub_id,
        tracks: read_tracks(api, handle),
        chapters: read_chapters(api, handle),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::mpsc;

    fn fixture_video() -> Option<PathBuf> {
        let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/generated/direct-play.mp4");
        candidate.is_file().then_some(candidate)
    }

    #[test]
    fn ipc_event_field_names_match_the_player() {
        let time = serde_json::to_value(MpvEvent::TimeUpdate {
            position: 1.0,
            duration: Some(8.0),
            buffered_end: Some(3.0),
        })
        .unwrap();
        assert_eq!(time["type"], "time-update");
        assert_eq!(time["bufferedEnd"], 3.0);
        let tracks = serde_json::to_value(MpvEvent::TracksChanged {
            tracks: vec![],
            active_audio_id: Some(1),
            active_sub_id: Some(2),
            active_secondary_sub_id: Some(3),
        })
        .unwrap();
        assert_eq!(tracks["activeAudioId"], 1);
        assert_eq!(tracks["activeSubId"], 2);
        assert_eq!(tracks["activeSecondarySubId"], 3);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn webview_platforms_do_not_search_for_native_libraries() {
        assert!(ffi::library_candidates(None).is_empty());
    }

    #[test]
    fn probe_availability_never_panics() {
        let info = probe_availability(None);
        if info.available {
            assert!(info.api_version.is_some());
            assert!(info.library_path.is_some());
        }
    }

    #[test]
    fn headless_core_loads_fixture_and_controls_playback() {
        let bin =
            std::env::var_os("LUMA_TEST_APPDIR").map(|root| PathBuf::from(root).join("usr/bin"));
        let probe = probe_availability(bin.as_deref());
        if let Some(dir) = &bin {
            // Packaging checks must fail if loading silently falls back to
            // system mpv or the generated playback sample is missing.
            let expected = dir.join("../lib/libmpv.so.2");
            assert_eq!(
                probe.library_path.as_deref(),
                expected.to_str(),
                "expected bundled libmpv: {probe:?}"
            );
        } else if !probe.available || fixture_video().is_none() {
            return;
        }
        let fixture = fixture_video().expect("run pnpm fixtures before testing the AppImage");

        let (tx, rx) = mpsc::channel::<(i64, MpvEvent)>();
        let core = MpvCore::new(
            bin.as_deref(),
            MpvInitConfig {
                vo: "null",
                ao: Some("null"),
                hwdec: false,
            },
            move |entry, ev| {
                let _ = tx.send((entry, ev));
            },
        )
        .expect("libmpv initializes in headless null mode");

        // ldd checks that the fallback clients are present. The running core
        // must still prefer the host's PipeWire for its matching SPA plugins.
        #[cfg(target_os = "linux")]
        if bin.is_some() {
            let maps = std::fs::read_to_string("/proc/self/maps").expect("loaded libraries");
            let pipewire = ffi::AUDIO_DIRS
                .iter()
                .map(|dir| Path::new(dir).join("libpipewire-0.3.so.0"))
                .filter_map(|path| path.canonicalize().ok())
                .find(|path| path.is_file());
            if let Some(path) = pipewire {
                assert!(
                    maps.lines()
                        .any(|line| line.ends_with(path.to_string_lossy().as_ref())),
                    "expected host PipeWire client at {}",
                    path.display()
                );
            }
        }

        let old_id = core
            .load_target(&fixture.to_string_lossy(), false)
            .expect("initial load");
        let new_id = core
            .load_target(&fixture.to_string_lossy(), false)
            .expect("replacement load");
        assert_ne!(old_id, new_id);

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut loaded = false;
        while Instant::now() < deadline {
            if let Ok((
                id,
                MpvEvent::MediaLoaded {
                    duration, tracks, ..
                },
            )) = rx.recv_timeout(Duration::from_millis(200))
            {
                if id != new_id {
                    continue;
                }
                assert!(
                    duration.unwrap_or(0.0) > 0.0,
                    "fixture has positive duration"
                );
                assert!(!tracks.is_empty(), "fixture exposes container tracks");
                loaded = true;
                break;
            }
        }
        assert!(loaded, "expected MediaLoaded event for direct-play.mp4");

        core.set_volume(0.5).expect("volume sets");
        core.set_muted(true).expect("mute sets");
        core.set_rate(1.5).expect("rate sets");
        core.set_video_transform("cover", 90)
            .expect("video transform sets");
        core.seek(0.5).expect("seek succeeds");

        let snap = core.snapshot();
        assert!(snap.muted);
        assert!((snap.volume - 0.5).abs() < 0.05);
        assert!((snap.rate - 1.5).abs() < 0.05);
        assert!(snap.duration.unwrap_or(0.0) > 0.0);

        core.stop().expect("stop succeeds");
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..64 {
                    let _ = core.snapshot();
                    let _ = core.pause();
                }
            });
            core.shutdown();
        });
        core.shutdown();
        assert!(!core.availability().available);
        assert_eq!(core.snapshot().status, "idle");
        assert!(core.tracks().is_empty());
        assert!(core.chapters().is_empty());
        assert!(core.play().is_err());
    }
}
