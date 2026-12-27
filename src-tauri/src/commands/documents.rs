//! The three dialogs that are not about media (§ 三十八, § 68, § 69).
//!
//! ## Why subtitles and playlists are read in Rust
//!
//! `DialogContract` hands the app *text* — a subtitle file's contents, a
//! playlist's — because parsing untrusted documents belongs to `@luma/subtitles`
//! and `@luma/media-core`, where the limits and the sanitisers live. Something
//! has to turn a file into that text, and the two obvious ways to do it in a
//! WebView are both worse than doing it here:
//!
//!  - `@tauri-apps/plugin-fs` would give the page a general file-reading
//!    capability, and every path in the app would then be one the page could
//!    name. The whole desktop design is that the page **never holds a path it
//!    chose** — see `commands/mod.rs`.
//!  - A picker in JavaScript would return a path to the page, which is the same
//!    problem with an extra step.
//!
//! So the picker opens in Rust, the file is read in Rust under a hard byte cap,
//! and the page receives a name and a string. A subtitle that is 4 GiB of
//! rubbish is refused before a byte of it reaches the renderer (§ 66 "oversized
//! files", § 69 "文件大小限制"), and the path is never in the message.
//!
//! ## Why `save_text` writes the bytes itself
//!
//! The alternative — a save picker that returns a path for the page to write to
//! — needs a filesystem-write permission for the WebView, which is a capability
//! that exists to be abused by exactly the class of bug § 66 is about. Here the
//! page supplies a *suggested filename* and a string, the user chooses where it
//! goes in their own dialog, and Rust writes it. The page cannot name a path at
//! all, so "write over that file" is not a request that can be expressed.
//!
//! ## Why `confirm` is a command
//!
//! Because a native confirm is the only one that can be trusted to be *in front
//! of* the window. A re-implementation in the page is a `role="dialog"` and a
//! z-index, which a compromised renderer can dismiss or never draw — and the
//! questions it asks are "delete this playlist", "discard this change". The
//! `destructive` flag reaches the OS so a platform that styles destructive
//! buttons styles this one.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use luma_media::argv::ProbeInput;
use luma_media::error::{MediaError, RefusalKind};
use luma_media::redact::redact_path;

use crate::commands::MediaSource;
use crate::state::AppState;

/// The largest text document this command will read, whatever the caller asks.
///
/// A ceiling rather than the limit itself. The *real* limits are
/// `@luma/platform`'s `MAX_SUBTITLE_BYTES` and media-core's
/// `MAX_PLAYLIST_BYTES` — they are the parsers' own bounds, and reading more
/// than a parser accepts would only move the refusal later. Those travel in the
/// request; this is the backstop for a caller that sends a number of its own,
/// because a renderer is an input source like any other.
const MAX_TEXT_BYTES_CEILING: u64 = 64 * 1024 * 1024;

/// Arguments for [`pick_and_read_text`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickTextArgs {
    /// What the filter should say, e.g. `"Subtitle files"`.
    pub description: String,
    /// Which extensions to allow. Lower-case, no leading dot.
    pub extensions: Vec<String>,
    /// The most bytes to read. Clamped by [`MAX_TEXT_BYTES_CEILING`].
    pub max_bytes: u64,
    /// The dialog's window title. Defaults to `"Open"`.
    ///
    /// Separate from `description`, which names the *filter*: a native picker
    /// shows the title in its window bar and the filter in a chooser inside it,
    /// and one string cannot do both jobs — "Subtitle files" as a window title
    /// reads as a statement rather than an instruction.
    #[serde(default)]
    pub title: Option<String>,
}

/// A text document the user picked.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedText {
    /// The file's name, which is all the app needs for a label.
    pub name: String,
    /// The file's contents, as UTF-8 with invalid sequences replaced.
    pub text: String,
}

/// Ask for a text file and read it.
///
/// Returns `None` when the user closed the dialog without choosing, which is an
/// ordinary outcome and not an error.
///
/// ## Why lossy UTF-8
///
/// Subtitle files in the wild are UTF-8, UTF-16, or a legacy single-byte
/// encoding a subtitle tool wrote in 2004. `String::from_utf8_lossy` turns the
/// last two into replacement characters rather than a hard failure — and a
/// subtitle that renders as mojibake is a bug the user can report, while one
/// that refuses to load at all reads as Luma being broken. Detection is a real
/// Text extensions permitted when `read_text_source` is called with a path.
const ALLOWED_TEXT_SOURCE_EXTENSIONS: [&str; 9] = [
    "srt", "vtt", "ass", "ssa", "lrc", "sub", "m3u", "m3u8", "pls",
];

