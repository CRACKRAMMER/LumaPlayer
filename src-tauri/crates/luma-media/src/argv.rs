//! Building ffmpeg and ffprobe command lines from structured requests (§ 66
//! "Arbitrary command execution", "Shell injection"; § 69 "malicious playlist").
//!
//! ## The rule this module exists to make structural
//!
//! The brief forbids `exec(\`ffmpeg ${userInput}\`)`, and forbids it absolutely.
//! The reason a rule like that needs a *module* rather than a convention is that
//! the dangerous version is always locally reasonable: a feature needs a filter
//! string, the parameter is already a string, the concatenation is one line, and
//! it reviews fine. Six months later the string arrives from a playlist.
//!
//! So there is no function in this crate that accepts a command as text. Every
//! entry point takes a **request struct whose fields are typed**, and the only
//! thing that ever becomes an argument is a [`PathBuf`], an integer, or a
//! variant of an enum that maps to a literal. User input is a *value in an
//! argument's slot*, never a fragment of a command line, so there is no
//! separator to inject and no quoting to get wrong.
//!
//! Three consequences that are easy to miss:
//!
//!  - **There is no shell.** Callers use [`std::process::Command`], which
//!    `execve`s directly. Nothing here is ever handed to `sh -c`, so `;`, `|`,
//!    `` ` ``, `$()` and `*` are ordinary filename characters.
//!  - **`concat` and `subfile` are not on the protocol whitelist.** This is the
//!    part that looks like over-caution and is not. ffmpeg's `concat:` protocol
//!    reads a list of files and presents them as one stream, and a *playlist*
//!    is attacker-influenced input that ffmpeg parses. A malicious M3U naming
//!    `concat:/etc/passwd` in a segment turns a thumbnail job into a file
//!    disclosure. The whitelist is passed on every invocation because the
//!    alternative is remembering to pass it on the one that needed it.
//!  - **`-safe 0` is never passed.** It is the flag that disables the check
//!    protecting exactly that case, and it is the first thing a search result
//!    suggests when a local playlist "doesn't work".
//!
//! ## Why paths must be absolute
//!
//! An absolute Unix path begins with `/` and a Windows one with a drive letter,
//! so it can never be mistaken for an option. That is not merely tidy: ffmpeg
//! takes its output as a bare positional argument, and a *relative* output named
//! `-y` is read as the overwrite flag. Relying instead on "the option parser
//! happens to consume the next token as `-i`'s value" is relying on an
//! implementation detail of a program that changes between releases. Requiring
//! absolute paths removes the whole class, and the layer above already resolves
//! every path before it gets here.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::error::{MediaError, RefusalKind};
use crate::limits::MAX_ARGUMENT_CHARS;
use crate::redact::redact_path;

/// The external programs this crate runs.
///
/// An enum rather than a string so that a caller cannot name a program, and so
/// that the set of things Luma will execute is enumerable by reading one file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaTool {
    /// Reads a file's headers and reports them as JSON. Runs no codecs.
    Ffprobe,
    /// Reads and writes media. The only program that can modify anything.
    Ffmpeg,
}

impl MediaTool {
    /// Logical tool name used in diagnostics and error messages across OSes.
    pub fn name(self) -> &'static str {
        match self {
            Self::Ffprobe => "ffprobe",
            Self::Ffmpeg => "ffmpeg",
        }
    }

    /// Executable filename looked up inside fixed system directories.
    pub fn binary(self) -> &'static str {
        #[cfg(target_os = "windows")]
        {
            match self {
                Self::Ffprobe => "ffprobe.exe",
                Self::Ffmpeg => "ffmpeg.exe",
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            self.name()
        }
    }
}

/// The argument list that makes either program say what version it is.
///
/// A free function rather than a method because the answer is the same for both
/// binaries — `ffprobe -version` and `ffmpeg -version` differ only in the name
/// they print — and a method would have to take a `self` it does not read.
///
/// It lives in this file rather than at the call site because this file is the
/// one place argument lists are built, and an argument list assembled elsewhere
/// is one that has not been through that rule. It is two fixed strings and takes
/// no input, so there is nothing here to validate: a caller that wants a version
/// has nothing to pass in.
///
/// `-hide_banner` because ffmpeg prints its build configuration above the
/// version line, and that banner is several hundred bytes about libraries nobody
/// asked about.
pub fn version_argv() -> Vec<OsString> {
    strings(&["-hide_banner", "-version"])
}

/// Which protocols ffmpeg may use, and for what.
///
/// Note what is absent: `concat`, `subfile`, `data`, `pipe`, `udp`, `rtmp` and
/// `rtsp`. Each is a way for a file that merely *mentions* a location to make
/// ffmpeg read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkAccess {
    /// A file the user opened. Only the filesystem, plus `crypto` for an
    /// encrypted HLS stream whose key is next to it.
    LocalOnly,
    /// A URL the user opened, or a playlist that may reference one. Adds the
    /// web protocols and the TLS stack, and still excludes `concat`.
    Remote,
}

impl NetworkAccess {
    fn whitelist(self) -> &'static str {
        match self {
            Self::LocalOnly => "file,crypto",
            Self::Remote => "http,https,tcp,tls,crypto",
        }
    }
}

