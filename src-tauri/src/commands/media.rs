//! The media toolkit: probe, thumbnail, waveform, remux, transcode.
//!
//! Each command follows the same three steps — resolve the source, ask
//! [`luma_media::argv`] for an argument list, run it under a deadline — and the
//! only thing that differs between them is what comes out. Keeping them in one
//! module makes that visible; the alternative, one module per tool, would hide
//! the fact that there is exactly one execution path (§ 107).
//!
//! ## Why every output path is chosen here
//!
//! None of these commands takes an output path. Thumbnails and waveforms go to
//! the session directory; remuxes and transcodes go there too and are then
//! registered, so the renderer receives an id to play rather than a file to
//! find. That removes the entire class of "caller-supplied output path" from the
//! surface, which is the class ffmpeg's positional output argument makes
//! dangerous — an output named `-y` is the overwrite flag.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use luma_media::argv::{
    MediaTool, Overwrite, ProbeRequest, RemuxRequest, ThumbnailRequest, TranscodePreset,
    TranscodeRequest, WaveformRequest,
};
use luma_media::error::{MediaError, RefusalKind};
use luma_media::limits::{CONVERSION_TIMEOUT_SECS, PROBE_TIMEOUT_SECS};
use luma_media::redact::redact_path;

use crate::commands::MediaSource;
use crate::protocol::open_regular_nofollow;
use crate::state::AppState;
use crate::tool_run::{self, ToolClass, ToolPaths, ToolRun};

/// The event everything long-running reports on.
pub const JOB_EVENT: &str = "luma://job";

/// How long a thumbnail or waveform may take.
///
/// Shorter than a conversion and longer than a probe: the work is one seek and
/// one frame, but the seek is into a file that may be on a spinning disk or a
/// network mount, and a keyframe index at the end of a two-hour film is not
/// free. A minute is generous for work that is normally instant, which is the
/// right side to err on for a job whose failure the user sees as a missing
/// thumbnail rather than as a hang.
const ARTEFACT_TIMEOUT_SECS: u64 = 60;

/// The largest generated image Luma will send to the renderer.
///
/// A thumbnail at the cap (4096px wide JPEG) is a few hundred kilobytes; this
/// leaves room for the worst case and refuses the case where the tool produced
/// something that is not an image at all, or produced one at a size nobody
/// asked for.
const MAX_ARTEFACT_BYTES: u64 = 8 * 1024 * 1024;

/// What happened to a job, as the renderer hears it.
///
/// One enum on one event rather than three event names, because the three are
/// mutually exclusive and a listener that has to correlate them by job id can
/// get that wrong — a `done` that arrives before its own `progress`, or a
/// `failed` with no preceding anything. This cannot be misordered relative to
/// itself.
#[derive(Debug, Clone, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum JobEvent {
    /// A conversion advanced. `seconds` is the output timestamp.
    Progress {
        /// Which job.
        job_id: String,
        /// How far into the output the encoder has written.
        seconds: f64,
    },
    /// The job finished and its output is playable.
    Done {
        /// Which job.
        job_id: String,
        /// The id to give the player. The registry now serves it.
        media_id: String,
        /// Authenticated loopback HTTP Range streaming URL when active.
        #[serde(skip_serializing_if = "Option::is_none")]
        stream_url: Option<String>,
        /// The redacted output name, for a message.
        subject: String,
    },
    /// The job stopped with an error the renderer should show.
    Failed {
        /// Which job.
        job_id: String,
        /// The refusal, with its kind for the frontend to branch on.
        error: MediaError,
    },
    /// The job was cancelled by the user.
    Cancelled {
        /// Which job.
        job_id: String,
    },
}

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

/// Arguments for [`probe_media`].
#[derive(Debug, Deserialize)]
pub struct ProbeArgs {
    /// What to inspect.
    pub source: MediaSource,
}