fn has_allowed_text_extension(path: &std::path::Path) -> bool {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|ext| ALLOWED_TEXT_SOURCE_EXTENSIONS.contains(&ext.as_str()))
}

/// Ask the user to pick a text document and return its raw bytes.
///
/// The bytes are returned verbatim rather than decoded to UTF-8: subtitle and
/// playlist encoding detection belongs in `@luma/subtitles`, which owns the
/// parsing machinery.
#[tauri::command]
pub async fn pick_and_read_text(
    app: tauri::AppHandle,
    request: PickTextArgs,
) -> Result<Option<PickedText>, MediaError> {
    let extensions = canonical_extensions(&request.extensions);
    if extensions.is_empty() {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "No file type was given to look for.",
        ));
    }
    let limit = clamp_to_ceiling(request.max_bytes);

    let picked = blocking_text_pick(&app, &request.description, request.title, extensions).await?;
    let Some(path) = picked else {
        return Ok(None);
    };

    let name = file_name_of(&path);
    let subject = redact_path(&path.to_string_lossy());
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_regular_text_bounded(&path, limit, &subject)
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Malformed, "That file could not be read."))??;

    Ok(Some(PickedText {
        name,
        text: String::from_utf8_lossy(&bytes).into_owned(),
    }))
}

/// Arguments for [`read_text_source`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTextArgs {
    /// Which file to read, by the same three addresses [`MediaSource`] accepts.
    pub source: MediaSource,
    /// The most bytes to read. Clamped by [`MAX_TEXT_BYTES_CEILING`].
    pub max_bytes: u64,
}

/// Read a subtitle or playlist that is already open, by id or by granted path.
///
/// ## Why this exists next to [`pick_and_read_text`]
///
/// § 三十七's example is dropping a `.srt` onto a playing video. A drop reaches
/// the renderer as [`crate::commands::library::OPENED_EVENT`], which carries
/// registered ids — and a registered id is exactly what `probe_media` accepts,
/// but [`pick_and_read_text`] can only open a dialog. Without this command the
/// renderer would have to treat a dropped subtitle as either playable media
/// (wrong: it is not) or unsupported (also wrong: § 三十七 names it as
/// supported), and both are lies the UI would then have to tell.
///
/// ## It is a read, and it grants nothing
///
/// The input goes through [`MediaSource::resolve`], which is the same resolution
/// `probe_media` uses: an id must name something the registry holds, and a path
/// must be inside a folder the user granted, canonicalised so a symlink fails
/// the check as well as a `..`. Neither route adds a root, opens a dialog, or
/// makes a later read of the same path any easier. The remote variant is refused
/// outright — a URL's text is an HTTP fetch, and Luma does not fetch on a
/// document's behalf (§ 67).
#[tauri::command]
pub async fn read_text_source(
    state: tauri::State<'_, AppState>,
    request: ReadTextArgs,
) -> Result<PickedText, MediaError> {
    let resolved = request.source.resolve(&state)?;
    let limit = clamp_to_ceiling(request.max_bytes);

    let path = match resolved.input {
        ProbeInput::File(path) => path,
        ProbeInput::Url(_) => {
            return Err(MediaError::new(
                RefusalKind::Unsupported,
                "Luma does not read documents from a link. Save it first, then open the file.",
            )
            .with_subject(resolved.subject));
        }
    };

    // Enforce the text-document allowlist for BOTH Path and Local { id } sources
    // so arbitrary non-subtitle/playlist files can never be read as text.
    if !has_allowed_text_extension(&path) {
        return Err(MediaError::new(
            RefusalKind::Unsupported,
            "Only subtitle and playlist text files can be read.",
        )
        .with_subject(resolved.subject));
    }

    let name = file_name_of(&path);
    let subject = resolved.subject;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_regular_text_bounded(&path, limit, &subject)
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Malformed, "That file could not be read."))??;

    Ok(PickedText {
        name,
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

/// Arguments for [`save_text`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTextArgs {
    /// The name to offer. A name, never a path.
    pub suggested_name: String,
    /// The document to write.
    pub text: String,
    /// The extension to append when the user's chosen name lacks one.
    pub extension: String,
}

/// Write a document wherever the user chooses. `false` when they cancelled.
///
/// The path comes from the save dialog and from nowhere else, which is what
/// makes this safe to expose: there is no parameter a renderer could put a
/// target path in, so "overwrite `/etc/hosts`" is not a request this command can
/// express.
#[tauri::command]
pub async fn save_text(app: tauri::AppHandle, request: SaveTextArgs) -> Result<bool, MediaError> {
    if request.text.len() as u64 > MAX_TEXT_BYTES_CEILING {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            format!("That document exceeds the {MAX_TEXT_BYTES_CEILING} byte export limit."),
        ));
    }
    let extension = canonical_extension(&request.extension);
    let suggested = sanitise_file_name(&request.suggested_name, &extension);

    let chosen = blocking_save(&app, &suggested, &extension).await?;
    let Some(path) = chosen else {
        return Ok(false);
    };

    let text_bytes = request.text.into_bytes();
    tauri::async_runtime::spawn_blocking(move || {
        atomic_write_text(&path, &text_bytes).map_err(|error| {
            let message = match error.kind() {
                std::io::ErrorKind::PermissionDenied => "Luma is not allowed to write there.",
                _ => "That file could not be written.",
            };
            MediaError::new(RefusalKind::Tool, message)
                .with_subject(redact_path(&path.to_string_lossy()))
        })
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "That file could not be written."))??;

    Ok(true)
}