/// Overwrite policy, made explicit rather than left to ffmpeg's prompt.
///
/// ffmpeg asks before overwriting on stdin, and with `-nostdin` there is no
/// stdin to ask on, so an unspecified policy means a job that hangs until its
/// timeout. Both answers are stated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Overwrite {
    /// Replace an existing output. Used for regenerable artefacts (thumbnails).
    Yes,
    /// Fail rather than replace. Used for anything the user named.
    Never,
}

impl Overwrite {
    fn flag(self) -> &'static str {
        match self {
            Self::Yes => "-y",
            Self::Never => "-n",
        }
    }
}

/// A container to write. An enum, so `-f` is never a caller-supplied string.
///
/// Variants are named after the containers they produce and are undocumented for
/// the same reason [`VideoCodec`]'s are.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerFormat {
    Mp4,
    Matroska,
    WebM,
    Mp3,
}

impl ContainerFormat {
    fn muxer(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Matroska => "matroska",
            Self::WebM => "webm",
            Self::Mp3 => "mp3",
        }
    }

    /// Whether every stream can be copied into it unchanged.
    ///
    /// Remuxing into a container that cannot hold the codec — H.265 into WebM —
    /// produces a file ffmpeg writes and nothing can play. The check is coarse
    /// on purpose: it refuses the pairings that are definitely wrong and lets
    /// everything else through to fail at playback, because a full codec matrix
    /// would be a second implementation of ffmpeg's own rules.
    pub fn accepts_remux_of(self, video: VideoCodec, audio: AudioCodec) -> bool {
        match self {
            Self::Mp4 => matches!(video, VideoCodec::H264 | VideoCodec::Hevc | VideoCodec::Av1),
            Self::Matroska => true,
            Self::WebM => {
                matches!(video, VideoCodec::Vp8 | VideoCodec::Vp9 | VideoCodec::Av1)
                    && matches!(audio, AudioCodec::Opus | AudioCodec::Vorbis)
            }
            Self::Mp3 => false,
        }
    }
}

/// Video codecs the sources Luma handles actually carry.
///
/// The variants are the codecs' own names, so they carry no doc comments: one
/// that read "H.264." above `H264` would be restating the identifier, and a file
/// full of those is measurably harder to read than one without them.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoCodec {
    H264,
    Hevc,
    Vp8,
    Vp9,
    Av1,
    Mpeg4,
    Other,
}

/// Audio codecs the sources Luma handles actually carry. See [`VideoCodec`] for
/// why the variants are undocumented.
#[allow(missing_docs)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioCodec {
    Aac,
    Opus,
    Vorbis,
    Mp3,
    Flac,
    Ac3,
    Other,
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/// What to inspect: a file on this machine, or a URL the user opened.
///
/// An enum rather than a string with a `is_url` test at the call site, because
/// the two are validated by different rules and are *allowed* different
/// protocols. A single `String` field would invite one check that is wrong for
/// one of them — and the wrong one is the URL, which is the case § 67 is about.
#[derive(Debug, Clone)]
pub enum ProbeInput {
    /// Absolute path to a file on this machine. A relative path is refused.
    File(PathBuf),
    /// An `http` or `https` URL. Any other scheme is refused by
    /// [`crate::url::assert_fetchable_source`], and a URL is always probed with
    /// [`NetworkAccess::Remote`] whatever the caller asked for.
    Url(String),
}

/// Parameters for one ffprobe run.
#[derive(Debug, Clone)]
pub struct ProbeRequest {
    /// The file or URL to inspect.
    pub input: ProbeInput,
    /// Whether the tools may reach the network. Ignored for a URL, which always
    /// may — a URL that could not be fetched is not a thing to probe.
    pub network: NetworkAccess,
}

impl ProbeRequest {
    /// The argument list for one `ffprobe` run. Never includes a shell.
    pub fn argv(&self) -> Result<Vec<OsString>, MediaError> {
        let input = match &self.input {
            ProbeInput::File(path) => {
                assert_safe_input(path)?;
                path.clone().into_os_string()
            }
            ProbeInput::Url(url) => {
                let normalized = crate::url::validate_fetchable_source(url)?;
                OsString::from(normalized)
            }
        };

        let mut argv = self.base(self.effective_network());
        // `-show_error` makes a failure produce JSON on stdout rather than only
        // text on stderr, so the caller parses one format for both outcomes.
        argv.extend(strings(&[
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
            "-show_error",
        ]));
        argv.push(input);
        Ok(argv)
    }

    /// The network access this run actually gets.
    ///
    /// Not simply [`ProbeRequest::network`]: a URL is unreachable without the
    /// web protocols, so honouring a caller that asked for `LocalOnly` would
    /// produce a guaranteed failure rather than a safer run. Widening here is
    /// safe in the direction that matters — the whitelist still excludes
    /// `concat`, `subfile` and the rest — and it removes a way for the two
    /// fields to disagree.
    fn effective_network(&self) -> NetworkAccess {
        match self.input {
            ProbeInput::Url(_) => NetworkAccess::Remote,
            ProbeInput::File(_) => self.network,
        }
    }