/// Read a file's or stream's headers and return ffprobe's JSON unchanged.
///
/// Unchanged on purpose. `@luma/media-core` already owns `probeFromFfprobe`,
/// which turns this shape into the domain's `MediaInfo`, and it is shared with
/// the web build's `MediaCapabilities` path. Re-mapping here would be a second
/// implementation of a mapping that already has tests, drifting from them
/// silently (§ 104).
#[tauri::command]
pub async fn probe_media(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ProbeArgs,
) -> Result<serde_json::Value, MediaError> {
    let resolved = request.source.resolve(&state)?;

    // Layered SSRF DNS pre-check (fail-closed) for remote URLs; refuse probing
    // local playlist files so FFmpeg's HLS demuxer cannot include local files
    // outside granted roots.
    match &resolved.input {
        luma_media::argv::ProbeInput::Url(url) => {
            assert_dns_target_allowed(url, &resolved.subject).await?;
        }
        luma_media::argv::ProbeInput::File(path) => {
            assert_not_local_playlist(path, &resolved.subject)?;
        }
    }

    let argv = ProbeRequest {
        input: resolved.input,
        network: resolved.network,
    }
    .argv()?;

    let subject = resolved.subject.clone();
    let (_guard, cancel) = state.begin_job_guarded(false);
    let outcome = tool_run::run(
        ToolRun {
            tool: MediaTool::Ffprobe,
            class: ToolClass::Probe,
            argv,
            budget: Duration::from_secs(PROBE_TIMEOUT_SECS),
            replacements: resolved.replacements,
            subject: Some(resolved.subject),
            capture_stdout: true,
        },
        &app.state::<ToolPaths>(),
        cancel,
        &mut |_| {},
    )
    .await;

    let bytes = outcome?;
    let mut parsed: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "The media tool returned something that was not a description of the file.",
        )
    })?;
    // Redact `format.filename` so canonical local paths, `session_dir`, or URL
    // query tokens never leak back into the renderer.
    if let Some(format) = parsed.get_mut("format").and_then(|v| v.as_object_mut()) {
        if format.contains_key("filename") {
            format.insert("filename".to_string(), serde_json::Value::String(subject));
        }
    }
    Ok(parsed)
}

fn assert_not_local_playlist(path: &std::path::Path, subject: &str) -> Result<(), MediaError> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    if matches!(ext.as_deref(), Some("m3u" | "m3u8" | "pls")) {
        return Err(MediaError::new(
            RefusalKind::Unsupported,
            "Local playlist files are parsed directly and cannot be passed to media tools.",
        )
        .with_subject(subject));
    }
    Ok(())
}

async fn assert_dns_target_allowed(url: &str, subject: &str) -> Result<(), MediaError> {
    let Some((host, port)) = luma_media::url::host_and_port_of(url) else {
        return Err(MediaError::new(
            RefusalKind::Scheme,
            "That media address does not carry a valid host.",
        )
        .with_subject(subject));
    };
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if luma_media::url::is_blocked_fetch_ip(ip) {
            return Err(MediaError::new(
                RefusalKind::Scheme,
                "This address targets a blocked link-local, metadata, or reserved network range.",
            )
            .with_subject(subject));
        }
        return Ok(());
    }
    let resolved_addrs = tokio::task::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        (host.as_str(), port)
            .to_socket_addrs()
            .map(|iter| iter.map(|addr| addr.ip()).collect::<Vec<_>>())
    })
    .await
    .map_err(|_| {
        MediaError::new(RefusalKind::Tool, "Could not resolve the media host.")
            .with_subject(subject)
    })?;

    let ips = resolved_addrs.map_err(|_| {
        MediaError::new(RefusalKind::Tool, "Could not resolve the media host.")
            .with_subject(subject)
    })?;
    if ips.is_empty() {
        return Err(
            MediaError::new(RefusalKind::Tool, "Could not resolve the media host.")
                .with_subject(subject),
        );
    }
    if ips.into_iter().any(luma_media::url::is_blocked_fetch_ip) {
        return Err(MediaError::new(
            RefusalKind::Scheme,
            "This address resolves to a blocked link-local, metadata, or reserved network range.",
        )
        .with_subject(subject));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Generated images
// ---------------------------------------------------------------------------

/// Arguments for [`generate_thumbnail`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailArgs {
    /// The video to take a frame from.
    pub source: MediaSource,
    /// Seconds into the file.
    pub at_seconds: f64,
    /// Output width; the height follows the aspect ratio.
    pub width: u32,
}

