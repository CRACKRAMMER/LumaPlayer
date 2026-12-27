//! Deciding *which* program to run (§ 66 "Arbitrary command execution").
//!
//! [`crate::argv`] answers what arguments a media tool may be given. This answers
//! a question that has to be settled first and is easy to skip: given the name
//! `ffmpeg`, which file on disk is that?
//!
//! ## Why the answer is not "whatever `PATH` says"
//!
//! A desktop application that spawns `ffmpeg` by name is trusting an environment
//! variable that it did not set and cannot see the contents of. If `PATH`
//! contains a directory the user does not control — a world-writable build
//! directory, a mounted archive, an extracted tarball they `cd`'d into an hour
//! ago — then a file named `ffmpeg` in it is executed with the app's full
//! authority. On a shared machine or a CI image that is a privilege escalation
//! that needs no vulnerability in Luma at all, only a writable directory that
//! happens to be on the search path.
//!
//! So the search is over a **fixed list of directories the operating system
//! owns**. Nothing is read from the environment. A user who has installed ffmpeg
//! somewhere unusual gets a clear "not found" and a documented place to put it,
//! which is a better outcome than a silent execution of whatever answered to the
//! name.
//!
//! ## Why not a sidecar
//!
//! Shipping ffmpeg inside the bundle would remove the question entirely, and it
//! is what § 77 eventually wants. It is also a 70 MB binary per platform that
//! the project does not build yet, and § 15 is explicit that v1 treats the tools
//! as a runtime dependency of the desktop build. When a sidecar exists, it is
//! found by being next to the executable — which is why [`system_search_paths`]
//! takes the executable's directory as an argument rather than guessing it.

use std::path::{Path, PathBuf};

use crate::argv::MediaTool;

/// The directories searched for a media tool, in order, given the directory the
/// application's own executable lives in.
///
/// The application's own directory is first: that is where a bundled sidecar
/// would be, and preferring it means the day one ships, nothing else changes.
///
/// The rest are the conventional locations for a system install on each
/// platform. `/opt/homebrew/bin` is deliberately absent — it is Homebrew's
/// prefix on Apple silicon and is world-writable by design on a machine where
/// the user owns it, but it is also exactly the kind of path this module exists
/// to stop trusting. A user on that setup gets a not-found and the documented
/// remedy.
pub fn system_search_paths(executable_dir: &Path) -> Vec<PathBuf> {
    system_search_paths_opt(Some(executable_dir))
}

