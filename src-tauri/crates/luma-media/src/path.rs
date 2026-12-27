//! Path guards (§ 66 "Path traversal", "File URL exposure").
//!
//! ## Two rules, for two different threats
//!
//! **Shaped like a path** ([`assert_revealable_path`]) — the string is about to
//! be handed to the operating system, which will happily open anything. A
//! `revealInFolder` that accepts a URL is "reveal in folder" turned into "open
//! an attacker's page", so only absolute, scheme-less paths pass.
//!
//! **Inside what was granted** ([`assert_within_root`]) — the string is about to
//! be opened by *this* process, which can read anything the user can. Shape is
//! not enough here: `/home/ana/.ssh/id_rsa` is perfectly well shaped. This is
//! where the desktop boundary is genuinely different from the web one, and the
//! difference is worth stating plainly.
//!
//! ## What the web layer can and cannot check
//!
//! `@luma/platform`'s `security/paths.ts` is **lexical only** — it refuses a
//! segment containing a separator or `..` and never resolves a link, because
//! `library-core`'s identity is lexical and a platform layer that canonicalised
//! would produce identities the library disagrees with. That trade-off is
//! correct *there*.
//!
//! It is not sufficient here. A lexical check cannot see that
//! `/home/ana/Videos/link.mkv` is a symlink to `/etc/shadow`, and on the desktop
//! that file gets opened by a process with the user's full authority. So this
//! module does what the TypeScript one deliberately does not: it canonicalises.
//! The asymmetry is the point — the layer that opens the file resolves the link,
//! and the layer that computes identity does not.

use std::path::{Component, Path, PathBuf};

use crate::error::{MediaError, RefusalKind};
use crate::redact::redact_path;

/// Characters that end a path component wherever the filesystem is.
fn is_separator(c: char) -> bool {
    c == '/' || c == '\\'
}

/// Whether a string is a single path component.
///
/// `.` and `..` are refused as well as separators: they are the traversal, not
/// an accident. So is a leading or trailing space, which the Windows API strips
/// and therefore turns `"a.mkv "` into a *different* file than the one named.
pub fn is_single_path_segment(segment: &str) -> bool {
    if segment.is_empty() || segment == "." || segment == ".." {
        return false;
    }
    if segment.contains(is_separator) {
        return false;
    }
    if segment.contains('\0') {
        return false;
    }
    if segment.trim() != segment {
        return false;
    }
    true
}

/// Join a location under a root, refusing anything that is not a component.
///
/// The root is not re-validated: it came from a picker and was canonicalised
/// when the folder was added. The segments did not — they arrive one directory
/// entry at a time — so they are the ones checked.
pub fn join_library_location(root: &str, segments: &[&str]) -> Result<String, MediaError> {
    let trimmed_root = root.trim_end_matches(is_separator);
    if trimmed_root.is_empty() {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "A library location was joined onto an empty root.",
        ));
    }

    let mut location = trimmed_root.to_string();
    for segment in segments {
        if !is_single_path_segment(segment) {
            return Err(MediaError::new(
                RefusalKind::Traversal,
                "A directory entry reported a name that is not a single path component, so the \
                 walk was stopped.",
            )
            .with_subject(redact_path(segment)));
        }
        location.push('/');
        location.push_str(segment);
    }
    Ok(location)
}

/// Whether a location is an absolute filesystem path.
///
/// Scheme-less and rooted: `/x`, `//server/share/x` (a UNC path) or `C:\x`. A
/// `file:` URL is *not* one — callers holding one run it through media-core's
/// `canonicalFilePath` first, which already handles the `file:///C:/x` and
/// `file://server/share/x` spellings.
pub fn is_absolute_filesystem_path(location: &str) -> bool {
    if location.chars().any(char::is_control) {
        return false;
    }
    let value = location.trim();
    if value.is_empty() || crate::url::scheme_of(value).is_some() {
        return false;
    }
    if value.starts_with('/') {
        return true;
    }
    // Windows UNC paths begin with `\\`; a single leading `\` is drive-relative.
    if value.starts_with("\\\\") {
        return true;
    }
    let bytes: Vec<char> = value.chars().take(3).collect();
    bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == ':' && is_separator(bytes[2])
}