/// A single frame, as image bytes.
///
/// Returns raw bytes rather than a path or a data URL. A path would be a file
/// the renderer cannot read — it has no filesystem access — and a data URL
/// would be the same bytes with a third more size and a base64 round trip on
/// both sides. Tauri's IPC carries a byte response without either.
///
/// The frontend turns this into a `Blob` and an object URL, and must revoke it;
/// a filmstrip that leaks an object URL per frame is a memory leak the size of
/// the video.
#[tauri::command]
pub async fn generate_thumbnail(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ThumbnailArgs,
) -> Result<Response, MediaError> {
    let resolved = request.source.resolve(&state)?;
    let input = path_of(resolved.input)?;
    assert_not_local_playlist(&input, &resolved.subject)?;
    let paths = app.state::<ToolPaths>();
    let _ = paths.path_for(MediaTool::Ffmpeg)?;

    let (guard, cancel) = state.begin_job_guarded(true);
    let dir = state.job_dir(guard.id())?;
    let output = dir.join("frame.jpg");

    let argv = (ThumbnailRequest {
        input,
        output: output.clone(),
        at_seconds: request.at_seconds,
        width: request.width,
        network: resolved.network,
    })
    .argv()?;

    let mut replacements = resolved.replacements;
    add_output_redactions(&mut replacements, &state.session_dir, &output);

    let outcome = tool_run::run(
        ToolRun {
            tool: MediaTool::Ffmpeg,
            class: ToolClass::Artefact,
            argv,
            budget: Duration::from_secs(ARTEFACT_TIMEOUT_SECS),
            replacements,
            subject: Some(resolved.subject),
            capture_stdout: false,
        },
        &paths,
        cancel,
        &mut |_| {},
    )
    .await;
    let outcome = match outcome {
        Ok(_) => read_artefact_async(output).await,
        Err(err) => Err(err),
    };
    drop(guard);

    outcome.map(Response::new)
}

/// Arguments for [`generate_waveform`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformArgs {
    /// The audio to draw.
    pub source: MediaSource,
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
}

/// A waveform image, as bytes. See [`generate_thumbnail`] for the transport.
#[tauri::command]
pub async fn generate_waveform(
    app: AppHandle,
    state: State<'_, AppState>,
    request: WaveformArgs,
) -> Result<Response, MediaError> {
    let resolved = request.source.resolve(&state)?;
    let input = path_of(resolved.input)?;
    assert_not_local_playlist(&input, &resolved.subject)?;
    let paths = app.state::<ToolPaths>();
    let _ = paths.path_for(MediaTool::Ffmpeg)?;

    let (guard, cancel) = state.begin_job_guarded(true);
    let dir = state.job_dir(guard.id())?;
    let output = dir.join("waveform.png");

    let argv = (WaveformRequest {
        input,
        output: output.clone(),
        width: request.width,
        height: request.height,
        network: resolved.network,
    })
    .argv()?;

    let mut replacements = resolved.replacements;
    add_output_redactions(&mut replacements, &state.session_dir, &output);

    let outcome = tool_run::run(
        ToolRun {
            tool: MediaTool::Ffmpeg,
            class: ToolClass::Artefact,
            argv,
            budget: Duration::from_secs(ARTEFACT_TIMEOUT_SECS),
            replacements,
            subject: Some(resolved.subject),
            capture_stdout: false,
        },
        &paths,
        cancel,
        &mut |_| {},
    )
    .await;
    let outcome = match outcome {
        Ok(_) => read_artefact_async(output).await,
        Err(err) => Err(err),
    };
    drop(guard);

    outcome.map(Response::new)
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/// Arguments for [`start_remux`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemuxArgs {
    /// The file to remux.
    pub source: MediaSource,
    /// Which container to write. The frontend picks this from the codecs it saw
    /// in the probe, using [`luma_media::argv::ContainerFormat`]'s rules.
    pub container: ContainerArg,
}

/// A container to write, named from TypeScript.
///
/// A separate enum from [`luma_media::argv::ContainerFormat`] because that one
/// deliberately has no `Deserialize`: it is the set of things Luma will write,
/// and a type that can be built from JSON is a type a caller can build anything
/// of. This is the *requested* container; the conversion to `ContainerFormat`
/// below is the point where a request becomes one of the permitted values.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ContainerArg {
    /// MPEG-4 Part 14: what a browser will direct-play.
    Mp4,
    /// Matroska: keeps every stream, plays in Luma's own player.
    Matroska,
    /// WebM: open codecs only.
    WebM,
}

impl From<ContainerArg> for luma_media::argv::ContainerFormat {
    fn from(value: ContainerArg) -> Self {
        match value {
            ContainerArg::Mp4 => Self::Mp4,
            ContainerArg::Matroska => Self::Matroska,
            ContainerArg::WebM => Self::WebM,
        }
    }
}

/// Arguments for [`start_transcode`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeArgs {
    /// The file to re-encode.
    pub source: MediaSource,
    /// Which encode settings. Named, not numbered — see
    /// [`luma_media::argv::TranscodePreset`].
    pub preset: PresetArg,
    /// ffmpeg stream indices to keep as audio. Empty means every track, which is
    /// how the default stream is kept without the frontend having to know which
    /// index it is.
    #[serde(default)]
    pub audio_tracks: Vec<u32>,
    /// ffmpeg stream indices to carry across as WebVTT. Empty means none.
    #[serde(default)]
    pub subtitle_tracks: Vec<u32>,
}