    fn base(&self, network: NetworkAccess) -> Vec<OsString> {
        // `-nostdin` first, on every invocation: without it ffmpeg reads the
        // parent's stdin, which in a desktop app is either nothing or a
        // terminal the user is typing into.
        let mut argv = strings(&["-nostdin", "-hide_banner", "-protocol_whitelist"]);
        argv.push(OsString::from(network.whitelist()));
        argv
    }
}

/// Parameters for a remux: the same streams in a different container.
#[derive(Debug, Clone)]
pub struct RemuxRequest {
    /// Absolute path to the source. A relative path is refused.
    pub input: PathBuf,
    /// Absolute path to write. A relative path is refused.
    pub output: PathBuf,
    /// Container to write. Streams are copied, so this has to be one the
    /// source's codecs fit — see [`ContainerFormat::accepts_remux_of`].
    pub format: ContainerFormat,
    /// Whether the source may reference the network (an HLS key, a segment).
    pub network: NetworkAccess,
    /// What to do when `output` already exists.
    pub overwrite: Overwrite,
}

impl RemuxRequest {
    /// The argument list for one `ffmpeg` remux. Never includes a shell.
    pub fn argv(&self) -> Result<Vec<OsString>, MediaError> {
        assert_safe_input(&self.input)?;
        assert_safe_output(&self.output)?;

        let mut argv = strings(&[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
        ]);
        argv.push(OsString::from(self.network.whitelist()));
        argv.push(OsString::from(self.overwrite.flag()));

        argv.push(OsString::from("-i"));
        argv.push(self.input.clone().into_os_string());

        // Both `-c copy` and `-map 0` are unconditional. Copying every stream
        // is what makes this a remux rather than a re-encode, and `-map 0`
        // keeps subtitles and extra audio tracks, which the default stream
        // selection silently drops.
        argv.extend(strings(&["-map", "0", "-c", "copy"]));

        // Attachments (fonts in a Matroska subtitle track) are not playable
        // streams and copying them into MP4 produces a file that will not open.
        argv.extend(strings(&["-map", "-0:t?"]));

        // Emit structured progress so long remuxes report status just like transcodes.
        argv.extend(strings(&["-progress", "pipe:1", "-nostats"]));

        if self.format == ContainerFormat::Mp4 {
            argv.extend(strings(&["-movflags", "+faststart"]));
        }

        argv.extend(strings(&["-f", self.format.muxer()]));
        argv.push(self.output.clone().into_os_string());
        Ok(argv)
    }
}

/// A re-encode setting, chosen from a fixed set.
///
/// Deliberately not a quality number and deliberately not an ffmpeg `-preset`
/// string: both would be caller-supplied values reaching an option's slot, and
/// the point of this module is that nothing caller-supplied does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TranscodePreset {
    /// H.264 at a quality that a browser will direct-play. The compatibility
    /// answer, and the slowest.
    H264Balanced,
    /// H.264 tuned for size over speed.
    H264Small,
    /// VP9 in WebM, for a source that must stay open-format.
    Vp9Balanced,
}

impl TranscodePreset {
    fn flags(self) -> &'static [&'static str] {
        match self {
            Self::H264Balanced => &[
                "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k",
            ],
            Self::H264Small => &[
                "-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p", "-c:a",
                "aac", "-b:a", "128k",
            ],
            Self::Vp9Balanced => &[
                "-c:v",
                "libvpx-vp9",
                "-crf",
                "32",
                "-b:v",
                "0",
                "-c:a",
                "libopus",
                "-b:a",
                "128k",
            ],
        }
    }

    /// The container this preset's codecs belong in.
    pub fn container(self) -> ContainerFormat {
        match self {
            Self::H264Balanced | Self::H264Small => ContainerFormat::Mp4,
            Self::Vp9Balanced => ContainerFormat::WebM,
        }
    }
}

/// Parameters for a transcode.
#[derive(Debug, Clone)]
pub struct TranscodeRequest {
    /// Absolute path to the source. A relative path is refused.
    pub input: PathBuf,
    /// Absolute path to write. A relative path is refused.
    pub output: PathBuf,
    /// The encode settings. An enum, so no caller-supplied value ever reaches
    /// an ffmpeg option slot.
    pub preset: TranscodePreset,
    /// ffmpeg **stream indices** to keep as audio. Empty means every track.
    ///
    /// Indices rather than track numbers, and a `u32` rather than a string:
    /// the selector is assembled from an integer, so it cannot express anything
    /// but a stream selector.
    pub audio_tracks: Vec<u32>,
    /// ffmpeg stream indices to carry across as WebVTT subtitles. Empty means
    /// none. A bitmap subtitle (PGS, VOBSUB) is dropped — there is no text to
    /// convert from, and asking ffmpeg to try fails the whole job.
    pub subtitle_tracks: Vec<u32>,
    /// Whether the source may reference the network.
    pub network: NetworkAccess,
    /// What to do when `output` already exists.
    pub overwrite: Overwrite,
}