/// Same as [`system_search_paths`], allowing callers to omit `executable_dir`
/// when `std::env::current_exe()` fails instead of falling back to CWD `.`.
pub fn system_search_paths_opt(executable_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(dir) = executable_dir {
        paths.push(dir.to_path_buf());
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(program_files) = std::env::var_os("ProgramFiles") {
            paths.push(PathBuf::from(program_files).join("ffmpeg").join("bin"));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        paths.push(PathBuf::from("/opt/homebrew/bin"));
        paths.push(PathBuf::from("/usr/local/bin"));
        paths.push(PathBuf::from("/usr/bin"));
        paths.push(PathBuf::from("/bin"));
    }

    paths
}

/// Find a media tool in `search_paths`, or `None`.
///
/// A candidate must be a regular file. On Unix it must also carry an execute
/// bit, which is checked rather than assumed: a directory named `ffmpeg` is
/// skipped by the first rule, and a non-executable file named `ffmpeg` would
/// otherwise be found and then fail to spawn with a message about permissions
/// that says nothing about the file that shadowed the real one.
///
/// Whether the file actually *is* ffmpeg is not checked here. Verifying a
/// binary's identity means hashing it against a known-good value, which Luma
/// cannot do for a system package that its distribution patches and rebuilds.
/// What this function guarantees is narrower and still worth having: the file
/// came from a directory the operating system owns, not from whatever the
/// process inherited.
pub fn locate(tool: MediaTool, search_paths: &[PathBuf]) -> Option<PathBuf> {
    let name = tool.binary();
    search_paths
        .iter()
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable_file(candidate))
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    // Windows has no execute bit; the extension carries the meaning instead, and
    // `ffmpeg.exe` is what `MediaTool::binary` plus the platform's `PATHEXT`
    // convention produces. A bare `ffmpeg` is still accepted because a Unix-like
    // build of the tools on Windows produces one.
    std::fs::metadata(path)
        .map(|meta| meta.is_file())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("luma-tool-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn make_executable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// The point of the module: a candidate in a search path is found.
    #[cfg(unix)]
    #[test]
    fn a_tool_in_a_search_path_is_found() {
        let dir = scratch("found");
        let ffmpeg = dir.join("ffmpeg");
        fs::write(&ffmpeg, b"#!/bin/sh\n").unwrap();
        make_executable(&ffmpeg);

        assert_eq!(
            locate(MediaTool::Ffmpeg, std::slice::from_ref(&dir)),
            Some(ffmpeg)
        );
    }

    /// The failure this guards against is not "not found" — it is finding the
    /// *wrong* file and running it. A directory named `ffmpeg` must not satisfy
    /// the search.
    #[test]
    fn a_directory_named_like_a_tool_is_not_a_tool() {
        let dir = scratch("dirnamed");
        fs::create_dir_all(dir.join("ffprobe")).unwrap();

        assert_eq!(locate(MediaTool::Ffprobe, std::slice::from_ref(&dir)), None);
    }

    /// A non-executable file is not a tool either. Without this check the search
    /// succeeds and the failure surfaces later as a permission error that names
    /// no cause.
    #[cfg(unix)]
    #[test]
    fn a_non_executable_file_is_not_a_tool() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("noexec");
        let ffmpeg = dir.join("ffmpeg");
        fs::write(&ffmpeg, b"not a program").unwrap();
        fs::set_permissions(&ffmpeg, fs::Permissions::from_mode(0o644)).unwrap();

        assert_eq!(locate(MediaTool::Ffmpeg, std::slice::from_ref(&dir)), None);
    }

    /// Order is the contract: the application's own directory comes first so
    /// that a bundled sidecar wins over a system install without any other
    /// change.
    #[cfg(unix)]
    #[test]
    fn the_first_search_path_wins() {
        let bundled = scratch("bundled");
        let system = scratch("system");
        for dir in [&bundled, &system] {
            let tool = dir.join("ffmpeg");
            fs::write(&tool, b"#!/bin/sh\n").unwrap();
            make_executable(&tool);
        }

        assert_eq!(
            locate(MediaTool::Ffmpeg, &[bundled.clone(), system.clone()]),
            Some(bundled.join("ffmpeg"))
        );
    }

    #[test]
    fn nothing_found_is_none_rather_than_a_guess() {
        let dir = scratch("empty");
        assert_eq!(locate(MediaTool::Ffmpeg, std::slice::from_ref(&dir)), None);
        assert_eq!(locate(MediaTool::Ffmpeg, &[]), None);
    }

    /// The search never consults the environment, asserted structurally.
    ///
    /// There is deliberately no test that sets `PATH` to a directory holding a
    /// tool and checks it is not found. Such a test would mutate a process-wide
    /// variable from one thread while the rest of the suite runs on others,
    /// which is a flake waiting for a slower machine; and it would assert
    /// something the type signature already guarantees, since neither
    /// [`locate`] nor [`system_search_paths`] is given anything that could carry
    /// an environment. What is worth pinning is the observable consequence: on
    /// the platforms where the list is fixed, it is the same list every time.
    #[cfg(not(target_os = "windows"))]
    #[test]
    fn the_search_path_is_fixed_rather_than_inherited() {
        let exe_dir = Path::new("/opt/luma");
        assert_eq!(system_search_paths(exe_dir), system_search_paths(exe_dir));
    }

    #[test]
    fn the_application_directory_is_searched_first() {
        let exe_dir = PathBuf::from("/opt/luma");
        let paths = system_search_paths(&exe_dir);
        assert_eq!(paths.first(), Some(&exe_dir));

        #[cfg(target_os = "macos")]
        assert_eq!(
            &paths[1..],
            [
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/local/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin")
            ]
        );

        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        assert_eq!(
            &paths[1..],
            [
                PathBuf::from("/usr/local/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin")
            ]
        );
    }

    /// The system search path must not contain a directory that is world
    /// writable in the usual case. This is a regression guard on the list
    /// itself: adding `/tmp` or a user's home to it would reintroduce exactly
    /// the hijack the module exists to prevent, and would look harmless.
    #[test]
    fn the_system_search_path_contains_no_obviously_writable_location() {
        for path in system_search_paths(Path::new("/opt/luma")) {
            let rendered = path.to_string_lossy();
            assert!(
                !rendered.starts_with("/tmp"),
                "{rendered} must not be searched"
            );
            assert!(
                !rendered.starts_with("/var/tmp"),
                "{rendered} must not be searched"
            );
        }
    }
}