/// A re-encode setting, named from TypeScript. See [`ContainerArg`] for why this
/// is not [`luma_media::argv::TranscodePreset`] itself.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PresetArg {
    /// H.264 at a quality a browser will direct-play.
    H264Balanced,
    /// H.264 tuned for size.
    H264Small,
    /// VP9 in WebM.
    Vp9Balanced,
}

impl From<PresetArg> for TranscodePreset {
    fn from(value: PresetArg) -> Self {
        match value {
            PresetArg::H264Balanced => Self::H264Balanced,
            PresetArg::H264Small => Self::H264Small,
            PresetArg::Vp9Balanced => Self::Vp9Balanced,
        }
    }
}

/// A job that has been accepted, before it has done anything.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedJob {
    /// The id to cancel it by, and the one its events carry.
    pub job_id: String,
}

/// Start a remux. Returns immediately; the outcome arrives as a [`JobEvent`].
///
/// Long conversions do not run inside the command that started them, because a
/// Tauri command's promise does not survive the window reload that a user
/// pressing F5 causes — and a two-hour transcode that dies because the renderer
/// navigated is a bug that only shows up on a long conversion.
#[tauri::command]
pub async fn start_remux(
    app: AppHandle,
    state: State<'_, AppState>,
    request: RemuxArgs,
) -> Result<StartedJob, MediaError> {
    let resolved = request.source.resolve(&state)?;
    let container = luma_media::argv::ContainerFormat::from(request.container);

    start_conversion(
        app,
        &state,
        resolved,
        extension_of(container),
        move |input, output| {
            RemuxRequest {
                input,
                output,
                format: container,
                network: luma_media::argv::NetworkAccess::LocalOnly,
                // Never: a remux writes to a path Luma chose in this session's
                // own directory, and `-n` turning a collision into a failure is
                // the behaviour that notices a bug rather than the one that
                // hides it behind a stale file.
                overwrite: Overwrite::Never,
            }
            .argv()
        },
    )
    .await
}

/// Start a transcode. Returns immediately; the outcome arrives as a [`JobEvent`].
#[tauri::command]
pub async fn start_transcode(
    app: AppHandle,
    state: State<'_, AppState>,
    request: TranscodeArgs,
) -> Result<StartedJob, MediaError> {
    let resolved = request.source.resolve(&state)?;
    let preset = TranscodePreset::from(request.preset);
    let audio_tracks = request.audio_tracks.clone();
    let subtitle_tracks = request.subtitle_tracks.clone();

    start_conversion(
        app,
        &state,
        resolved,
        extension_of(preset.container()),
        move |input, output| {
            TranscodeRequest {
                input,
                output,
                preset,
                audio_tracks,
                subtitle_tracks,
                network: luma_media::argv::NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
        },
    )
    .await
}

/// Stop a job. Returns whether there was one.
///
/// `false` is not an error: a job that finished a moment ago is a job there is
/// nothing to cancel, and reporting that as a failure would make the UI show an
/// error for the ordinary case of a user clicking cancel just as the job ended.
#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, request: CancelArgs) -> bool {
    state.cancel_job(&request.job_id)
}

/// Arguments for [`cancel_job`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelArgs {
    /// Which job to stop.
    pub job_id: String,
}

// ---------------------------------------------------------------------------
// What this build can do
// ---------------------------------------------------------------------------

/// Report which media tools were found at startup.
///
/// ## Why this is a command and not a guess
///
/// `@luma/platform`'s capability record has to answer `probeEngine` before the
/// first render, and on the desktop that answer depends on whether ffprobe is
/// installed — which only this side of the boundary knows. The alternative, an
/// assumption corrected later, is a capability record the UI has already
/// branched on: a "Convert" button that appears and then fails, or one that
/// never appears on a machine that could have run it.
///
/// The answer is free. [`ToolPaths`] was resolved once during `setup` and is
/// never re-read, so this reports a fact about startup rather than performing a
/// search — which is also what makes the set of programs Luma can run
/// unchanging for the life of the process.
///
/// `thumbnail` and `waveform` are listed when ffmpeg is, because they *are*
/// ffmpeg: a filter and an output format. Listing only the two binaries would
/// make a caller re-derive which features they imply, and that derivation is
/// exactly the kind of second opinion that drifts from the first.
#[tauri::command]
pub fn media_tools(paths: State<'_, ToolPaths>) -> MediaToolReport {
    let mut available: Vec<&'static str> = Vec::new();
    if paths.ffprobe.is_some() {
        available.push("ffprobe");
    }
    if paths.ffmpeg.is_some() {
        available.extend(["ffmpeg", "thumbnail", "waveform"]);
    }

    MediaToolReport {
        probe_engine: if paths.ffprobe.is_some() {
            "ffprobe"
        } else {
            "none"
        },
        available,
    }
}

