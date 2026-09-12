//! What a refused or failed operation returns to the webview (§ 66).
//!
//! ## Why the kind is an enum and not a message
//!
//! The TypeScript side has to *branch* on this. A `SecurityRefusal` means the
//! request was dangerous and the UI should say so; an `Unsupported` means the
//! feature does not exist here and the button should not have been offered; a
//! `Timeout` is worth retrying and a `Traversal` never is (§ 54 — a permanent
//! error must not be retried). Making the caller match on a string to tell those
//! apart is how a retry loop ends up hammering a refusal.
//!
//! ## Why `subject` is redacted and not the path
//!
//! § 53 forbids a job-failure diagnostic carrying a user's path, and § 88 forbids
//! a local media path reaching anything outside the app. An error message is the
//! one thing here that reliably *does* leave — into a log, a toast, a bug report.
//! So the field holds a pseudonym ([`crate::redact::redact_path`]) and the type
//! is named for what it contains rather than for what it replaced, because a
//! field called `path` would be filled with a real one within a release.

use serde::Serialize;

/// Why an operation was refused or failed.
///
/// Ordered roughly by "how much the caller should care": the first five are the
/// app's own rules refusing input, the last four are the world failing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RefusalKind {
    /// The path is outside what the user granted this session access to.
    Scope,
    /// A path left its root, or was not a single component.
    Traversal,
    /// A URL scheme Luma will not act on.
    Scheme,
    /// Input was not shaped like the thing it claimed to be.
    Malformed,
    /// Input was larger than the limit for its kind.
    Oversize,
    /// No such feature on this platform, or in this build.
    Unsupported,
    /// The tool ran and failed: a non-zero exit, an unreadable file.
    Tool,
    /// The operation exceeded its budget and was killed.
    Timeout,
    /// The caller cancelled it.
    Cancelled,
}

impl RefusalKind {
    /// Whether trying the identical call again could plausibly succeed.
    ///
    /// The whole point of naming the kinds. § 54 is explicit that a permanent
    /// error must not be retried, and the permanent ones are precisely the ones
    /// where the input was the problem — retrying `Traversal` with the same
    /// argument is asking a question that already has an answer.
    pub fn is_retryable(self) -> bool {
        matches!(self, Self::Tool | Self::Timeout)
    }
}

/// An error crossing the IPC boundary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaError {
    /// What went wrong, as something the caller branches on.
    pub kind: RefusalKind,
    /// Safe to show a user: describes the rule, never the value that broke it.
    pub message: String,
    /// The offending input, already replaced by a pseudonym. Never a real path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
}

impl MediaError {
    /// A refusal with no subject. The message must describe the rule, not the
    /// value that broke it — [`MediaError::with_subject`] is where the value goes.
    pub fn new(kind: RefusalKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            subject: None,
        }
    }

    /// Attach an input that has *already* been redacted.
    ///
    /// Not named `with_path`, and it does not take a path, because the obvious
    /// call site (`err.with_path(&input)`) is the one that leaks.
    pub fn with_subject(mut self, redacted: impl Into<String>) -> Self {
        self.subject = Some(redacted.into());
        self
    }
}

impl std::fmt::Display for MediaError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.subject {
            Some(subject) => write!(f, "{} ({subject})", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for MediaError {}

#[cfg(test)]
mod tests {
    use super::*;

    /// The retryability split is the reason the kind exists, so it is pinned
    /// rather than left to whoever edits the enum next.
    #[test]
    fn the_apps_own_refusals_are_never_retryable() {
        for kind in [
            RefusalKind::Scope,
            RefusalKind::Traversal,
            RefusalKind::Scheme,
            RefusalKind::Malformed,
            RefusalKind::Oversize,
            RefusalKind::Unsupported,
        ] {
            assert!(!kind.is_retryable(), "{kind:?} must not be retried (§ 54)");
        }
    }

    #[test]
    fn a_failed_tool_and_a_timeout_are_retryable() {
        assert!(RefusalKind::Tool.is_retryable());
        assert!(RefusalKind::Timeout.is_retryable());
    }

    /// The serialised shape is a contract with `@luma/platform`; `SecurityRefusal`
    /// spells its kinds kebab-case, and a mismatch would silently fail to match
    /// on the TypeScript side rather than erroring.
    #[test]
    fn kinds_serialise_kebab_case() {
        let json = serde_json::to_string(&RefusalKind::Traversal).unwrap();
        assert_eq!(json, "\"traversal\"");
    }

    #[test]
    fn a_subject_survives_serialisation_and_is_omitted_when_absent() {
        let bare = serde_json::to_value(MediaError::new(RefusalKind::Scheme, "nope")).unwrap();
        assert!(
            bare.get("subject").is_none(),
            "an absent subject must not serialise as null"
        );

        let tagged = serde_json::to_value(
            MediaError::new(RefusalKind::Malformed, "nope").with_subject("media#deadbeef.mkv"),
        )
        .unwrap();
        assert_eq!(tagged["subject"], "media#deadbeef.mkv");
        assert_eq!(tagged["kind"], "malformed");
    }
}
