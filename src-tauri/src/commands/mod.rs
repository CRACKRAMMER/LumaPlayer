//! The IPC boundary: the complete list of things the renderer can ask for.
//!
//! Every command in the three modules below is one line in the
//! `invoke_handler` list in `lib.rs`, and that list is the whole surface. There
//! is no command that takes a command line and no command that takes a program
//! name, which is what § 66 asks for: the set of programs Luma can execute is
//! fixed at build time, and a request cannot add to it.
//!
//! ## The rule for paths, stated accurately
//!
//! This header used to claim that no command takes a filesystem path. That was
//! never true — [`library::register_media`], [`library::list_media_files`] and
//! [`system::reveal_in_file_manager`] each take one — and a doc comment that
//! describes an intention rather than the code is worse than no comment,
//! because the next person reads it and stops checking.
//!
//! The invariant that *is* true, and is enforced on every path-taking command:
//!
//! > **A path is only ever acted on if it is inside a directory the user
//! > selected in a native dialog.**
//!
//! There is no way to widen that set from the renderer. Roots are granted by
//! [`library::pick_and_grant_folder`], whose picker runs in Rust, so the path it
//! receives is one the user chose with their own hands rather than one a
//! compromised WebView sent. [`crate::state::AppState::is_within_granted_root`]
//! canonicalises — so a symlink out of the tree fails the check, not just a
//! `..` — and every walk, probe and reveal runs it.
//!
//! ## Why playback still goes through an id
//!
//! [`MediaSource::Local`] exists alongside [`MediaSource::Path`] because the two
//! callers are different. Playback names a file by the opaque id the registry
//! minted, so the URL the renderer hands the media element carries no path at
//! all (see [`crate::protocol`]) — which is what keeps a local path out of the
//! WebView's DOM, its error messages and its `Referer` headers. A *scan* has no
//! id to work with: it has the locations the walk just produced, so it uses
//! [`MediaSource::Path`] and pays for it with the containment check above.

pub mod documents;
pub mod library;
pub mod media;
pub mod system;

use std::path::PathBuf;

use serde::Deserialize;

use luma_media::argv::{NetworkAccess, ProbeInput};
use luma_media::error::{MediaError, RefusalKind};
use luma_media::redact::{redact_path, redact_url};

use crate::state::AppState;

/// The thing a command should work on, as the renderer names it.
///
/// Untagged, so the TypeScript side sends `{ id }`, `{ url }` or `{ path }`
/// rather than a discriminated envelope. Each is validated by a different rule —
/// a path by the registry, a URL by [`luma_media::url::assert_fetchable_source`],
/// a plain path by the granted-root check — and having them be one type here is
/// what makes the *choice* of rule explicit at the point where they diverge,
/// which is [`MediaSource::resolve`].
///
/// A payload carrying more than one is resolved by declaration order: a renderer
/// that sends `{ id, url }` has a bug, and the narrower reading (the id) is the
/// one that cannot be widened by adding a field.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum MediaSource {
    /// A file the user opened, named by the id the registry gave it.
    Local {
        /// The opaque id from [`library::register_media`].
        id: String,
    },
    /// A URL the user opened or pasted.
    Remote {
        /// An `http` or `https` URL.
        url: String,
    },
    /// A location a directory walk produced.
    ///
    /// The only variant a renderer can use to name a path, and it is not a way
    /// around [`MediaSource::Local`]: the path must already be inside a granted
    /// root, which makes it a location the user's own folder choice put there
    /// rather than one the renderer chose. A scan is the caller — see the module
    /// header for why it cannot use ids.
    Path {
        /// An absolute path inside a folder the user granted.
        path: String,
    },
}

/// A source resolved to something a media tool can be given.
pub struct ResolvedSource {
    /// What ffprobe or ffmpeg will be pointed at.
    pub input: ProbeInput,
    /// Which protocols the run may use. Never caller-chosen for a URL.
    pub network: NetworkAccess,
    /// `(real, pseudonym)` pairs to strip from anything the tool printed.
    pub replacements: Vec<(String, String)>,
    /// The redacted name to attach to a failure.
    pub subject: String,
}

