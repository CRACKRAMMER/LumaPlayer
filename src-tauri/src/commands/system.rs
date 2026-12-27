//! The commands that hand something to, or ask something of, the operating
//! system.
//!
//! Most of them are ways for the renderer to make the machine *do* something
//! outside the window — launch a browser, open a file manager — and those are
//! the kind of command that ends up in a CVE if it takes its argument on trust.
//! § 66 names "file URL exposure" and "arbitrary command execution" as the risks,
//! and these are where the two would live.
//!
//! The exceptions ask rather than act: [`platform_info`] and [`home_directory`]
//! answer questions that only the shell can answer correctly. Neither takes an
//! argument, which is what makes them safe to expose — there is nothing for a
//! caller to supply.
//!
//! ## Why neither takes a command
//!
//! There is no `shell_open(program, args)` here and there must not be. A command
//! that takes a program name is a command that runs one, and the guard against
//! that is not a blocklist of dangerous programs — it is not having the command.
//! [`open_external`] opens a URL in the user's browser through the desktop,
//! which is a fixed operation on a validated scheme; [`reveal_in_file_manager`]
//! shows a file the user already opened, in a file manager that was chosen by
//! the desktop environment rather than by the request.
//!

use std::path::PathBuf;

use serde::Deserialize;

use super::desktop_open;
use luma_media::error::{MediaError, RefusalKind};
use luma_media::path::assert_revealable_path;
#[cfg(test)]
use luma_media::url::assert_openable_external;

use crate::state::AppState;

/// Open a URL in the user's browser.
///
/// The URL comes from Luma's own UI — a link in an about box, a "watch on the
/// web" affordance, an error message offering the codec's documentation — and it
/// is still validated, because "it comes from our own UI" is an assumption that
/// stops being true the first time a URL is built from media metadata.
///
/// [`assert_openable_external`] is the shared guard: `http` and `https` only, so
/// `javascript:`, `file:`, `data:` and every platform's own scheme are refused
/// before the operating system sees them.
#[tauri::command]
pub async fn open_external(request: OpenExternalArgs) -> Result<(), MediaError> {
    let url = luma_media::url::validate_openable_external(&request.url)?;
    tauri::async_runtime::spawn_blocking(move || {
        desktop_open::link(&url)
            .map_err(|_| MediaError::new(RefusalKind::Tool, "The browser could not be opened."))
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "The browser could not be opened."))?
}

/// Show a file in the desktop's file manager.
///
/// ## The two checks, and why both
///
/// [`assert_revealable_path`] is the portable one: an absolute path, no `..`, no
/// scheme. It is the same guard `@luma/platform` applies in the web build, where
/// it exists to stop a library entry that arrived from an untrusted playlist from
/// becoming a navigation.
///
/// [`AppState::is_within_granted_root`] is the desktop-only one, and it is the
/// stronger of the two: a reveal is an OS-level action on a real file, and the
/// only files that should get one are the files the user opened. A path that
/// passes the lexical check but sits outside every folder the user chose is
/// refused — which is what stops the renderer from popping a file manager open at
/// an arbitrary location and calling it a feature.
///
/// Revealing is not reading, so this is not an information disclosure in the way
/// streaming a file would be. It is still an action taken on the user's desktop
/// at the renderer's request, and the gate is the same one everything else uses
/// because that is the gate that has been thought about.
#[tauri::command]
pub async fn reveal_in_file_manager(
    state: tauri::State<'_, AppState>,
    request: RevealArgs,
) -> Result<(), MediaError> {
    let location = assert_revealable_path(&request.path)?;
    let canonical = state.resolve_within_granted_root(&PathBuf::from(location))?;
    let subject = luma_media::redact::redact_path(&canonical.to_string_lossy());

    tauri::async_runtime::spawn_blocking(move || {
        desktop_open::reveal(&canonical).map_err(|_| {
            MediaError::new(RefusalKind::Tool, "The file manager could not be opened.")
                .with_subject(subject)
        })
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "The file manager could not be opened."))?
}

/// Arguments for [`open_external`].
#[derive(Debug, Deserialize)]
pub struct OpenExternalArgs {
    /// An `http` or `https` URL.
    pub url: String,
}

/// Arguments for [`reveal_in_file_manager`].
#[derive(Debug, Deserialize)]
pub struct RevealArgs {
    /// An absolute path inside a folder the user opened.
    pub path: String,
}