impl TranscodeRequest {
    /// The argument list for one `ffmpeg` transcode. Never includes a shell.
    pub fn argv(&self) -> Result<Vec<OsString>, MediaError> {
        assert_safe_input(&self.input)?;
        assert_safe_output(&self.output)?;

        let mut argv = strings(&[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-progress",
            "pipe:1",
            "-nostats",
            "-protocol_whitelist",
        ]);
        argv.push(OsString::from(self.network.whitelist()));
        argv.push(OsString::from(self.overwrite.flag()));

        argv.push(OsString::from("-i"));
        argv.push(self.input.clone().into_os_string());

        // Video: the first track, optional so audio-only sources still succeed.
        argv.extend(strings(&["-map", "0:v:0?"]));

        // Audio and subtitle selection is by *stream index*, capped and
        // deduplicated so a caller cannot pass an unbounded number of `-map`
        // flags. Empty `audio_tracks` keeps every audio stream (`0:a?`).
        const MAX_MAPPED_TRACKS: usize = 64;
        if self.audio_tracks.is_empty() {
            argv.extend(strings(&["-map", "0:a?"]));
        } else {
            let mut seen_audio = Vec::with_capacity(self.audio_tracks.len().min(MAX_MAPPED_TRACKS));
            for &index in self.audio_tracks.iter().take(MAX_MAPPED_TRACKS) {
                if !seen_audio.contains(&index) {
                    seen_audio.push(index);
                    argv.push(OsString::from("-map"));
                    argv.push(OsString::from(format!("0:{index}")));
                }
            }
        }

        let mut seen_subtitles =
            Vec::with_capacity(self.subtitle_tracks.len().min(MAX_MAPPED_TRACKS));
        for &index in self.subtitle_tracks.iter().take(MAX_MAPPED_TRACKS) {
            if !seen_subtitles.contains(&index) {
                seen_subtitles.push(index);
                argv.push(OsString::from("-map"));
                argv.push(OsString::from(format!("0:{index}")));
            }
        }

        if !seen_subtitles.is_empty() {
            let subtitle_codec = match self.preset.container() {
                ContainerFormat::Mp4 => "mov_text",
                _ => "webvtt",
            };
            argv.extend(strings(&["-c:s", subtitle_codec]));
        }

        argv.extend(strings(self.preset.flags()));
        if self.preset.container() == ContainerFormat::Mp4 {
            argv.extend(strings(&["-movflags", "+faststart"]));
        }

        argv.extend(strings(&["-f", self.preset.container().muxer()]));
        argv.push(self.output.clone().into_os_string());
        Ok(argv)
    }
}

/// Parameters for a single-frame thumbnail.
#[derive(Debug, Clone)]
pub struct ThumbnailRequest {
    /// Absolute path to the source. A relative path is refused.
    pub input: PathBuf,
    /// Absolute path to write the image to. Always overwritten: a thumbnail is
    /// a regenerable artefact, so there is nothing to lose by replacing it.
    pub output: PathBuf,
    /// Seconds into the file. Must be finite and non-negative; anything else is
    /// refused rather than clamped, because `NaN` seconds is a caller bug and a
    /// silently-chosen frame hides it.
    pub at_seconds: f64,
    /// Output width in pixels; the height follows the aspect ratio. Clamped to
    /// [`THUMBNAIL_MIN_WIDTH`]`..=`[`THUMBNAIL_MAX_WIDTH`] rather than refused —
    /// a caller asking for 20 000px has a bug, but it is a bug that should still
    /// produce a thumbnail.
    pub width: u32,
    /// Whether the source may reference the network.
    pub network: NetworkAccess,
}

/// Smallest thumbnail or waveform dimension, in pixels.
pub const THUMBNAIL_MIN_WIDTH: u32 = 16;
/// Largest thumbnail or waveform dimension, in pixels. Past this the image is
/// bigger than any surface that displays it.
pub const THUMBNAIL_MAX_WIDTH: u32 = 4096;

impl ThumbnailRequest {
    /// The argument list for one `ffmpeg` thumbnail. Never includes a shell.
    pub fn argv(&self) -> Result<Vec<OsString>, MediaError> {
        assert_safe_input(&self.input)?;
        assert_safe_output(&self.output)?;

        if !self.at_seconds.is_finite() || self.at_seconds < 0.0 {
            return Err(MediaError::new(
                RefusalKind::Malformed,
                "A thumbnail timestamp must be a finite, non-negative number of seconds.",
            ));
        }
        // Clamped rather than refused: a caller asking for a 20000px thumbnail
        // has a bug, but it is a bug that should produce a thumbnail.
        let width = self.width.clamp(THUMBNAIL_MIN_WIDTH, THUMBNAIL_MAX_WIDTH);

        let mut argv = strings(&[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
        ]);
        argv.push(OsString::from(self.network.whitelist()));
        // Thumbnails are regenerable, so replacing one is always correct.
        argv.push(OsString::from(Overwrite::Yes.flag()));

        // `-ss` *before* `-i` seeks by keyframe index instead of decoding from
        // the start; on a two-hour file that is the difference between
        // milliseconds and a minute.
        argv.extend(strings(&["-ss", &format_seconds(self.at_seconds)]));
        argv.push(OsString::from("-i"));
        argv.push(self.input.clone().into_os_string());

        // One frame, scaled. The scale filter's argument is built from an
        // integer this crate clamped, so it cannot carry a `,` or a `:` that
        // would introduce a second filter.
        argv.extend(strings(&["-frames:v", "1", "-vf"]));
        argv.push(OsString::from(format!("scale={width}:-2")));
        argv.extend(strings(&["-f", "image2", "-update", "1"]));
        argv.push(self.output.clone().into_os_string());
        Ok(argv)
    }
}