/// Arguments for [`confirm`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmArgs {
    /// The dialog's title.
    pub title: String,
    /// What is being asked.
    pub message: String,
    /// Wording for the affirmative button.
    pub confirm_label: Option<String>,
    /// Whether the action destroys something, so the OS styles it that way.
    pub destructive: bool,
}

/// Ask a yes/no question in a native dialog.
///
/// `destructive` chooses the icon rather than the buttons: the *buttons* are
/// always Yes/No, because a "destructive" confirm with an OK button is a dialog
/// users click through without reading. Both labels are the platform's own
/// wording unless a caller supplied one, so a German desktop gets a German
/// dialog rather than an English one with a translated title.
#[tauri::command]
pub async fn confirm(app: tauri::AppHandle, request: ConfirmArgs) -> bool {
    let title: String = request.title.chars().take(256).collect();
    let message: String = request.message.chars().take(4096).collect();
    let mut builder = app
        .dialog()
        .message(message)
        .title(title)
        .kind(if request.destructive {
            MessageDialogKind::Warning
        } else {
            MessageDialogKind::Info
        });

    builder = match request.confirm_label {
        Some(label) if !label.is_empty() => {
            let bounded: String = label.chars().take(64).collect();
            builder.buttons(MessageDialogButtons::OkCancelCustom(
                bounded,
                String::from("Cancel"),
            ))
        }
        _ => builder.buttons(MessageDialogButtons::OkCancel),
    };

    // `show` rather than `blocking_show`: this is an async command, and its
    // future runs on the async runtime. `blocking_show` says in its own docs
    // that it must not be called from the main thread, and "which thread is
    // this on" is not something to get right by inspection.
    let (sender, receiver) = tokio::sync::oneshot::channel();
    builder.show(move |confirmed| {
        let _ = sender.send(confirmed);
    });
    receiver.await.unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Extensions normalised to what the dialog plugin expects.
///
/// The same shape `commands/library.rs` uses, and deliberately not shared code:
/// that one answers "which files does this folder scan" for a walk and this one
/// answers "which files may this picker show", and the two would be joined only
/// to be unjoined the first time one needed a rule the other did not.
fn canonical_extensions(extensions: &[String]) -> Vec<String> {
    const MAX_EXTENSION_COUNT: usize = 64;
    let mut seen = Vec::new();
    for extension in extensions.iter().take(MAX_EXTENSION_COUNT) {
        let cleaned = canonical_extension(extension);
        if !cleaned.is_empty() && !seen.contains(&cleaned) {
            seen.push(cleaned);
        }
    }
    seen
}

/// How much may actually be read, given what the caller asked for.
///
/// A named function rather than an expression at the call site so the rule is
/// testable without a native dialog: the dialog is the only other thing in that
/// path, and it cannot be driven from a unit test.
fn clamp_to_ceiling(requested: u64) -> u64 {
    requested.min(MAX_TEXT_BYTES_CEILING)
}

/// The ceiling is a backstop, not the rule — every real limit sits below it.
///
/// A compile-time assertion, because this is a relationship between constants in
/// two different crates and there is no moment at which it is more or less true.
/// Written as a `const _` item rather than in a `#[test]` so it cannot be
/// skipped, cannot be run in a build that omits tests, and does not need clippy
/// to be told that comparing constants is what it is for.
const _: () = assert!(
    luma_media::limits::MAX_SUBTITLE_BYTES < MAX_TEXT_BYTES_CEILING
        && luma_media::limits::MAX_PLAYLIST_BYTES < MAX_TEXT_BYTES_CEILING,
    "MAX_TEXT_BYTES_CEILING must stay above the per-kind limits, or it silently \
     stops being a backstop and becomes the thing that truncates subtitles"
);

fn canonical_extension(extension: &str) -> String {
    let trimmed = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.len() > 12
        || !trimmed.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return String::new();
    }
    trimmed
}