/// Validate a path that is about to be handed to the operating system.
///
/// A web pseudo-root (`fsa:/Videos`) is refused along with URLs, and that
/// matters more than it looks: it is a stable key that *resembles* a path, and a
/// desktop build handed one would be asked to reveal a directory that does not
/// exist.
pub fn assert_revealable_path(location: &str) -> Result<&str, MediaError> {
    if location.chars().any(char::is_control) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "The path contains control characters.",
        )
        .with_subject(redact_path(location)));
    }
    let value = location.trim();
    if value.is_empty() {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "There is no path to reveal.",
        ));
    }
    if crate::url::scheme_of(value).is_some() {
        return Err(MediaError::new(
            RefusalKind::Scheme,
            "Only a local path can be revealed in the file manager; a URL or a browser handle \
             cannot.",
        )
        .with_subject(redact_path(value)));
    }
    if !is_absolute_filesystem_path(value) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "Only an absolute path can be revealed in the file manager.",
        )
        .with_subject(redact_path(value)));
    }
    if value.split(['/', '\\']).any(|segment| segment == "..") {
        return Err(MediaError::new(
            RefusalKind::Traversal,
            "A path with parent-directory components cannot be revealed.",
        )
        .with_subject(redact_path(value)));
    }
    Ok(value)
}

/// Resolve `candidate` and prove it lies inside `root`.
///
/// Both sides are canonicalised — symlinks followed, `..` collapsed — before the
/// comparison, because the comparison is worthless otherwise. `Path::starts_with`
/// then matches on whole components, so `/a/bc` is correctly not inside `/a/b`.
///
/// Returns the canonical path, which is what the caller should open. Opening the
/// original string and validating the canonical one is the classic time-of-check
/// / time-of-use gap: the link can be swapped between the two calls.
pub fn assert_within_root(root: &Path, candidate: &Path) -> Result<PathBuf, MediaError> {
    let canonical_root = std::fs::canonicalize(root).map_err(|_| {
        MediaError::new(
            RefusalKind::Scope,
            "The granted root is no longer readable, so nothing under it can be opened.",
        )
        .with_subject(redact_path(&root.to_string_lossy()))
    })?;

    let canonical_candidate = std::fs::canonicalize(candidate).map_err(|_| {
        MediaError::new(RefusalKind::Malformed, "The file could not be found.")
            .with_subject(redact_path(&candidate.to_string_lossy()))
    })?;

    if !canonical_candidate.starts_with(&canonical_root) {
        return Err(MediaError::new(
            RefusalKind::Scope,
            "The file is outside the folders this session was granted access to.",
        )
        .with_subject(redact_path(&canonical_candidate.to_string_lossy())));
    }
    Ok(canonical_candidate)
}