impl MediaSource {
    /// Resolve to a path or a validated URL, with its pseudonym.
    ///
    /// The pseudonym is built here, once, rather than at each place an error is
    /// raised. A failure that reported the real path would be a leak with a
    /// perfectly reasonable-looking call site, and there are five commands below
    /// that can each fail in four ways.
    pub fn resolve(self, state: &AppState) -> Result<ResolvedSource, MediaError> {
        match self {
            Self::Local { id } => {
                // `resolve_existing_media` and not `resolve_media`: a file the
                // user deleted between opening and playing should say so, rather
                // than produce an ffmpeg error naming a file that is not there.
                let path = state.resolve_existing_media(&id)?;
                let real = path.to_string_lossy().into_owned();
                let subject = redact_path(&real);
                Ok(ResolvedSource {
                    input: ProbeInput::File(path),
                    // A file the user opened gets the filesystem and nothing
                    // else. A playlist *inside* it may still reference a URL, so
                    // the caller that knows it is a playlist asks for `Remote`
                    // through `probe_media`'s sibling commands rather than
                    // through a wider default here.
                    network: NetworkAccess::LocalOnly,
                    replacements: vec![(real, subject.clone())],
                    subject,
                })
            }
            Self::Remote { url } => {
                // Validated before it is stored, so nothing downstream has to
                // remember to. `javascript:`, `file:` and `data:` are refused
                // here, which is the only place in Luma a URL from outside
                // enters (§ 67).
                luma_media::url::assert_fetchable_source(&url)?;
                let subject = redact_url(&url);
                Ok(ResolvedSource {
                    input: ProbeInput::Url(url.clone()),
                    network: NetworkAccess::Remote,
                    replacements: vec![(url, subject.clone())],
                    subject,
                })
            }
            Self::Path { path } => {
                let named = PathBuf::from(&path);

                // The check is against the *user*-granted roots, not every root
                // the registry knows: Luma's own session directory is a root so
                // that a finished transcode can be played back, and a scan has
                // no business probing it.
                if !state.is_within_granted_root(&named) {
                    return Err(MediaError::new(
                        RefusalKind::Scope,
                        "That file is not inside a folder this session has open.",
                    )
                    .with_subject(redact_path(&path)));
                }

                // Canonicalised here rather than only inside the check, because
                // this is the string handed to ffprobe: probing
                // `/media/../../etc/x` would be probing a path nobody agreed to.
                let canonical = std::fs::canonicalize(&named).map_err(|_| {
                    MediaError::new(
                        RefusalKind::Malformed,
                        "That file could not be read. It may have been moved or deleted since the folder was scanned.",
                    )
                    .with_subject(redact_path(&path))
                })?;

                let real = canonical.to_string_lossy().into_owned();
                let subject = redact_path(&real);
                Ok(ResolvedSource {
                    input: ProbeInput::File(canonical),
                    network: NetworkAccess::LocalOnly,
                    replacements: vec![(real, subject.clone())],
                    subject,
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A state whose only root is Luma's own session directory.
    ///
    /// `AppState::new` grants the cache directory on purpose (a finished
    /// transcode has to be playable), which is exactly what these tests need to
    /// *not* be reachable by a `Path` request — the assertion is that the
    /// check is against the user's roots and not every root.
    fn state_with_session_dir(name: &str) -> (AppState, PathBuf) {
        let cache = std::env::temp_dir().join(format!("luma-commands-test-{name}"));
        let _ = std::fs::remove_dir_all(&cache);
        let state = AppState::new(cache.clone());
        (state, cache)
    }

    #[test]
    fn a_source_is_chosen_by_which_field_it_carries() {
        let local: MediaSource = serde_json::from_str(r#"{"id":"m1"}"#).unwrap();
        let remote: MediaSource = serde_json::from_str(r#"{"url":"https://x/y.m3u8"}"#).unwrap();
        let path: MediaSource = serde_json::from_str(r#"{"path":"/media/a.mkv"}"#).unwrap();

        assert!(matches!(local, MediaSource::Local { id } if id == "m1"));
        assert!(matches!(remote, MediaSource::Remote { url } if url == "https://x/y.m3u8"));
        assert!(matches!(path, MediaSource::Path { path } if path == "/media/a.mkv"));
    }

    /// A payload carrying an id and a URL is read as the id. The narrower
    /// reading wins, so adding a field to a request cannot widen what it reaches.
    #[test]
    fn an_ambiguous_payload_resolves_to_the_narrower_variant() {
        let source: MediaSource =
            serde_json::from_str(r#"{"id":"m1","url":"https://x/y.m3u8"}"#).unwrap();
        assert!(matches!(source, MediaSource::Local { .. }));
    }

    /// The property that makes [`MediaSource::Path`] safe to expose at all.
    #[test]
    fn a_path_outside_every_granted_root_is_refused() {
        let (state, cache) = state_with_session_dir("refused");
        // A real file, outside anything the user chose.
        let outside = cache.join("not-granted.mkv");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::write(&outside, b"x").unwrap();

        let source = MediaSource::Path {
            path: outside.to_string_lossy().into_owned(),
        };
        let error = refusal_of(source.resolve(&state));
        assert_eq!(error.kind, RefusalKind::Scope);
        // The refusal names a pseudonym, never the path.
        assert!(
            !error
                .subject
                .as_deref()
                .unwrap_or_default()
                .contains("not-granted"),
            "{:?}",
            error.subject
        );

        let _ = std::fs::remove_dir_all(&cache);
    }

    /// And the positive half: a file under a root the user granted resolves to
    /// the *canonical* path, which is the one handed to ffprobe.
    #[test]
    fn a_path_inside_a_granted_root_resolves_to_its_canonical_form() {
        let (state, cache) = state_with_session_dir("granted");
        let library = cache.join("Videos");
        std::fs::create_dir_all(&library).unwrap();
        let file = library.join("movie.mkv");
        std::fs::write(&file, b"x").unwrap();

        state
            .registry
            .lock()
            .unwrap()
            .grant_root(&library)
            .expect("the folder exists");

        // Through a `..`, which canonicalisation has to resolve before the
        // string reaches a media tool.
        let indirect = library.join("..").join("Videos").join("movie.mkv");
        let source = MediaSource::Path {
            path: indirect.to_string_lossy().into_owned(),
        };
        let resolved = source.resolve(&state).expect("inside a granted root");

        let ProbeInput::File(input) = &resolved.input else {
            panic!("a local path must resolve to a file input");
        };
        assert!(input.is_absolute());
        assert!(!input.to_string_lossy().contains(".."));

        let _ = std::fs::remove_dir_all(&cache);
    }

    /// A URL is still validated before it is resolved, whichever variant it
    /// arrives in. § 67's rule does not have an exception for the desktop.
    #[test]
    fn a_dangerous_url_is_refused() {
        let (state, cache) = state_with_session_dir("url");
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,x",
        ] {
            let source = MediaSource::Remote {
                url: url.to_string(),
            };
            assert_eq!(
                refusal_of(source.resolve(&state)).kind,
                RefusalKind::Scheme,
                "{url} must not resolve"
            );
        }
        let _ = std::fs::remove_dir_all(&cache);
    }

    /// The refusal from a resolve that must not succeed.
    ///
    /// A helper because [`ResolvedSource`] deliberately has no `Debug`: it holds
    /// a real path in `input` and again in `replacements`, and a derived `Debug`
    /// would print both the moment a test panicked — putting a local path into
    /// exactly the artifact (§ 53, § 88) that
    /// [`ResolvedSource::replacements`] exists to keep it out of. The absence is
    /// the guard; this is how a test asserts around it.
    fn refusal_of(result: Result<ResolvedSource, MediaError>) -> MediaError {
        match result {
            Ok(_) => panic!("this source must not resolve"),
            Err(error) => error,
        }
    }
}