/// The media tools this process can run. See [`media_tools`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaToolReport {
    /// Which mechanism reads media files: `"ffprobe"` or `"none"`.
    pub probe_engine: &'static str,
    /// The runnable features, as `ProbeEngine`'s and `MediaToolName`'s spellings.
    pub available: Vec<&'static str>,
}

/// Ask each found tool what version it is.
///
/// ## Why this is separate from [`media_tools`]
///
/// Because it costs two process spawns and the other one costs nothing.
/// Diagnostics is a screen the user opens deliberately (§ 八十五); the
/// capability record is read on the first frame. Folding them together would put
/// two `exec` calls in front of startup to answer a question nobody has asked
/// yet.
///
/// A tool that fails to report is *absent* from the map rather than present with
/// an error string. "ffmpeg: could not be started" in a bug report reads as a
/// version, and the caller's job — deciding whether a version is old enough to
/// matter — cannot be done with one.
#[tauri::command]
pub async fn media_tool_versions(app: AppHandle) -> std::collections::HashMap<String, String> {
    static CACHED_VERSIONS: tokio::sync::OnceCell<std::collections::HashMap<String, String>> =
        tokio::sync::OnceCell::const_new();

    CACHED_VERSIONS
        .get_or_init(|| async {
            let paths = app.state::<ToolPaths>().inner().clone();
            let state = app.state::<AppState>();

            let probe_fut = async {
                if paths.path_for(MediaTool::Ffprobe).is_err() {
                    return None;
                }
                let (_guard, cancel) = state.begin_job_guarded(false);
                let outcome = tool_run::run(
                    ToolRun {
                        tool: MediaTool::Ffprobe,
                        class: ToolClass::Probe,
                        argv: luma_media::argv::version_argv(),
                        budget: Duration::from_secs(VERSION_TIMEOUT_SECS),
                        replacements: Vec::new(),
                        subject: None,
                        capture_stdout: true,
                    },
                    &paths,
                    cancel,
                    &mut |_| {},
                )
                .await;
                outcome
                    .ok()
                    .and_then(|bytes| parse_version(&String::from_utf8_lossy(&bytes)))
            };

            let ffmpeg_fut = async {
                if paths.path_for(MediaTool::Ffmpeg).is_err() {
                    return None;
                }
                let (_guard, cancel) = state.begin_job_guarded(false);
                let outcome = tool_run::run(
                    ToolRun {
                        tool: MediaTool::Ffmpeg,
                        class: ToolClass::Probe,
                        argv: luma_media::argv::version_argv(),
                        budget: Duration::from_secs(VERSION_TIMEOUT_SECS),
                        replacements: Vec::new(),
                        subject: None,
                        capture_stdout: true,
                    },
                    &paths,
                    cancel,
                    &mut |_| {},
                )
                .await;
                outcome
                    .ok()
                    .and_then(|bytes| parse_version(&String::from_utf8_lossy(&bytes)))
            };

            let (ffprobe_ver, ffmpeg_ver) = tokio::join!(probe_fut, ffmpeg_fut);
            let mut found = std::collections::HashMap::new();
            if let Some(v) = ffprobe_ver {
                found.insert(MediaTool::Ffprobe.name().to_string(), v);
            }
            if let Some(v) = ffmpeg_ver {
                found.insert(MediaTool::Ffmpeg.name().to_string(), v);
            }
            found
        })
        .await
        .clone()
}

/// How long a tool has to print its own version.
///
/// Generous for what is one `write` to a pipe, because the first run of a
/// binary on a cold page cache reads a few megabytes off disk, and a diagnostics
/// screen that times out reports "no ffmpeg" about a machine that has one.
const VERSION_TIMEOUT_SECS: u64 = 10;