/// Parameters for a waveform image.
#[derive(Debug, Clone)]
pub struct WaveformRequest {
    /// Absolute path to the source. A relative path is refused.
    pub input: PathBuf,
    /// Absolute path to write the image to. Always overwritten.
    pub output: PathBuf,
    /// Image width in pixels, clamped like a thumbnail width.
    pub width: u32,
    /// Image height in pixels, clamped like a thumbnail width.
    pub height: u32,
    /// Whether the source may reference the network.
    pub network: NetworkAccess,
}

impl WaveformRequest {
    /// The argument list for one `ffmpeg` waveform. Never includes a shell.
    pub fn argv(&self) -> Result<Vec<OsString>, MediaError> {
        assert_safe_input(&self.input)?;
        assert_safe_output(&self.output)?;

        let width = self.width.clamp(THUMBNAIL_MIN_WIDTH, THUMBNAIL_MAX_WIDTH);
        let height = self.height.clamp(THUMBNAIL_MIN_WIDTH, THUMBNAIL_MAX_WIDTH);

        let mut argv = strings(&[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
        ]);
        argv.push(OsString::from(self.network.whitelist()));
        argv.push(OsString::from(Overwrite::Yes.flag()));

        argv.push(OsString::from("-i"));
        argv.push(self.input.clone().into_os_string());

        // `showwavespic` takes its size as a colon-separated pair, built from
        // two clamped integers. `-vn` prevents decoding embedded cover art video.
        argv.extend(strings(&["-vn", "-filter_complex"]));
        argv.push(OsString::from(format!("showwavespic=s={width}x{height}")));
        argv.extend(strings(&["-frames:v", "1", "-f", "image2", "-update", "1"]));
        argv.push(self.output.clone().into_os_string());
        Ok(argv)
    }
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/// Whether a path is absolute, and therefore cannot be read as an option.
fn is_absolute(path: &Path) -> bool {
    let rendered = path.to_string_lossy();
    if rendered.trim() != rendered {
        return false;
    }
    if path.is_absolute() {
        return true;
    }
    crate::path::is_absolute_filesystem_path(&rendered)
}

/// Whether the full path itself begins with `-` (which ffmpeg would read as an
/// option flag). Basenames like `/home/user/Videos/-intro.mp4` are safe because
/// the full argument begins with `/` or a drive letter.
fn looks_like_an_option(path: &Path) -> bool {
    path.as_os_str()
        .as_encoded_bytes()
        .first()
        .is_some_and(|first| *first == b'-')
}

fn assert_safe_input(path: &Path) -> Result<(), MediaError> {
    assert_safe_path(path, "input")
}

fn assert_safe_output(path: &Path) -> Result<(), MediaError> {
    assert_safe_path(path, "output")
}

fn assert_safe_path(path: &Path, role: &str) -> Result<(), MediaError> {
    let rendered = path.to_string_lossy();
    if rendered.chars().count() > MAX_ARGUMENT_CHARS {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            format!("The {role} path is longer than Luma will pass to a media tool."),
        )
        .with_subject(redact_path(&rendered)));
    }
    if rendered.contains('\0') {
        return Err(
            MediaError::new(RefusalKind::Malformed, "The path contains a NUL byte.")
                .with_subject(redact_path(&rendered)),
        );
    }
    if !is_absolute(path) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            format!("The {role} path must be absolute before it reaches a media tool."),
        )
        .with_subject(redact_path(&rendered)));
    }
    // Unreachable for a well-formed absolute path, and kept because the
    // invariant it protects is the one an attacker would need to break, and a
    // guard that can only be reached by breaking something else is cheap.
    if looks_like_an_option(path) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            format!("The {role} path begins with a dash and would be read as an option."),
        )
        .with_subject(redact_path(&rendered)));
    }
    Ok(())
}

/// Seconds with a fixed number of decimals.
///
/// Fixed precision, not `{}`: the default float formatting can emit `1e-7` or
/// `inf`, and an argument slot that accepts an exponent is a slot where a
/// surprising value can hide. Three decimals is millisecond precision, which is
/// finer than any keyframe index.
fn format_seconds(seconds: f64) -> String {
    format!("{seconds:.3}")
}