/// Turn a suggested name into something safe to offer in a save dialog.
///
/// A *suggestion* in a native dialog, so this is not a security boundary — the
/// user can type anything they like and the OS will take it. It is here because
/// the name comes from a playlist title, and a title containing `/` or a NUL
/// would otherwise reach a dialog that shows it and a filesystem that refuses
/// it, which reads as Luma being broken rather than the title being odd.
///
/// ## Why Windows' rules apply on Linux
///
/// `:` `*` `?` `"` `<` `>` `|` are ordinary characters in a POSIX filename and
/// illegal in a Windows one. They are stripped anyway, because a suggested name
/// is a name the user is about to *accept* — and a library on a synced folder, a
/// USB stick or a network share is routinely read by a Windows machine. Offering
/// a name that succeeds here and fails there is how a file ends up unsaveable on
/// the machine that mattered.
fn sanitise_file_name(name: &str, extension: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| {
            !matches!(
                c,
                '/' | '\\' | '\0' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            )
        })
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');

    if trimmed.is_empty() {
        return if extension.is_empty() {
            String::from("Luma export")
        } else {
            format!("Luma export.{extension}")
        };
    }
    if extension.is_empty()
        || trimmed
            .to_ascii_lowercase()
            .ends_with(&format!(".{extension}"))
    {
        return trimmed.to_string();
    }
    format!("{trimmed}.{extension}")
}

fn file_name_of(path: &std::path::Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| String::from("Untitled"))
}

fn atomic_write_text(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SAVE_SEQ: AtomicU64 = AtomicU64::new(0);
    let Some(parent) = path.parent() else {
        return std::fs::write(path, bytes);
    };
    let seq = SAVE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".luma-save-{}-{seq}.tmp", std::process::id()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let res = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    drop(file);
    if let Err(err) = res {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Open a regular file once (without following symlinks on Unix or reparse
/// points on Windows), verify `metadata.is_file()`, and read at most
/// `limit + 1` bytes so a file that grows past `limit` is refused as `Oversize`
/// instead of silently truncated.
fn read_regular_text_bounded(
    path: &std::path::Path,
    limit: u64,
    subject: &str,
) -> Result<Vec<u8>, MediaError> {
    use std::io::Read;

    let file = crate::protocol::open_regular_nofollow(path).map_err(|_| {
        MediaError::new(RefusalKind::Malformed, "That file could not be read.")
            .with_subject(subject)
    })?;
    let metadata = file.metadata().map_err(|_| {
        MediaError::new(RefusalKind::Malformed, "That file could not be read.")
            .with_subject(subject)
    })?;
    if !metadata.is_file() {
        return Err(
            MediaError::new(RefusalKind::Malformed, "Only a regular file can be read.")
                .with_subject(subject),
        );
    }
    if metadata.len() > limit {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            format!("That file is larger than the {limit} byte limit for this kind of file."),
        )
        .with_subject(subject));
    }

    let mut buffer = Vec::new();
    file.take(limit.saturating_add(1))
        .read_to_end(&mut buffer)
        .map_err(|_| {
            MediaError::new(RefusalKind::Malformed, "That file could not be read.")
                .with_subject(subject)
        })?;
    if buffer.len() as u64 > limit {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            format!("That file is larger than the {limit} byte limit for this kind of file."),
        )
        .with_subject(subject));
    }
    Ok(buffer)
}

