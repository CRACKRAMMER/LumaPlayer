//! IPC commands bridging the desktop frontend to the native `libmpv` engine.
//!
//! Every local path is validated against [`AppState`]'s user-granted scope and
//! every remote URL is validated against `validate_native_stream_source` +
//! layered DNS SSRF checks before reaching `libmpv`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri::{AppHandle, Emitter, State};

use luma_media::error::{MediaError, RefusalKind};
use luma_media::redact::{redact_path, redact_url};
use luma_media::url::{host_and_port_of, is_blocked_fetch_ip, validate_native_stream_source};
use luma_mpv::{MpvAvailability, MpvCore, MpvInitConfig, MpvSnapshot};

use crate::commands::MediaSource;
use crate::protocol::open_regular_nofollow;
use crate::state::AppState;

#[cfg(target_os = "linux")]
use crate::linux_mpv::{LinuxMpvSurface, ViewportUpdate};

/// Event name used for streaming normalized `libmpv` events to the frontend.
pub const MPV_EVENT: &str = "luma://mpv-event";

/// Maximum captured PNG frame size sent over IPC (16 MiB handles 4K lossless PNGs).
const MAX_SCREENSHOT_BYTES: u64 = 16 * 1024 * 1024;
const DNS_TIMEOUT_SECS: u64 = 5;

static SCREENSHOT_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaybackEvent {
    request_id: u64,
    #[serde(flatten)]
    event: luma_mpv::MpvEvent,
}

#[derive(Default)]
struct Selection {
    revision: u64,
    active: Option<(i64, u64)>,
}

impl Selection {
    fn supersede(&mut self) -> u64 {
        self.revision = self.revision.wrapping_add(1);
        self.active = None;
        self.revision
    }

    fn request_for(&self, entry: i64) -> Option<u64> {
        self.active
            .filter(|(id, _)| *id == entry)
            .map(|(_, request_id)| request_id)
    }
}

/// Application-wide owner of the optional native `libmpv` core and platform video surface.
pub struct MpvHost {
    core: Option<Arc<MpvCore>>,
    selection: Arc<Mutex<Selection>>,
    initial_availability: MpvAvailability,
    #[cfg(target_os = "linux")]
    surface: Mutex<Option<LinuxMpvSurface>>,
}

impl MpvHost {
    /// Initialize `libmpv` when available; degrades cleanly to unavailable otherwise.
    pub fn initialize(app: AppHandle, executable_dir: Option<&Path>) -> Self {
        let emitter = app.clone();
        let selection = Arc::new(Mutex::new(Selection::default()));
        let events = Arc::clone(&selection);
        match MpvCore::new(
            executable_dir,
            MpvInitConfig::default(),
            move |entry, event| {
                let request_id = events.lock().ok().and_then(|s| s.request_for(entry));
                if let Some(request_id) = request_id {
                    let _ = emitter.emit(MPV_EVENT, PlaybackEvent { request_id, event });
                }
            },
        ) {
            Ok(core) => {
                let availability = core.availability();
                Self {
                    core: Some(Arc::new(core)),
                    selection,
                    initial_availability: availability,
                    #[cfg(target_os = "linux")]
                    surface: Mutex::new(None),
                }
            }
            Err(_) => Self {
                core: None,
                selection,
                initial_availability: MpvAvailability {
                    available: false,
                    version: None,
                    api_version: None,
                    library_path: None,
                    hwdec_supported: false,
                    render_ready: false,
                },
                #[cfg(target_os = "linux")]
                surface: Mutex::new(None),
            },
        }
    }

    /// Attach the native Linux `GtkGLArea` transparent overlay to the main window.
    #[cfg(target_os = "linux")]
    pub fn attach_linux_surface(&self, app: &tauri::App) {
        let Some(core) = self.core.as_ref() else {
            return;
        };
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        match LinuxMpvSurface::attach(&window, Arc::clone(core)) {
            Ok(surface) => {
                if let Ok(mut guard) = self.surface.lock() {
                    *guard = Some(surface);
                }
            }
            Err(err) => {
                eprintln!("Luma failed to attach Linux libmpv GtkGLArea overlay: {err}");
            }
        }
    }

    /// Return live availability including whether the GL render context is initialized.
    pub fn availability(&self) -> MpvAvailability {
        match self.core.as_ref() {
            Some(core) => core.availability(),
            None => self.initial_availability.clone(),
        }
    }