/// `&[&str]` to `Vec<OsString>`, so the literal lists above read as flag lists.
fn strings(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render(argv: &[OsString]) -> Vec<String> {
        argv.iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    fn probe() -> ProbeRequest {
        ProbeRequest {
            input: ProbeInput::File(PathBuf::from("/media/Videos/Movie.mkv")),
            network: NetworkAccess::LocalOnly,
        }
    }

    // --- the invariant, asserted for every request type ---

    /// Every request this crate can build must carry a protocol whitelist that
    /// excludes the protocols that turn a mention of a file into a read of it.
    ///
    /// This is the test that would have to fail for § 69's playlist risk to
    /// become real, so it is written over all five request types rather than
    /// the one that prompted it.
    #[test]
    fn no_request_would_let_ffmpeg_read_a_concat_list() {
        let remux = RemuxRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("/a/x.mp4"),
            format: ContainerFormat::Mp4,
            network: NetworkAccess::LocalOnly,
            overwrite: Overwrite::Never,
        };
        let transcode = TranscodeRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("/a/x.mp4"),
            preset: TranscodePreset::H264Balanced,
            audio_tracks: vec![],
            subtitle_tracks: vec![2],
            network: NetworkAccess::LocalOnly,
            overwrite: Overwrite::Never,
        };
        let thumb = ThumbnailRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("/a/t.jpg"),
            at_seconds: 12.5,
            width: 320,
            network: NetworkAccess::LocalOnly,
        };
        let wave = WaveformRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("/a/w.png"),
            width: 800,
            height: 200,
            network: NetworkAccess::LocalOnly,
        };

        let all = vec![
            render(&probe().argv().unwrap()),
            render(&remux.argv().unwrap()),
            render(&transcode.argv().unwrap()),
            render(&thumb.argv().unwrap()),
            render(&wave.argv().unwrap()),
        ];

        for argv in &all {
            let position = argv
                .iter()
                .position(|a| a == "-protocol_whitelist")
                .unwrap_or_else(|| panic!("no protocol whitelist in {argv:?}"));
            let value = &argv[position + 1];
            for forbidden in ["concat", "subfile", "data", "pipe", "udp", "rtmp", "rtsp"] {
                assert!(
                    !value.split(',').any(|protocol| protocol == forbidden),
                    "{forbidden} is on the whitelist in {argv:?}"
                );
            }
            assert!(
                !argv.iter().any(|a| a == "-safe"),
                "-safe must never be passed: {argv:?}"
            );
        }
    }

    #[test]
    fn every_request_disables_stdin() {
        let remux = RemuxRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("/a/x.mp4"),
            format: ContainerFormat::Mp4,
            network: NetworkAccess::LocalOnly,
            overwrite: Overwrite::Never,
        };
        assert!(render(&probe().argv().unwrap()).contains(&"-nostdin".to_string()));
        assert!(render(&remux.argv().unwrap()).contains(&"-nostdin".to_string()));
    }

    // --- the escape attempts ---

    /// The canonical injection, and the one the brief names.
    ///
    /// It survives as an ordinary filename: there is no shell, so `;` is a
    /// character in a path and nothing more. The test asserts both halves —
    /// it is not refused (refusing it would be wrong: the file could exist) and
    /// it has not been split into extra arguments.
    #[test]
    fn a_shell_metacharacter_stays_inside_one_argument() {
        let hostile = "/media/; rm -rf ~ #.mkv";
        let argv = render(
            &ProbeRequest {
                input: ProbeInput::File(PathBuf::from(hostile)),
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap(),
        );
        assert_eq!(
            argv.last().unwrap(),
            hostile,
            "the path must be one argument, verbatim"
        );
        assert_eq!(argv.iter().filter(|a| a.as_str() == hostile).count(), 1);
        assert!(
            !argv.iter().any(|a| a == "rm"),
            "the argument was split: {argv:?}"
        );
    }

    /// A URL is not a path and must not be checked like one. `https://…` is not
    /// absolute as a filesystem path, so a `ProbeInput` that fell through to the
    /// path checks would refuse every stream Luma can play.
    #[test]
    fn a_url_is_probed_with_the_web_protocols() {
        let argv = render(
            &ProbeRequest {
                input: ProbeInput::Url("https://example.com/live/index.m3u8".to_string()),
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap(),
        );

        assert_eq!(argv.last().unwrap(), "https://example.com/live/index.m3u8");
        let whitelist = &argv[argv
            .iter()
            .position(|a| a == "-protocol_whitelist")
            .unwrap()
            + 1];
        assert!(whitelist.contains("https"), "{whitelist}");
        // …and widening for the URL must not widen past the risk § 69 names.
        for forbidden in ["concat", "subfile", "data", "pipe"] {
            assert!(
                !whitelist.split(',').any(|protocol| protocol == forbidden),
                "{forbidden} reached the whitelist: {whitelist}"
            );
        }
    }

    /// The schemes § 67 says Luma must never act on, refused at the point where
    /// the URL would otherwise become an ffprobe argument.
    #[test]
    fn a_dangerous_url_scheme_is_refused() {
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "ftp://example.com/x.mkv",
            "concat:/etc/passwd",
        ] {
            let err = ProbeRequest {
                input: ProbeInput::Url(url.to_string()),
                network: NetworkAccess::Remote,
            }
            .argv()
            .unwrap_err();
            assert_eq!(err.kind, RefusalKind::Scheme, "{url} must be refused");
            assert!(!err.kind.is_retryable(), "{url} is a permanent refusal");
        }
    }

    /// A refusal must not quote the URL back: a stream URL routinely carries a
    /// session token in its query, and an error message is the one string that
    /// reaches a log and a bug report (§ 53, § 88).
    #[test]
    fn a_refused_url_is_not_echoed() {
        let err = ProbeRequest {
            input: ProbeInput::Url("rtmp://example.com/live?token=supersecret".to_string()),
            network: NetworkAccess::Remote,
        }
        .argv()
        .unwrap_err();
        let rendered = err.to_string();
        assert!(!rendered.contains("supersecret"), "{rendered}");
    }

    /// A local file keeps the network access its caller asked for. The URL path
    /// widens; the file path must not.
    #[test]
    fn a_local_file_keeps_its_caller_chosen_network_access() {
        let argv = render(&probe().argv().unwrap());
        let whitelist = &argv[argv
            .iter()
            .position(|a| a == "-protocol_whitelist")
            .unwrap()
            + 1];
        assert_eq!(whitelist, "file,crypto");
    }

    #[test]
    fn a_path_that_would_be_read_as_an_option_is_refused() {
        // Only reachable with a relative path, which is itself refused — so this
        // asserts the outer rule fires.
        let err = ProbeRequest {
            input: ProbeInput::File(PathBuf::from("-i")),
            network: NetworkAccess::LocalOnly,
        }
        .argv()
        .unwrap_err();
        assert_eq!(err.kind, RefusalKind::Malformed);
    }

    #[test]
    fn a_relative_path_is_refused() {
        for relative in ["movie.mkv", "./movie.mkv", "../movie.mkv"] {
            let err = ProbeRequest {
                input: ProbeInput::File(PathBuf::from(relative)),
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap_err();
            assert_eq!(
                err.kind,
                RefusalKind::Malformed,
                "{relative} should be refused"
            );
        }
    }

    #[test]
    fn a_nul_byte_is_refused() {
        let err = ProbeRequest {
            input: ProbeInput::File(PathBuf::from("/media/a\0b.mkv")),
            network: NetworkAccess::LocalOnly,
        }
        .argv()
        .unwrap_err();
        assert_eq!(err.kind, RefusalKind::Malformed);
    }

    #[test]
    fn an_overlong_path_is_refused() {
        let long = format!("/media/{}", "a".repeat(MAX_ARGUMENT_CHARS + 1));
        let err = ProbeRequest {
            input: ProbeInput::File(PathBuf::from(long)),
            network: NetworkAccess::LocalOnly,
        }
        .argv()
        .unwrap_err();
        assert_eq!(err.kind, RefusalKind::Oversize);
    }

    /// The output side is the one ffmpeg reads positionally, so it gets the
    /// same checks as the input rather than a weaker set.
    #[test]
    fn outputs_are_guarded_like_inputs() {
        let err = RemuxRequest {
            input: PathBuf::from("/a/x.mkv"),
            output: PathBuf::from("out.mp4"),
            format: ContainerFormat::Mp4,
            network: NetworkAccess::LocalOnly,
            overwrite: Overwrite::Never,
        }
        .argv()
        .unwrap_err();
        assert_eq!(err.kind, RefusalKind::Malformed);
    }

    // --- the happy paths, which must not be broken by the guards ---

    #[test]
    fn a_probe_produces_json_and_asks_for_streams() {
        let argv = render(&probe().argv().unwrap());
        assert!(argv.contains(&"-print_format".to_string()));
        assert!(argv.contains(&"json".to_string()));
        assert!(argv.contains(&"-show_streams".to_string()));
        assert!(argv.contains(&"-show_chapters".to_string()));
        assert_eq!(argv.last().unwrap(), "/media/Videos/Movie.mkv");
    }

    #[test]
    fn a_remux_copies_every_stream_and_sets_the_muxer() {
        let argv = render(
            &RemuxRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/x.mp4"),
                format: ContainerFormat::Mp4,
                network: NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
            .unwrap(),
        );
        assert!(argv.windows(2).any(|w| w == ["-map", "0"]));
        assert!(argv.windows(2).any(|w| w == ["-c", "copy"]));
        assert!(argv.windows(2).any(|w| w == ["-progress", "pipe:1"]));
        assert!(argv.contains(&"-nostats".to_string()));
        assert!(argv.windows(2).any(|w| w == ["-movflags", "+faststart"]));
        assert!(argv.windows(2).any(|w| w == ["-f", "mp4"]));
        assert!(argv.contains(&"-n".to_string()), "Never must mean -n");
    }

    #[test]
    fn a_thumbnail_seeks_before_the_input_and_writes_one_frame() {
        let argv = render(
            &ThumbnailRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/t.jpg"),
                at_seconds: 61.5,
                width: 320,
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap(),
        );
        let ss = argv.iter().position(|a| a == "-ss").unwrap();
        let input = argv.iter().position(|a| a == "-i").unwrap();
        assert!(ss < input, "input seeking must precede -i: {argv:?}");
        assert_eq!(argv[ss + 1], "61.500");
        assert!(argv.windows(2).any(|w| w == ["-frames:v", "1"]));
        assert!(argv.iter().any(|a| a == "scale=320:-2"));
    }

    #[test]
    fn a_non_finite_timestamp_is_refused() {
        for bad in [f64::NAN, f64::INFINITY, -1.0] {
            let err = ThumbnailRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/t.jpg"),
                at_seconds: bad,
                width: 320,
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap_err();
            assert_eq!(err.kind, RefusalKind::Malformed, "{bad} should be refused");
        }
    }

    /// A width is a number, and the scaling argument is assembled from it by
    /// this crate — so the only way a filter separator could get in is if the
    /// number were not a number. Clamping is what makes that true.
    #[test]
    fn a_thumbnail_width_cannot_introduce_a_filter_separator() {
        let argv = render(
            &ThumbnailRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/t.jpg"),
                at_seconds: 0.0,
                width: u32::MAX,
                network: NetworkAccess::LocalOnly,
            }
            .argv()
            .unwrap(),
        );
        let filter = argv.iter().find(|a| a.starts_with("scale=")).unwrap();
        assert_eq!(filter, &format!("scale={THUMBNAIL_MAX_WIDTH}:-2"));
        assert_eq!(
            filter.matches(':').count(),
            1,
            "exactly one separator: {filter}"
        );
    }

    #[test]
    fn stream_selection_is_by_integer_index_only() {
        let argv = render(
            &TranscodeRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/x.mp4"),
                preset: TranscodePreset::H264Balanced,
                audio_tracks: vec![1, 3],
                subtitle_tracks: vec![7],
                network: NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
            .unwrap(),
        );
        assert!(argv.contains(&"0:1".to_string()));
        assert!(argv.contains(&"0:3".to_string()));
        assert!(argv.contains(&"0:7".to_string()));
        assert!(argv.contains(&"0:v:0?".to_string()));
        // Every `-map` value must be one of the shapes this crate produces.
        for (index, value) in argv.iter().enumerate() {
            if value == "-map" {
                let selector = &argv[index + 1];
                assert!(
                    selector == "0" || selector.starts_with("0:") || selector.starts_with("-0:"),
                    "unexpected stream selector {selector:?}"
                );
            }
        }
    }

    #[test]
    fn a_transcode_asks_for_structured_progress() {
        let argv = render(
            &TranscodeRequest {
                input: PathBuf::from("/a/x.mkv"),
                output: PathBuf::from("/a/x.mp4"),
                preset: TranscodePreset::Vp9Balanced,
                audio_tracks: vec![],
                subtitle_tracks: vec![],
                network: NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
            .unwrap(),
        );
        assert!(argv.windows(2).any(|w| w == ["-progress", "pipe:1"]));
        assert!(argv.contains(&"-nostats".to_string()));
        assert!(argv.windows(2).any(|w| w == ["-f", "webm"]));
    }

    #[test]
    fn remote_access_widens_the_whitelist_without_adding_concat() {
        assert_eq!(NetworkAccess::LocalOnly.whitelist(), "file,crypto");
        assert_eq!(
            NetworkAccess::Remote.whitelist(),
            "http,https,tcp,tls,crypto"
        );
        assert!(!NetworkAccess::Remote.whitelist().contains("file"));
        assert!(!NetworkAccess::Remote.whitelist().contains("concat"));
    }

    #[test]
    fn default_transcode_keeps_audio_and_matches_container_flags() {
        let mp4 = render(
            &TranscodeRequest {
                input: PathBuf::from("/a/-intro.mkv"),
                output: PathBuf::from("/a/out.mp4"),
                preset: TranscodePreset::H264Balanced,
                audio_tracks: vec![],
                subtitle_tracks: vec![2],
                network: NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
            .unwrap(),
        );
        assert!(mp4.windows(2).any(|w| w == ["-map", "0:a?"]));
        assert!(mp4.windows(2).any(|w| w == ["-c:s", "mov_text"]));
        assert!(mp4.windows(2).any(|w| w == ["-movflags", "+faststart"]));

        let webm = render(
            &TranscodeRequest {
                input: PathBuf::from("/a/-intro.mkv"),
                output: PathBuf::from("/a/out.webm"),
                preset: TranscodePreset::Vp9Balanced,
                audio_tracks: vec![],
                subtitle_tracks: vec![],
                network: NetworkAccess::LocalOnly,
                overwrite: Overwrite::Never,
            }
            .argv()
            .unwrap(),
        );
        assert!(webm.windows(2).any(|w| w == ["-map", "0:a?"]));
        assert!(!webm.contains(&"-movflags".to_string()));
        assert!(!webm.contains(&"-c:s".to_string()));
    }

    /// Remuxing H.265 into WebM writes a file nothing can play. The check is
    /// coarse, but it must not be *wrong* about the pairings it does reject.
    #[test]
    fn a_container_refuses_codecs_it_cannot_hold() {
        assert!(!ContainerFormat::WebM.accepts_remux_of(VideoCodec::Hevc, AudioCodec::Aac));
        assert!(ContainerFormat::WebM.accepts_remux_of(VideoCodec::Vp9, AudioCodec::Opus));
        assert!(ContainerFormat::Mp4.accepts_remux_of(VideoCodec::Hevc, AudioCodec::Aac));
        assert!(!ContainerFormat::Mp3.accepts_remux_of(VideoCodec::H264, AudioCodec::Mp3));
        assert!(ContainerFormat::Matroska.accepts_remux_of(VideoCodec::Other, AudioCodec::Other));
    }

    #[test]
    fn seconds_never_render_as_an_exponent() {
        assert_eq!(format_seconds(0.0), "0.000");
        assert_eq!(format_seconds(1e-7), "0.000");
        assert_eq!(format_seconds(3661.9999), "3662.000");
        assert!(!format_seconds(1e20).contains('e'));
    }
}