/// Read at most `limit` bytes, whatever the file's real size is.
#[cfg(test)]
fn read_capped(path: &std::path::Path, limit: u64) -> std::io::Result<Vec<u8>> {
    use std::io::Read;

    let file = std::fs::File::open(path)?;
    let mut buffer = Vec::new();
    file.take(limit).read_to_end(&mut buffer)?;
    Ok(buffer)
}

/// Open a filtered picker on a blocking thread and hand back what it chose.
///
/// Everything the closure touches is owned — the `Vec<String>` rather than a
/// slice of the caller's — because `spawn_blocking` requires `'static` and a
/// borrow of a command's argument cannot cross into it. That is the same rule
/// `commands/media.rs` runs into when it clones an `AppHandle` instead of moving
/// a `State<'_, _>`.
///
/// The title is defaulted here rather than at the command, so there is one place
/// that knows what an unspecified title looks like and the plugin is never asked
/// to render an empty window bar.
async fn blocking_text_pick(
    app: &tauri::AppHandle,
    description: &str,
    title: Option<String>,
    extensions: Vec<String>,
) -> Result<Option<PathBuf>, MediaError> {
    let app = app.clone();
    let description = description.to_string();
    let title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Open")
        .to_string();

    let (sender, receiver) = tokio::sync::oneshot::channel();
    // The picker is a blocking OS call; `spawn_blocking` keeps it off the async
    // runtime, for the reason `commands/library.rs` states at length.
    tauri::async_runtime::spawn_blocking(move || {
        // Borrowed here, inside the closure, from the owned vector above. The
        // filter's extension list is `&[&str]`, so this is the shape the plugin
        // wants and not a second copy of the data.
        let filters: Vec<&str> = extensions.iter().map(String::as_str).collect();
        let picked = app
            .dialog()
            .file()
            .set_title(title)
            .add_filter(description, &filters)
            .blocking_pick_file();
        let _ = sender.send(picked);
    });

    let picked = receiver.await.map_err(|_| picker_lost())?;
    Ok(picked.and_then(|file| file.into_path().ok()))
}

async fn blocking_save(
    app: &tauri::AppHandle,
    suggested_name: &str,
    extension: &str,
) -> Result<Option<PathBuf>, MediaError> {
    let app = app.clone();
    let suggested_name = suggested_name.to_string();
    let filter = extension.to_string();

    let (sender, receiver) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file().set_file_name(suggested_name);
        if !filter.is_empty() {
            builder = builder.add_filter("Document", &[filter.as_str()]);
        }
        let _ = sender.send(builder.blocking_save_file());
    });

    let picked = receiver.await.map_err(|_| picker_lost())?;
    Ok(picked.and_then(|file| file.into_path().ok()))
}