/// The version out of a `-version` banner.
///
/// The first line is `ffmpeg version 7.1.1 Copyright (c) …` or
/// `ffprobe version 7.1.1-static …`, so the token after the word `version` is
/// the answer. Parsed rather than pattern-matched against a distribution's
/// spelling: Luma has no list of acceptable version strings, and inventing one
/// would refuse a build that works.
fn parse_version(banner: &str) -> Option<String> {
    let first = banner.lines().next()?;
    let mut words = first.split_whitespace();
    while let Some(word) = words.next() {
        if word == "version" {
            let value = words.next()?;
            // A build whose version token is enormous is not a version; the cap
            // is here because this string ends up in a copied bug report.
            let value: String = value.chars().take(64).collect();
            return (!value.is_empty()).then_some(value);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Shared conversion plumbing
// ---------------------------------------------------------------------------

/// Accept a conversion, run it off the command, report it as events.
///
/// The three phases are separated so that a failure before the job exists comes
/// back as a rejected promise — which is what the caller can act on — and a
/// failure after it exists comes back as a `Failed` event, which is what a UI
/// that has already navigated away can still receive.
async fn start_conversion(
    app: AppHandle,
    state: &AppState,
    resolved: crate::commands::ResolvedSource,
    extension: &'static str,
    build_argv: impl FnOnce(
        std::path::PathBuf,
        std::path::PathBuf,
    ) -> Result<Vec<std::ffi::OsString>, MediaError>,
) -> Result<StartedJob, MediaError> {
    let input = path_of(resolved.input)?;
    assert_not_local_playlist(&input, &resolved.subject)?;
    let paths = app.state::<ToolPaths>().inner().clone();
    let _ = paths.path_for(MediaTool::Ffmpeg)?;

    let (mut guard, cancel) = state.begin_job_guarded(true);
    let job_id = guard.id().to_string();
    let dir = state.job_dir(&job_id)?;
    let output = dir.join(format!("{job_id}.{extension}"));
    let argv = build_argv(input, output.clone())?;
    // Hand cleanup ownership to the spawned background task now that preflight succeeded.
    guard.keep_dir();
    std::mem::forget(guard);

    let mut replacements = resolved.replacements;
    add_output_redactions(&mut replacements, &state.session_dir, &output);

    let job_for_events = job_id.clone();
    let app_for_task = app.clone();
    let emitter = app.clone();

    tauri::async_runtime::spawn(async move {
        let state_for_task = app_for_task.state::<AppState>();
        let mut last_reported = 0.0_f64;
        let mut on_line = |line: &str| {
            if let Some(seconds) = parse_progress_seconds(line) {
                if seconds - last_reported >= 1.0 {
                    last_reported = seconds;
                    let _ = emitter.emit(
                        JOB_EVENT,
                        JobEvent::Progress {
                            job_id: job_for_events.clone(),
                            seconds,
                        },
                    );
                }
            }
        };

        let result = tool_run::run(
            ToolRun {
                tool: MediaTool::Ffmpeg,
                class: ToolClass::Conversion,
                argv,
                budget: Duration::from_secs(CONVERSION_TIMEOUT_SECS),
                replacements,
                subject: Some(resolved.subject.clone()),
                capture_stdout: false,
            },
            &paths,
            cancel,
            &mut on_line,
        )
        .await;

        let event = match result {
            Ok(_) => match state_for_task.register_derived(&output) {
                Ok(media_id) => {
                    let stream_url = state_for_task.stream_url_for(&media_id);
                    JobEvent::Done {
                        job_id: job_for_events.clone(),
                        media_id,
                        stream_url,
                        subject: redact_path(&output.to_string_lossy()),
                    }
                }
                Err(error) => {
                    state_for_task.remove_job_dir(&job_for_events);
                    JobEvent::Failed {
                        job_id: job_for_events.clone(),
                        error,
                    }
                }
            },
            Err(error) if error.kind == RefusalKind::Cancelled => {
                state_for_task.remove_job_dir(&job_for_events);
                JobEvent::Cancelled {
                    job_id: job_for_events.clone(),
                }
            }
            Err(error) => {
                state_for_task.remove_job_dir(&job_for_events);
                JobEvent::Failed {
                    job_id: job_for_events.clone(),
                    error,
                }
            }
        };

        state_for_task.finish_job(&job_for_events);
        let _ = emitter.emit(JOB_EVENT, event);
    });

    Ok(StartedJob { job_id })
}

fn add_output_redactions(
    replacements: &mut Vec<(String, String)>,
    session_dir: &std::path::Path,
    output: &std::path::Path,
) {
    let output_str = output.to_string_lossy().into_owned();
    replacements.push((output_str.clone(), redact_path(&output_str)));
    let session_str = session_dir.to_string_lossy().into_owned();
    replacements.push((session_str, String::from("<session-cache>")));
}

/// The file extension a container's output should carry.
///
/// One function from [`luma_media::argv::ContainerFormat`] rather than a string
/// passed next to it by each caller, because the two must agree: ffmpeg chooses
/// its muxer from `-f` and its demuxer from the extension, and a file named
/// `.mp4` holding a Matroska stream plays in Luma and nowhere else. Deriving
/// both from the same value makes disagreeing impossible instead of unlikely.
///
/// The match is exhaustive, so adding a container to
/// [`luma_media::argv::ContainerFormat`] fails to compile until it has a name on
/// disk.
fn extension_of(format: luma_media::argv::ContainerFormat) -> &'static str {
    use luma_media::argv::ContainerFormat;
    match format {
        ContainerFormat::Mp4 => "mp4",
        // `.mkv`, not `.mka`: the muxer is `matroska` either way, and a remux
        // keeps whatever video the source had.
        ContainerFormat::Matroska => "mkv",
        ContainerFormat::WebM => "webm",
        ContainerFormat::Mp3 => "mp3",
    }
}

/// The path of a source that must be a local file.
///
/// Remuxing or transcoding a URL is refused rather than attempted: the argv
/// builder takes a [`std::path::PathBuf`] because ffmpeg's output must be
/// absolute, and a URL in that slot would be refused as a relative path with a
/// message about paths that says nothing about the real cause. `Unsupported` is
/// the honest kind — the feature does not exist — and the frontend hides the
/// control rather than offering a retry that cannot work.
fn path_of(input: luma_media::argv::ProbeInput) -> Result<std::path::PathBuf, MediaError> {
    match input {
        luma_media::argv::ProbeInput::File(path) => Ok(path),
        luma_media::argv::ProbeInput::Url(_) => Err(MediaError::new(
            RefusalKind::Unsupported,
            "Converting a stream would mean downloading it first. Open it from a file to convert it.",
        )),
    }
}

/// Read a generated image on the blocking pool using `O_NOFOLLOW` and a strict
/// streaming byte cap to prevent TOCTOU symlink swaps or OOM.
async fn read_artefact_async(path: std::path::PathBuf) -> Result<Vec<u8>, MediaError> {
    tauri::async_runtime::spawn_blocking(move || read_artefact(&path))
        .await
        .map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The generated image could not be read back.",
            )
        })?
}