/// Whether a path contains a parent-directory component.
///
/// Used on the output side, where the file does not exist yet so `canonicalize`
/// cannot run. Weaker than [`assert_within_root`] by necessity, and honest about
/// it: it catches the lexical traversal and cannot catch a symlinked directory.
/// Callers pair it with a root the user chose and the app created, which is the
/// case where the residual risk is acceptable.
///
/// ## What it does not catch, and why that is fine
///
/// `Path::components` **normalises away** interior `.` components: `a/./b`
/// yields `[Normal("a"), Normal("b")]` and never a `CurDir`. A leading `.` does
/// survive, so `./b` is caught. The gap is harmless rather than overlooked — `.`
/// cannot escape anything, which is the only thing this function is for — but it
/// is the kind of gap that gets misread as a bug by whoever tests it with
/// `a/./b`, so it is written down.
pub fn has_no_relative_components(path: &Path) -> bool {
    !path
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_single_component_is_a_single_component() {
        for ok in ["movie.mkv", "a b.mkv", "视频.mkv", ".hidden", "..hidden"] {
            assert!(
                is_single_path_segment(ok),
                "{ok:?} should be a single segment"
            );
        }
        // `-` is absent on purpose: a leading dash is a perfectly valid
        // *filename* and an invalid *argument*, and that distinction belongs to
        // `argv`, not to a rule about what may sit inside a directory.
        for bad in ["", ".", "..", "a/b", "a\\b", "a\0b", " a", "a ", "/abs"] {
            assert!(!is_single_path_segment(bad), "{bad:?} should be refused");
        }
    }

    #[test]
    fn joining_refuses_traversal_and_names_the_offender() {
        let err = join_library_location("/media/Videos", &["Season 1", "..", "etc"]).unwrap_err();
        assert_eq!(err.kind, RefusalKind::Traversal);
        // The message must not contain the segment; the subject is a pseudonym.
        assert!(!err.message.contains("etc"), "{}", err.message);
        assert!(err.subject.as_deref().unwrap().starts_with("media#"));
    }

    #[test]
    fn joining_happy_paths_still_works() {
        assert_eq!(
            join_library_location("/media/Videos", &["Season 1", "ep1.mkv"]).unwrap(),
            "/media/Videos/Season 1/ep1.mkv"
        );
        assert_eq!(
            join_library_location("/media/Videos/", &["a"]).unwrap(),
            "/media/Videos/a"
        );
    }

    #[test]
    fn absolute_paths_are_recognised() {
        for ok in ["/x/y.mkv", "//server/share/x", "C:\\x", "D:/x"] {
            assert!(is_absolute_filesystem_path(ok), "{ok:?}");
        }
        for bad in ["x/y", "", "file:///x", "fsa:/Videos", "http://x/y"] {
            assert!(!is_absolute_filesystem_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn reveal_refuses_a_url_and_a_pseudo_root() {
        assert_eq!(
            assert_revealable_path("https://example.com")
                .unwrap_err()
                .kind,
            RefusalKind::Scheme
        );
        assert_eq!(
            assert_revealable_path("fsa:/Videos").unwrap_err().kind,
            RefusalKind::Scheme
        );
        assert_eq!(
            assert_revealable_path("relative/x.mkv").unwrap_err().kind,
            RefusalKind::Malformed
        );
        assert_eq!(
            assert_revealable_path("").unwrap_err().kind,
            RefusalKind::Malformed
        );
        assert_eq!(
            assert_revealable_path("/home/ana/x.mkv").unwrap(),
            "/home/ana/x.mkv"
        );
    }

    // --- the canonicalising guard, which needs a real filesystem ---

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("luma-path-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_file_inside_the_root_is_returned_canonicalised() {
        let root = scratch("inside");
        let file = root.join("movie.mkv");
        std::fs::write(&file, b"x").unwrap();

        let resolved = assert_within_root(&root, &file).unwrap();
        assert_eq!(resolved, std::fs::canonicalize(&file).unwrap());
    }

    /// The traversal that a lexical check cannot see, and the reason this
    /// function exists at all.
    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_root_is_refused() {
        let root = scratch("symlink");
        let outside = scratch("symlink-outside");
        let target = outside.join("secret.mkv");
        std::fs::write(&target, b"x").unwrap();

        let link = root.join("innocent.mkv");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let err = assert_within_root(&root, &link).unwrap_err();
        assert_eq!(
            err.kind,
            RefusalKind::Scope,
            "a symlink out of the root must be refused"
        );
    }

    #[test]
    fn a_missing_file_is_malformed_rather_than_out_of_scope() {
        let root = scratch("missing");
        let err = assert_within_root(&root, &root.join("nope.mkv")).unwrap_err();
        assert_eq!(err.kind, RefusalKind::Malformed);
        assert!(!err.kind.is_retryable());
    }

    #[test]
    fn parent_components_are_spotted() {
        assert!(has_no_relative_components(Path::new("/a/b/c.mkv")));
        assert!(!has_no_relative_components(Path::new("/a/../b/c.mkv")));
        assert!(!has_no_relative_components(Path::new("./b")));
    }

    /// Pins the normalisation documented on the function, so the note stays
    /// true rather than becoming folklore. If a future Rust stopped stripping
    /// interior `.`, this fails and the doc gets corrected with it.
    #[test]
    fn an_interior_dot_is_normalised_away_by_the_standard_library() {
        assert!(has_no_relative_components(Path::new("a/./b")));
        assert_eq!(
            Path::new("a/./b").components().count(),
            Path::new("a/b").components().count()
        );
    }
}