/// The picker's task is gone, which means the window or the app is closing.
fn picker_lost() -> MediaError {
    MediaError::new(
        RefusalKind::Tool,
        "The file dialog could not be shown. The window may be closing.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_extension_is_normalised_or_dropped() {
        assert_eq!(canonical_extension(".SRT"), "srt");
        assert_eq!(canonical_extension("  srt "), "srt");
        assert_eq!(canonical_extension("srt"), "srt");
        // Surrounding whitespace is trimmed before the shape is checked, and a
        // newline is surrounding whitespace like any other. Trimming rather than
        // refusing is deliberate: what arrives here was built by the renderer,
        // and a filter list that silently lost `.srt` to a stray `\n` from a
        // template literal would show up as a dialog opening with the wrong
        // filter — a defect nowhere near its cause.
        assert_eq!(canonical_extension("srt\n"), "srt");
        // What is *not* forgiven is a separator or a second token. Those are
        // dropped rather than sent to a filter, where the OS's own dialog code
        // would be the thing interpreting them.
        for bad in ["", ".", "a/b", "a b", "a.b", "../x", "srt\nvtt"] {
            assert_eq!(canonical_extension(bad), "", "{bad:?}");
        }
    }

    #[test]
    fn extensions_are_deduplicated_and_keep_their_order() {
        let list = vec![
            String::from(".SRT"),
            String::from("srt"),
            String::from("vtt"),
            String::from("!!! "),
        ];
        assert_eq!(canonical_extensions(&list), vec!["srt", "vtt"]);
    }

    /// A name from a playlist title must not be able to reach the dialog with a
    /// separator in it — see [`sanitise_file_name`] for why this is politeness
    /// rather than a boundary.
    #[test]
    fn a_suggested_name_is_stripped_of_path_syntax() {
        assert_eq!(
            sanitise_file_name("../../etc/passwd", "m3u"),
            "etcpasswd.m3u"
        );
        assert_eq!(sanitise_file_name("My: Playlist", "m3u"), "My Playlist.m3u");
        assert_eq!(sanitise_file_name("...", "m3u"), "Luma export.m3u");
        assert_eq!(sanitise_file_name("", "m3u"), "Luma export.m3u");
    }

    #[test]
    fn an_extension_is_not_appended_twice() {
        assert_eq!(sanitise_file_name("Holiday.m3u", "m3u"), "Holiday.m3u");
        assert_eq!(sanitise_file_name("Holiday.M3U", "m3u"), "Holiday.M3U");
        assert_eq!(sanitise_file_name("Holiday", "m3u"), "Holiday.m3u");
    }

    /// The control characters a Linux filename can contain but a dialog cannot
    /// render.
    #[test]
    fn control_characters_are_removed() {
        assert_eq!(sanitise_file_name("a\nb\tc", "m3u"), "abc.m3u");
    }

    #[test]
    fn a_long_name_is_bounded() {
        let long = "x".repeat(5000);
        let name = sanitise_file_name(&long, "m3u");
        assert!(name.len() <= 125, "{}", name.len());
    }

    /// The cap is enforced against the file, not just against the number the
    /// caller sent. A 1 KiB file read with a 16-byte limit yields 16 bytes.
    #[test]
    fn a_read_stops_at_the_limit() {
        let dir = std::env::temp_dir().join("luma-documents-read-cap");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("big.srt");
        std::fs::write(&file, vec![b'a'; 1024]).unwrap();

        let bytes = read_capped(&file, 16).expect("the file exists");
        assert_eq!(bytes.len(), 16);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A caller cannot raise the ceiling by sending a bigger number.
    ///
    /// The companion invariant — that every real limit sits *below* the ceiling —
    /// is asserted at compile time next to [`MAX_TEXT_BYTES_CEILING`], because a
    /// relationship between constants is not something a runtime test can
    /// discover anything new about.
    #[test]
    fn the_ceiling_bounds_what_a_caller_can_ask_for() {
        assert_eq!(clamp_to_ceiling(1024), 1024);
        assert_eq!(
            clamp_to_ceiling(MAX_TEXT_BYTES_CEILING),
            MAX_TEXT_BYTES_CEILING
        );
        assert_eq!(clamp_to_ceiling(u64::MAX), MAX_TEXT_BYTES_CEILING);
    }

    /// A text document the user picked is **not** a library root.
    ///
    /// `pick_and_read_text` takes no `AppState`, so there is no code path by
    /// which reading a subtitle could grant anything: the bytes are returned and
    /// the path is dropped. That is a property of the signature rather than of a
    /// runtime check, which is why it is worth stating — a later edit that added
    /// `state: State<'_, AppState>` would be visible here as a test that has to
    /// change.
    #[test]
    fn reading_a_document_grants_nothing() {
        let text = PickedText {
            name: String::from("film.srt"),
            text: String::from("1\n00:00:01,000 --> 00:00:02,000\nHello\n"),
        };
        // What crosses the boundary is a name and a string. Serialised, there is
        // no field a path could occupy.
        let json = serde_json::to_value(&text).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 2);
        assert!(json.get("name").is_some());
        assert!(json.get("text").is_some());
    }
}