/// Read a generated image, refusing symlinks or anything above `MAX_ARTEFACT_BYTES`.
fn read_artefact(path: &std::path::Path) -> Result<Vec<u8>, MediaError> {
    use std::io::Read;

    let file = open_regular_nofollow(path).map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "The media tool reported success but produced no image.",
        )
    })?;
    let metadata = file.metadata().map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "The generated image could not be read back.",
        )
    })?;
    if !metadata.is_file() {
        return Err(MediaError::new(
            RefusalKind::Tool,
            "The media tool reported success but produced no image.",
        ));
    }
    if metadata.len() > MAX_ARTEFACT_BYTES {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            "The generated image was larger than Luma will send to the player.",
        ));
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_ARTEFACT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The generated image could not be read back.",
            )
        })?;
    if bytes.len() as u64 > MAX_ARTEFACT_BYTES {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            "The generated image was larger than Luma will send to the player.",
        ));
    }
    Ok(bytes)
}

/// Seconds from an ffmpeg `-progress` line, if it is one.
///
/// The value is `HH:MM:SS.ffffff`, and it is prefixed with `-` while ffmpeg is
/// still inside the first frame's timestamp offset. A negative position is
/// clamped to zero rather than reported: a progress bar that starts at -0.1 is
/// a bug the user sees and cannot explain.
fn parse_progress_seconds(line: &str) -> Option<f64> {
    let value = line.strip_prefix("out_time=")?.trim();
    if value.is_empty() || value == "N/A" {
        return None;
    }
    let (negative, value) = match value.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, value),
    };

    let mut parts = value.split(':');
    let hours: f64 = parts.next()?.parse().ok()?;
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !hours.is_finite() || !minutes.is_finite() || !seconds.is_finite()
    {
        return None;
    }

    let total = hours * 3600.0 + minutes * 60.0 + seconds;
    if !total.is_finite() {
        return None;
    }
    Some(if negative { 0.0 } else { total })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_events_serialise_with_camel_case_field_names() {
        let progress = serde_json::to_value(JobEvent::Progress {
            job_id: "job-1".into(),
            seconds: 12.5,
        })
        .unwrap();
        assert_eq!(progress["type"], "progress");
        assert_eq!(progress["jobId"], "job-1");
        assert!(progress.get("job_id").is_none());

        let done = serde_json::to_value(JobEvent::Done {
            job_id: "job-2".into(),
            media_id: "m1234".into(),
            stream_url: None,
            subject: "media#abcd.mp4".into(),
        })
        .unwrap();
        assert_eq!(done["type"], "done");
        assert_eq!(done["jobId"], "job-2");
        assert_eq!(done["mediaId"], "m1234");
        assert!(done.get("media_id").is_none());
    }

    #[test]
    fn a_progress_line_becomes_seconds() {
        assert_eq!(
            parse_progress_seconds("out_time=00:00:00.000000"),
            Some(0.0)
        );
        assert_eq!(
            parse_progress_seconds("out_time=00:01:23.456789"),
            Some(83.456789)
        );
        assert_eq!(
            parse_progress_seconds("out_time=02:00:00.000000"),
            Some(7200.0)
        );
    }

    /// ffmpeg prefixes the position with `-` before the first frame is written.
    /// A negative position in a progress bar is a bug the user cannot explain.
    #[test]
    fn a_negative_position_is_clamped_to_zero() {
        assert_eq!(
            parse_progress_seconds("out_time=-00:00:00.100000"),
            Some(0.0)
        );
    }

    /// Only `out_time=` is a position. `out_time_ms` and `out_time_us` are the
    /// fields with the confusing names, and treating either as seconds would
    /// make the progress bar jump to the end of the file immediately.
    #[test]
    fn the_misleading_progress_fields_are_not_read_as_seconds() {
        for line in [
            "out_time_ms=83456789",
            "out_time_us=83456789",
            "speed=1.5x",
            "progress=continue",
            "frame=120",
            "out_time=N/A",
            "out_time=",
        ] {
            assert_eq!(parse_progress_seconds(line), None, "{line:?}");
        }
    }

    #[test]
    fn a_malformed_progress_line_is_ignored_rather_than_guessed_at() {
        for line in [
            "out_time=1",
            "out_time=1:2",
            "out_time=a:b:c",
            "out_time=1:2:3:4",
            "out_time=:",
        ] {
            assert_eq!(parse_progress_seconds(line), None, "{line:?}");
        }
    }

    /// The named enums are the boundary between "what a caller asked for" and
    /// "what Luma will do", so every variant must reach a real value. A missing
    /// arm would be a compile error; a *wrong* arm would not, and would write a
    /// WebM into a `.mp4`.
    #[test]
    fn every_requested_container_reaches_a_distinct_muxer() {
        use luma_media::argv::ContainerFormat;
        let pairs = [
            (ContainerArg::Mp4, ContainerFormat::Mp4),
            (ContainerArg::Matroska, ContainerFormat::Matroska),
            (ContainerArg::WebM, ContainerFormat::WebM),
        ];
        for (requested, expected) in pairs {
            assert_eq!(ContainerFormat::from(requested), expected);
        }
    }

    #[test]
    fn every_requested_preset_reaches_a_distinct_encoder_setting() {
        let pairs = [
            (PresetArg::H264Balanced, TranscodePreset::H264Balanced),
            (PresetArg::H264Small, TranscodePreset::H264Small),
            (PresetArg::Vp9Balanced, TranscodePreset::Vp9Balanced),
        ];
        for (requested, expected) in pairs {
            assert_eq!(TranscodePreset::from(requested), expected);
        }
        // …and the preset's own container agrees with what a caller would name.
        assert_eq!(
            TranscodePreset::Vp9Balanced.container(),
            luma_media::argv::ContainerFormat::WebM
        );
    }

    /// Nothing in this module may hand a URL to the path-taking requests.
    #[test]
    fn a_url_source_is_refused_by_the_path_taking_commands() {
        let error = path_of(luma_media::argv::ProbeInput::Url(
            "https://example.com/x.m3u8".into(),
        ))
        .unwrap_err();
        assert_eq!(error.kind, RefusalKind::Unsupported);
        assert!(!error.kind.is_retryable());
    }

    #[test]
    fn a_file_source_passes_through() {
        let path = std::path::PathBuf::from("/media/a.mkv");
        assert_eq!(
            path_of(luma_media::argv::ProbeInput::File(path.clone())).unwrap(),
            path
        );
    }
}