    /// Cleanly stop rendering and destroy the `libmpv` core on application exit.
    pub fn shutdown(&self) {
        #[cfg(target_os = "linux")]
        if let Ok(mut guard) = self.surface.lock() {
            if let Some(surface) = guard.take() {
                surface.shutdown();
            }
        }
        if let Some(core) = self.core.as_ref() {
            core.shutdown();
        }
    }

    fn require_core(&self) -> Result<&Arc<MpvCore>, MediaError> {
        self.core.as_ref().ok_or_else(|| {
            MediaError::new(
                RefusalKind::Unsupported,
                "The native libmpv playback engine is not available on this system.",
            )
        })
    }
}

/// Arguments for [`mpv_load`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvLoadArgs {
    /// Identifies the frontend load that owns events for this entry.
    pub request_id: u64,
    /// Local media id, granted file path, or network stream URL.
    pub source: MediaSource,
    /// Whether playback should start immediately (`true`) or load paused (`false`).
    #[serde(default = "default_true")]
    pub autoplay: bool,
}

fn default_true() -> bool {
    true
}

/// Transport, audio, and track selection commands accepted by [`mpv_command`].
#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum MpvCommandArgs {
    /// Resume playback.
    Play,
    /// Pause playback.
    Pause,
    /// Stop playback and unload current media.
    Stop,
    /// Seek to an absolute timestamp in seconds.
    Seek {
        /// Target playback time in seconds.
        seconds: f64,
    },
    /// Step forward or backward by `delta` video frames.
    StepFrames {
        /// Signed frame count (positive = forward, negative = backward).
        delta: i32,
    },
    /// Set linear audio volume (`0.0..=1.0`).
    SetVolume {
        /// Linear volume level.
        volume: f64,
    },
    /// Set audio mute state.
    SetMuted {
        /// Whether audio should be muted.
        muted: bool,
    },
    /// Set playback speed multiplier.
    SetRate {
        /// Speed multiplier (`0.25..=4.0`).
        rate: f64,
    },
    /// Select an audio track by numeric mpv id (`None` disables audio).
    SelectAudioTrack {
        /// Numeric mpv track id or `null`.
        id: Option<i64>,
    },
    /// Select a primary or secondary subtitle track (`None` disables the slot).
    SelectSubtitleTrack {
        /// Numeric mpv track id or `null`.
        id: Option<i64>,
        /// `false` for primary (`sid`), `true` for secondary (`secondary-sid`).
        #[serde(default)]
        secondary: bool,
    },
}

/// Arguments for [`mpv_set_viewport`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvViewportArgs {
    /// Left offset in CSS/GTK logical pixels.
    pub x: i32,
    /// Top offset in CSS/GTK logical pixels.
    pub y: i32,
    /// Viewport width in CSS/GTK logical pixels.
    pub width: i32,
    /// Viewport height in CSS/GTK logical pixels.
    pub height: i32,
    /// Whether native video should be visible through the transparent WebView stage.
    pub visible: bool,
    /// Current theme background color (`#RRGGBB`) for opaque stage fill.
    pub bg_hex: Option<String>,
}

/// Arguments for [`mpv_set_video_transform`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvVideoTransformArgs {
    /// Fit mode (`"contain"`, `"cover"`, or `"fill"`).
    pub fit: String,
    /// Clockwise rotation in degrees (`0`, `90`, `180`, `270`).
    pub rotation: i32,
}

/// Arguments for [`mpv_set_options`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvOptionsArgs {
    /// Toggle hardware decoding (`auto-safe` vs `no`).
    pub hwdec: Option<bool>,
}

/// Report whether `libmpv` is available, its version, and GL render readiness.
#[tauri::command]
pub fn mpv_status(host: State<'_, MpvHost>) -> MpvAvailability {
    host.availability()
}

/// Query the current playback state snapshot from `libmpv` off the GTK main thread.
///
/// Running property reads on a blocking worker thread upholds `libmpv/render.h`'s rule
/// that non-render `mpv_*` APIs never run on the GL render thread.
#[tauri::command]
pub async fn mpv_snapshot(host: State<'_, MpvHost>) -> Result<MpvSnapshot, MediaError> {
    let core = Arc::clone(host.require_core()?);
    tauri::async_runtime::spawn_blocking(move || core.snapshot())
        .await
        .map_err(|_| MediaError::new(RefusalKind::Tool, "Native playback worker failed."))
}

