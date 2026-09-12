//! The IPC boundary: the complete list of things the renderer can ask for.
//!
//! Every command in the three modules below is one line in the
//! `invoke_handler` list in `lib.rs`, and that list is the whole surface. There
//! is no command that takes a command line, no command that takes a program
//! name, and — after [`library::pick_and_grant_folder`] has run — no command
//! that takes a filesystem path. Media is named by the opaque id the registry
//! minted, and the path is resolved on this side.
//!
//! That is a stronger arrangement than validating the paths a renderer sends,
//! and it costs one indirection: the renderer holds ids, and everything it can
//! reach is something the user opened in a native dialog.

pub mod library;
pub mod media;
pub mod system;

use serde::Deserialize;

use luma_media::argv::{NetworkAccess, ProbeInput};
use luma_media::error::MediaError;
use luma_media::redact::{redact_path, redact_url};

use crate::state::AppState;

/// The thing a command should work on, as the renderer names it.
///
/// Untagged, so the TypeScript side sends `{ id }` or `{ url }` rather than a
/// discriminated envelope. The two are validated by different rules — a path by
/// the registry, a URL by [`luma_media::url::assert_fetchable_source`] — and
/// having them be one type here is what makes the *choice* of rule explicit at
/// the point where they diverge, which is [`MediaSource::resolve`].
///
/// A payload carrying both is a `Local`: a renderer that sends `{ id, url }` has
/// a bug, and resolving the id is the narrower reading.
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
        }
    }
}