/// The user's home directory, for `~` expansion (§ 三十八, `PathsContract`).
///
/// ## Why this is a command and not a JavaScript string operation
///
/// A page cannot discover the home directory, and every attempt to derive it
/// from the WebView's environment produces the *desktop session's* answer on
/// Linux and `undefined` on Windows, where no environment variable means the
/// same thing. `tauri::path::PathResolver::home_dir` asks the platform's own
/// API, and it is the only source that is right on all three.
///
/// ## Why handing this to the renderer is acceptable, stated rather than assumed
///
/// It is a real path and it does cross the boundary, so the argument for it is
/// worth writing down. § 88 forbids a *local media path* leaving the device —
/// this is not one, it is the same public fact every file dialog already shows.
/// It is not derived from anything the user opened, it grants nothing (a grant
/// comes only from [`crate::commands::library::pick_and_grant_folder`]), and it
/// cannot be used to name a file to any command that reads one: every such
/// command checks containment against a granted root first.
///
/// The alternative — resolving `~/Videos/film.mkv` here and returning the result
/// — would hand back the *same* information plus the rest of the path, and would
/// add a command that turns a caller-supplied string into a real path. That is
/// the one primitive this whole design exists to avoid, so the narrower command
/// is the better one.
#[tauri::command]
pub fn home_directory(app: tauri::AppHandle) -> Option<String> {
    use tauri::Manager;

    app.path()
        .home_dir()
        .ok()
        .map(|home| home.to_string_lossy().into_owned())
}

/// Query whether the main window is currently in native OS fullscreen.
#[tauri::command]
pub fn is_window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, MediaError> {
    window.is_fullscreen().map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "Could not read the window fullscreen state.",
        )
    })
}

/// Enter or exit native OS fullscreen on the main window.
///
/// Used when native `libmpv` rendering is active so `GtkGLArea` fills the
/// display underneath the transparent WebView instead of DOM `:fullscreen::backdrop`
/// obscuring the OpenGL surface.
#[tauri::command]
pub fn set_window_fullscreen(
    window: tauri::WebviewWindow,
    fullscreen: bool,
) -> Result<(), MediaError> {
    #[cfg(mobile)]
    {
        let _ = (window, fullscreen);
        Err(MediaError::new(
            RefusalKind::Unsupported,
            "Use the mobile player's fullscreen control.",
        ))
    }
    #[cfg(desktop)]
    window.set_fullscreen(fullscreen).map_err(|_| {
        MediaError::new(
            RefusalKind::Tool,
            "Could not change the window fullscreen state.",
        )
    })
}

/// What this platform is, for the UI to branch on.
///
/// Returned from Rust rather than read in JavaScript from
/// `navigator.userAgent`, because the user agent in a WebView is a string a
/// platform lies about and the compile-time `cfg!` is not. The
/// `@luma/platform` adapter has the same information; this command exists so the
/// two can be checked against each other rather than assumed to agree.
#[tauri::command]
pub fn platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        family: std::env::consts::FAMILY,
    }
}

/// The compiled-in platform, as `std::env::consts` reports it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    /// `linux`, `macos`, `windows`, …
    pub os: &'static str,
    /// `x86_64`, `aarch64`, …
    pub arch: &'static str,
    /// `unix` or `windows`.
    pub family: &'static str,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The guard is what makes these commands safe, so the property worth
    /// asserting is that a URL which is not `http`/`https` never reaches the
    /// opener — asserted against the shared guard, which is the thing both the
    /// desktop command and the web adapter call.
    #[test]
    fn a_non_web_url_is_refused_before_reaching_the_opener() {
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>",
            "vbscript:msgbox",
            "ms-msdt:/id",
            "smb://host/share",
            "not a url at all",
            "",
        ] {
            assert!(
                assert_openable_external(url).is_err(),
                "{url:?} must not reach the operating system"
            );
        }
    }

    #[test]
    fn a_web_url_is_allowed() {
        assert!(assert_openable_external("https://example.com/docs").is_ok());
        assert!(assert_openable_external("http://localhost:5173").is_ok());
    }

    /// A relative path is not something that can be revealed, and neither is a
    /// path that climbs out of wherever it started.
    #[test]
    fn a_non_absolute_or_climbing_path_is_refused() {
        for path in [
            "relative/file.mkv",
            "../escape.mkv",
            "file:///etc/passwd",
            "",
        ] {
            assert!(
                assert_revealable_path(path).is_err(),
                "{path:?} must not be revealed"
            );
        }
    }

    #[test]
    fn an_absolute_path_is_allowed_through_the_lexical_check() {
        assert!(assert_revealable_path("/media/Videos/movie.mkv").is_ok());
    }

    /// The compiled-in platform is the one the binary was built for. Asserted
    /// rather than assumed because the value is returned to the UI and a UI that
    /// branched on a wrong answer would hide the wrong controls.
    #[test]
    fn the_reported_platform_matches_the_build() {
        let info = platform_info();
        assert_eq!(info.os, std::env::consts::OS);
        assert!(!info.os.is_empty());
        assert!(!info.arch.is_empty());
        assert!(matches!(info.family, "unix" | "windows"));
    }
}