/// Load a validated local file or network stream URL in `libmpv`.
#[tauri::command]
pub async fn mpv_load(
    state: State<'_, AppState>,
    host: State<'_, MpvHost>,
    request: MpvLoadArgs,
) -> Result<MpvSnapshot, MediaError> {
    let core = Arc::clone(host.require_core()?);
    let selection = Arc::clone(&host.selection);
    // Invalidate the previous load before awaiting DNS or file resolution.
    // The lock is never held across an await or while emitting a Tauri event.
    let revision = selection.lock().map_err(|_| selection_error())?.supersede();
    let target = resolve_mpv_target(request.source, &state).await;
    tauri::async_runtime::spawn_blocking(move || {
        let mut current = selection.lock().map_err(|_| selection_error())?;
        if current.revision != revision {
            return Ok(core.loading_snapshot());
        }
        let loaded = target.and_then(|target| {
            core.load_target(&target, request.autoplay)
                .map_err(|msg| MediaError::new(RefusalKind::Tool, msg))
        });
        match loaded {
            Ok(entry) => current.active = Some((entry, request.request_id)),
            Err(error) => {
                let _ = core.stop();
                return Err(error);
            }
        }
        Ok(core.loading_snapshot())
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Native playback worker failed."))?
}

fn selection_error() -> MediaError {
    MediaError::new(RefusalKind::Tool, "Playback selection is unavailable.")
}

/// Execute a playback control command on `libmpv`.
#[tauri::command]
pub async fn mpv_command(
    host: State<'_, MpvHost>,
    request: MpvCommandArgs,
) -> Result<(), MediaError> {
    let core = Arc::clone(host.require_core()?);
    let stop = if matches!(request, MpvCommandArgs::Stop) {
        let revision = host
            .selection
            .lock()
            .map_err(|_| selection_error())?
            .supersede();
        Some((Arc::clone(&host.selection), revision))
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let res = match request {
            MpvCommandArgs::Play => core.play(),
            MpvCommandArgs::Pause => core.pause(),
            MpvCommandArgs::Stop => {
                let (selection, revision) = stop.ok_or_else(selection_error)?;
                let current = selection.lock().map_err(|_| selection_error())?;
                if current.revision != revision {
                    return Ok(());
                }
                core.stop()
            }
            MpvCommandArgs::Seek { seconds } => core.seek(seconds),
            MpvCommandArgs::StepFrames { delta } => core.step_frames(delta),
            MpvCommandArgs::SetVolume { volume } => core.set_volume(volume),
            MpvCommandArgs::SetMuted { muted } => core.set_muted(muted),
            MpvCommandArgs::SetRate { rate } => core.set_rate(rate),
            MpvCommandArgs::SelectAudioTrack { id } => core.select_audio_track(id),
            MpvCommandArgs::SelectSubtitleTrack { id, secondary } => {
                core.select_subtitle_track(id, secondary)
            }
        };
        res.map_err(|msg| MediaError::new(RefusalKind::Tool, msg))
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Native playback worker failed."))?
}

/// Synchronize the native OpenGL video viewport bounds with `[data-slot="player-viewport"]`.
#[tauri::command]
pub fn mpv_set_viewport(
    host: State<'_, MpvHost>,
    request: MpvViewportArgs,
) -> Result<(), MediaError> {
    #[cfg(target_os = "linux")]
    {
        if let Ok(guard) = host.surface.lock() {
            if let Some(surface) = guard.as_ref() {
                surface.set_viewport(ViewportUpdate {
                    x: request.x,
                    y: request.y,
                    width: request.width,
                    height: request.height,
                    visible: request.visible,
                    bg_hex: request.bg_hex,
                });
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (host, request);
    Ok(())
}

/// Update native video aspect fit (`contain`, `cover`, `fill`) and rotation (`0..270`).
#[tauri::command]
pub async fn mpv_set_video_transform(
    host: State<'_, MpvHost>,
    request: MpvVideoTransformArgs,
) -> Result<(), MediaError> {
    let core = Arc::clone(host.require_core()?);
    tauri::async_runtime::spawn_blocking(move || {
        core.set_video_transform(&request.fit, request.rotation)
            .map_err(|msg| MediaError::new(RefusalKind::Tool, msg))
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Native playback worker failed."))?
}

/// Update runtime `libmpv` options such as hardware decoding.
#[tauri::command]
pub async fn mpv_set_options(
    host: State<'_, MpvHost>,
    request: MpvOptionsArgs,
) -> Result<(), MediaError> {
    let core = Arc::clone(host.require_core()?);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(hwdec) = request.hwdec {
            core.set_hwdec(hwdec)
                .map_err(|msg| MediaError::new(RefusalKind::Tool, msg))?;
        }
        Ok(())
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Native playback worker failed."))?
}

/// Capture the current video frame from `libmpv` and return raw PNG bytes.
#[tauri::command]
pub async fn mpv_capture_frame(
    state: State<'_, AppState>,
    host: State<'_, MpvHost>,
) -> Result<Response, MediaError> {
    let core = Arc::clone(host.require_core()?);
    let seq = SCREENSHOT_COUNTER.fetch_add(1, Ordering::Relaxed) + 1;
    let shot_dir = state.job_dir(&format!("mpv-shot-{seq}"))?;
    let output_path = shot_dir.join("frame.png");
    let cleanup_dir = shot_dir.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        core.screenshot_to_file(&output_path)
            .map_err(|msg| MediaError::new(RefusalKind::Tool, msg))?;
        read_screenshot_bytes(&output_path)
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Frame capture worker failed."))?;

    let _ = std::fs::remove_dir_all(&cleanup_dir);
    result.map(Response::new)
}

async fn resolve_mpv_target(source: MediaSource, state: &AppState) -> Result<String, MediaError> {
    match source {
        MediaSource::Local { id } => {
            let path = state.resolve_existing_media(&id)?;
            Ok(path.to_string_lossy().into_owned())
        }
        MediaSource::Path { path } => {
            let canonical = state.resolve_within_granted_root(&PathBuf::from(&path))?;
            if !canonical.is_file() {
                return Err(MediaError::new(
                    RefusalKind::Malformed,
                    "That file is no longer there.",
                )
                .with_subject(redact_path(&canonical.to_string_lossy())));
            }
            Ok(canonical.to_string_lossy().into_owned())
        }
        MediaSource::Remote { url } => {
            let normalized = validate_native_stream_source(&url)?;
            let subject = redact_url(&normalized);
            assert_stream_dns_allowed(&normalized, &subject).await?;
            Ok(normalized)
        }
    }
}

async fn assert_stream_dns_allowed(url: &str, subject: &str) -> Result<(), MediaError> {
    let Some((host, port)) = host_and_port_of(url) else {
        return Err(
            MediaError::new(RefusalKind::Scheme, "The stream URL has no valid host.")
                .with_subject(subject.to_string()),
        );
    };
    let lookup = tokio::time::timeout(
        Duration::from_secs(DNS_TIMEOUT_SECS),
        tokio::net::lookup_host((host.as_str(), port)),
    )
    .await
    .map_err(|_| {
        MediaError::new(
            RefusalKind::Timeout,
            "Could not resolve the stream host in time.",
        )
        .with_subject(subject.to_string())
    })?
    .map_err(|_| {
        MediaError::new(RefusalKind::Tool, "Could not resolve the stream host.")
            .with_subject(subject.to_string())
    })?;

    let mut lookup = lookup.peekable();
    if lookup.peek().is_none() {
        return Err(
            MediaError::new(RefusalKind::Tool, "The stream host has no address.")
                .with_subject(subject.to_string()),
        );
    }
    for addr in lookup {
        if is_blocked_fetch_ip(addr.ip()) {
            return Err(MediaError::new(
                RefusalKind::Scheme,
                "Link-local, metadata, or reserved network addresses cannot be opened.",
            )
            .with_subject(subject.to_string()));
        }
    }
    Ok(())
}

fn read_screenshot_bytes(path: &Path) -> Result<Vec<u8>, MediaError> {
    let file = open_regular_nofollow(path).map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "Could not read the captured frame image.",
        )
    })?;
    let meta = file.metadata().map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "Could not read the captured frame metadata.",
        )
    })?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(MediaError::new(
            RefusalKind::Tool,
            "No video frame was available to capture.",
        ));
    }
    if meta.len() > MAX_SCREENSHOT_BYTES {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            "The captured frame exceeded the maximum image size.",
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_SCREENSHOT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "Could not read the captured frame image.",
            )
        })?;
    if bytes.len() as u64 > MAX_SCREENSHOT_BYTES {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            "The captured frame exceeded the maximum image size.",
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_events_cannot_end_a_new_selection() {
        let mut selection = Selection::default();
        let first = selection.supersede();
        selection.active = Some((10, 1));
        assert_eq!(selection.request_for(10), Some(1));
        let next = selection.supersede();
        assert_ne!(first, next);
        assert_eq!(selection.request_for(10), None);
        selection.active = Some((11, 2));
        assert_eq!(selection.request_for(10), None);
        assert_eq!(selection.request_for(11), Some(2));
        selection.supersede();
        assert_eq!(selection.request_for(11), None);
    }

    #[test]
    fn ipc_event_carries_the_frontend_request_id() {
        let event = PlaybackEvent {
            request_id: 5,
            event: luma_mpv::MpvEvent::Ended,
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({"requestId": 5, "type": "ended"})
        );
    }
}
