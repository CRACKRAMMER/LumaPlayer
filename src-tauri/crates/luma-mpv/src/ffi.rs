//! Raw dynamic C ABI bindings for `libmpv` (API v2.x) and OpenGL proc lookup.
//!
//! All `unsafe` FFI code for native desktop playback is strictly isolated in
//! this module and [`crate`] so `luma-desktop` remains `#![forbid(unsafe_code)]`.

use std::ffi::{c_char, c_double, c_int, c_ulong, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use libloading::Library;

// --- libmpv C constants verified against /usr/include/mpv/{client,render,render_gl}.h ---

pub const MPV_ERROR_SUCCESS: c_int = 0;

pub const MPV_FORMAT_NONE: c_int = 0;
pub const MPV_FORMAT_FLAG: c_int = 3;
pub const MPV_FORMAT_INT64: c_int = 4;
pub const MPV_FORMAT_DOUBLE: c_int = 5;

pub const MPV_EVENT_NONE: c_int = 0;
pub const MPV_EVENT_SHUTDOWN: c_int = 1;
pub const MPV_EVENT_START_FILE: c_int = 6;
pub const MPV_EVENT_END_FILE: c_int = 7;
pub const MPV_EVENT_FILE_LOADED: c_int = 8;
pub const MPV_EVENT_VIDEO_RECONFIG: c_int = 17;
pub const MPV_EVENT_SEEK: c_int = 20;
pub const MPV_EVENT_PLAYBACK_RESTART: c_int = 21;
pub const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

pub const MPV_END_FILE_REASON_EOF: c_int = 0;
pub const MPV_END_FILE_REASON_STOP: c_int = 2;
pub const MPV_END_FILE_REASON_QUIT: c_int = 3;
pub const MPV_END_FILE_REASON_ERROR: c_int = 4;

pub const MPV_RENDER_PARAM_INVALID: c_int = 0;
pub const MPV_RENDER_PARAM_API_TYPE: c_int = 1;
pub const MPV_RENDER_PARAM_OPENGL_INIT_PARAMS: c_int = 2;
pub const MPV_RENDER_PARAM_OPENGL_FBO: c_int = 3;
pub const MPV_RENDER_PARAM_FLIP_Y: c_int = 4;
pub const MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME: c_int = 12;
pub const MPV_RENDER_PARAM_SKIP_RENDERING: c_int = 13;

pub const MPV_RENDER_UPDATE_FRAME: u64 = 1 << 0;

pub const MPV_RENDER_API_TYPE_OPENGL: &[u8] = b"opengl\0";
pub const GL_FRAMEBUFFER_BINDING: u32 = 0x8CA6;

// --- Opaque handles & ABI structs ---

#[repr(C)]
pub struct MpvHandle {
    _private: [u8; 0],
}

#[repr(C)]
pub struct MpvRenderContext {
    _private: [u8; 0],
}

#[repr(C)]
pub struct MpvEvent {
    pub event_id: c_int,
    pub error: c_int,
    pub reply_userdata: u64,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct MpvEventProperty {
    pub name: *const c_char,
    pub format: c_int,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct MpvEventStartFile {
    pub playlist_entry_id: i64,
}

#[repr(C)]
pub struct MpvEventEndFile {
    pub reason: c_int,
    pub error: c_int,
    pub playlist_entry_id: i64,
    pub playlist_insert_id: i64,
    pub playlist_insert_num_entries: c_int,
}

#[repr(C)]
pub struct MpvRenderParam {
    pub r#type: c_int,
    pub data: *mut c_void,
}

pub type MpvRenderUpdateFn = unsafe extern "C" fn(cb_ctx: *mut c_void);
pub type MpvOpenGlGetProcAddrFn =
    unsafe extern "C" fn(ctx: *mut c_void, name: *const c_char) -> *mut c_void;

#[repr(C)]
pub struct MpvOpenGlInitParams {
    pub get_proc_address: Option<MpvOpenGlGetProcAddrFn>,
    pub get_proc_address_ctx: *mut c_void,
}

#[repr(C)]
pub struct MpvOpenGlFbo {
    pub fbo: c_int,
    pub w: c_int,
    pub h: c_int,
    pub internal_format: c_int,
}

// --- Function pointer table loaded from libmpv at runtime ---

pub struct MpvApi {
    _lib: Library,
    pub client_api_version: unsafe extern "C" fn() -> c_ulong,
    pub error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    pub free: unsafe extern "C" fn(*mut c_void),
    pub create: unsafe extern "C" fn() -> *mut MpvHandle,
    pub initialize: unsafe extern "C" fn(*mut MpvHandle) -> c_int,
    pub terminate_destroy: unsafe extern "C" fn(*mut MpvHandle),
    pub set_option_string:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
    pub command: unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int,
    pub set_property:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int,
    pub set_property_string:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
    pub get_property:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int,
    pub get_property_string: unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char,
    pub observe_property: unsafe extern "C" fn(*mut MpvHandle, u64, *const c_char, c_int) -> c_int,
    pub wait_event: unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent,
    pub wakeup: unsafe extern "C" fn(*mut MpvHandle),
    pub render_context_create: unsafe extern "C" fn(
        *mut *mut MpvRenderContext,
        *mut MpvHandle,
        *mut MpvRenderParam,
    ) -> c_int,
    pub render_context_set_update_callback:
        unsafe extern "C" fn(*mut MpvRenderContext, Option<MpvRenderUpdateFn>, *mut c_void),
    pub render_context_update: unsafe extern "C" fn(*mut MpvRenderContext) -> u64,
    pub render_context_render:
        unsafe extern "C" fn(*mut MpvRenderContext, *mut MpvRenderParam) -> c_int,
    pub render_context_free: unsafe extern "C" fn(*mut MpvRenderContext),
}

// SAFETY: `Library` holds an OS dynamic library handle and all loaded symbols
// are plain C function pointers valid for the lifetime of `_lib`.
unsafe impl Send for MpvApi {}
unsafe impl Sync for MpvApi {}

impl MpvApi {
    /// Locate and dynamically load `libmpv` from bundled paths first, then system paths.
    pub fn load(executable_dir: Option<&Path>) -> Result<(Arc<Self>, String), String> {
        let candidates = library_candidates(executable_dir);
        let mut errors = Vec::new();
        for candidate in candidates {
            // Keep the host clients loaded until libmpv retains its own references.
            #[cfg(target_os = "linux")]
            let _audio = candidate.is_absolute().then(host_audio_clients);
            // SAFETY: We only load explicitly enumerated bundled or system libmpv names.
            match unsafe { Library::new(&candidate) } {
                Ok(lib) => match Self::from_library(lib) {
                    Ok(api) => {
                        return Ok((Arc::new(api), candidate.to_string_lossy().into_owned()))
                    }
                    Err(err) => errors.push(format!("{}: {err}", candidate.display())),
                },
                Err(err) => errors.push(format!("{}: {err}", candidate.display())),
            }
        }
        Err(format!(
            "Could not load libmpv dynamic library ({})",
            errors.into_iter().take(4).collect::<Vec<_>>().join("; ")
        ))
    }

    fn from_library(lib: Library) -> Result<Self, String> {
        macro_rules! sym {
            ($name:literal, $ty:ty) => {{
                // SAFETY: The symbol signature matches `/usr/include/mpv/{client,render}.h`.
                let found: libloading::Symbol<'_, $ty> =
                    unsafe { lib.get($name) }.map_err(|err| {
                        format!("missing symbol {}: {err}", String::from_utf8_lossy($name))
                    })?;
                *found
            }};
        }

        Ok(Self {
            client_api_version: sym!(
                b"mpv_client_api_version\0",
                unsafe extern "C" fn() -> c_ulong
            ),
            error_string: sym!(
                b"mpv_error_string\0",
                unsafe extern "C" fn(c_int) -> *const c_char
            ),
            free: sym!(b"mpv_free\0", unsafe extern "C" fn(*mut c_void)),
            create: sym!(b"mpv_create\0", unsafe extern "C" fn() -> *mut MpvHandle),
            initialize: sym!(
                b"mpv_initialize\0",
                unsafe extern "C" fn(*mut MpvHandle) -> c_int
            ),
            terminate_destroy: sym!(
                b"mpv_terminate_destroy\0",
                unsafe extern "C" fn(*mut MpvHandle)
            ),
            set_option_string: sym!(
                b"mpv_set_option_string\0",
                unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int
            ),
            command: sym!(
                b"mpv_command\0",
                unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int
            ),
            set_property: sym!(
                b"mpv_set_property\0",
                unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int
            ),
            set_property_string: sym!(
                b"mpv_set_property_string\0",
                unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int
            ),
            get_property: sym!(
                b"mpv_get_property\0",
                unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int
            ),
            get_property_string: sym!(
                b"mpv_get_property_string\0",
                unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char
            ),
            observe_property: sym!(
                b"mpv_observe_property\0",
                unsafe extern "C" fn(*mut MpvHandle, u64, *const c_char, c_int) -> c_int
            ),
            wait_event: sym!(
                b"mpv_wait_event\0",
                unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent
            ),
            wakeup: sym!(b"mpv_wakeup\0", unsafe extern "C" fn(*mut MpvHandle)),
            render_context_create: sym!(
                b"mpv_render_context_create\0",
                unsafe extern "C" fn(
                    *mut *mut MpvRenderContext,
                    *mut MpvHandle,
                    *mut MpvRenderParam,
                ) -> c_int
            ),
            render_context_set_update_callback: sym!(
                b"mpv_render_context_set_update_callback\0",
                unsafe extern "C" fn(*mut MpvRenderContext, Option<MpvRenderUpdateFn>, *mut c_void)
            ),
            render_context_update: sym!(
                b"mpv_render_context_update\0",
                unsafe extern "C" fn(*mut MpvRenderContext) -> u64
            ),
            render_context_render: sym!(
                b"mpv_render_context_render\0",
                unsafe extern "C" fn(*mut MpvRenderContext, *mut MpvRenderParam) -> c_int
            ),
            render_context_free: sym!(
                b"mpv_render_context_free\0",
                unsafe extern "C" fn(*mut MpvRenderContext)
            ),
            _lib: lib,
        })
    }

    pub fn error_message(&self, code: c_int) -> String {
        // SAFETY: `mpv_error_string` returns a static null-terminated C string.
        let ptr = unsafe { (self.error_string)(code) };
        if ptr.is_null() {
            return format!("mpv error {code}");
        }
        unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned()
    }
}

/// Ensure C numeric locale (`LC_NUMERIC=C`) required by `mpv_create()`.
pub fn ensure_c_numeric_locale() {
    #[cfg(unix)]
    {
        // SAFETY: Setting LC_NUMERIC to static "C" is mandated by libmpv's client.h
        // because GTK initialization calls `setlocale(LC_ALL, "")`.
        unsafe {
            libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
        }
    }
}

// Audio clients discover modules and configuration at distribution-specific
// paths. Ubuntu's PipeWire client cannot find Arch's SPA plugins. Prefer the
// host ABI from fixed system directories, retaining the bundle as a fallback.
// Keep the environment and the loader path of child processes unchanged.
#[cfg(target_os = "linux")]
pub(super) const AUDIO_DIRS: &[&str] = &[
    #[cfg(target_arch = "x86_64")]
    "/usr/lib/x86_64-linux-gnu",
    #[cfg(target_arch = "aarch64")]
    "/usr/lib/aarch64-linux-gnu",
    "/usr/lib64",
    "/usr/lib",
];

#[cfg(target_os = "linux")]
fn host_audio_clients() -> Vec<Library> {
    ["libpipewire-0.3.so.0", "libasound.so.2", "libjack.so.0"]
        .iter()
        .filter_map(|name| {
            AUDIO_DIRS.iter().find_map(|dir| {
                let path = Path::new(dir).join(name);
                // SAFETY: only absolute system paths and fixed ABI names are
                // used here, independent of the media and working directory.
                unsafe { Library::new(path) }.ok()
            })
        })
        .collect()
}

// Only Linux has a native rendering host. Do not search the application or
// working directory for DLLs on platforms that use the system WebView.
#[cfg(not(target_os = "linux"))]
pub fn library_candidates(_executable_dir: Option<&Path>) -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(target_os = "linux")]
pub fn library_candidates(executable_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = executable_dir.filter(|dir| dir.is_absolute()) {
        // The AppImage executable lives in usr/bin. Derive the bundle path
        // from the running executable, independent of inherited APPDIR.
        let bundled = dir.join("../lib/libmpv.so.2");
        if bundled.is_file() {
            out.push(bundled);
        }
    }
    out.push(PathBuf::from("libmpv.so.2"));
    out
}

// --- OpenGL proc-address loader for libmpv's OpenGL render API ---

type GetProcAddrC = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GlGetIntegervFn = unsafe extern "C" fn(u32, *mut c_int);

/// Dynamic OpenGL function pointer resolver backed by `libepoxy` / `libEGL` / `libGL`.
pub struct GlLoader {
    _libs: Vec<Library>,
    epoxy_get_proc: Option<GetProcAddrC>,
    egl_get_proc: Option<GetProcAddrC>,
    glx_get_proc: Option<GetProcAddrC>,
    gl_get_integerv: Option<GlGetIntegervFn>,
}

// SAFETY: Only holds dynamic libraries and immutable C function pointers.
unsafe impl Send for GlLoader {}
unsafe impl Sync for GlLoader {}

impl GlLoader {
    /// Load available GL proc-address dispatchers on the current platform.
    pub fn load() -> Self {
        #[cfg(not(target_os = "linux"))]
        let (libs, epoxy_get_proc, egl_get_proc, glx_get_proc) = (Vec::new(), None, None, None);
        #[cfg(target_os = "linux")]
        let (libs, epoxy_get_proc, egl_get_proc, glx_get_proc) = {
            let mut libs = Vec::new();
            let mut epoxy_get_proc = None;
            let mut egl_get_proc = None;
            let mut glx_get_proc = None;

            if let Ok(lib) = unsafe { Library::new("libepoxy.so.0") } {
                if let Ok(sym) = unsafe { lib.get::<GetProcAddrC>(b"epoxy_get_proc_address\0") } {
                    epoxy_get_proc = Some(*sym);
                }
                libs.push(lib);
            }
            if let Ok(lib) = unsafe { Library::new("libEGL.so.1") } {
                if let Ok(sym) = unsafe { lib.get::<GetProcAddrC>(b"eglGetProcAddress\0") } {
                    egl_get_proc = Some(*sym);
                }
                libs.push(lib);
            }
            if let Ok(lib) = unsafe { Library::new("libGL.so.1") } {
                if let Ok(sym) = unsafe { lib.get::<GetProcAddrC>(b"glXGetProcAddressARB\0") } {
                    glx_get_proc = Some(*sym);
                }
                libs.push(lib);
            }
            (libs, epoxy_get_proc, egl_get_proc, glx_get_proc)
        };

        let mut loader = Self {
            _libs: libs,
            epoxy_get_proc,
            egl_get_proc,
            glx_get_proc,
            gl_get_integerv: None,
        };

        let name = CString::new("glGetIntegerv").expect("static string");
        let ptr = unsafe { loader.get_proc_address(name.as_ptr()) };
        if !ptr.is_null() {
            // SAFETY: `glGetIntegerv` has C ABI `void glGetIntegerv(GLenum, GLint*)`.
            loader.gl_get_integerv =
                Some(unsafe { std::mem::transmute::<*mut c_void, GlGetIntegervFn>(ptr) });
        }

        loader
    }

    /// Resolve a named OpenGL function pointer for the currently bound GL context.
    pub unsafe fn get_proc_address(&self, name: *const c_char) -> *mut c_void {
        if name.is_null() {
            return std::ptr::null_mut();
        }
        if let Some(f) = self.epoxy_get_proc {
            let ptr = unsafe { f(name) };
            if !ptr.is_null() {
                return ptr;
            }
        }
        if let Some(f) = self.egl_get_proc {
            let ptr = unsafe { f(name) };
            if !ptr.is_null() {
                return ptr;
            }
        }
        if let Some(f) = self.glx_get_proc {
            let ptr = unsafe { f(name) };
            if !ptr.is_null() {
                return ptr;
            }
        }
        #[cfg(unix)]
        {
            let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name) };
            if !ptr.is_null() {
                return ptr;
            }
        }
        std::ptr::null_mut()
    }

    /// Query the currently bound OpenGL framebuffer ID (essential inside `GtkGLArea::connect_render`).
    pub fn current_fbo(&self) -> c_int {
        let mut fbo: c_int = 0;
        if let Some(gl_get_integerv) = self.gl_get_integerv {
            // SAFETY: Caller guarantees an OpenGL context is current on this thread.
            unsafe {
                gl_get_integerv(GL_FRAMEBUFFER_BINDING, &mut fbo);
            }
        }
        fbo
    }
}

/// C trampoline passed to `mpv_opengl_init_params.get_proc_address`.
pub unsafe extern "C" fn gl_get_proc_address_trampoline(
    ctx: *mut c_void,
    name: *const c_char,
) -> *mut c_void {
    if ctx.is_null() {
        return std::ptr::null_mut();
    }
    let loader = unsafe { &*(ctx as *const GlLoader) };
    unsafe { loader.get_proc_address(name) }
}
