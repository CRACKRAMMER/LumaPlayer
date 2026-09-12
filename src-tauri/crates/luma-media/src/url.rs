//! URL scheme rules (§ 67 "URL 播放安全", § 66 "File URL exposure").
//!
//! ## Allowlist, not denylist
//!
//! § 67 says to restrict protocols to http and https and to never execute a
//! `javascript:` URL. The way to get that right is to never write down
//! `javascript:` at all: [`SAFE_SCHEMES`] names what is permitted, and
//! everything else — `data:`, `blob:`, `vbscript:`, `file:`, and every scheme
//! invented after this code was written — fails the same check by not being on
//! the list. A denylist is a list of the attacks someone thought of.
//!
//! ## Why `file:` is refused here even on the desktop
//!
//! On the desktop Luma *can* read any file the user can, so refusing `file:`
//! looks like an artificial restriction. It is not. A `file:///` URL placed in a
//! `<video src>` is handed to the WebView, which resolves it in its own security
//! context and, depending on the platform, can be talked into reading paths the
//! app never granted — and the app cannot see or bound what it read. Local media
//! therefore reaches the player through the loopback registry (see
//! `stream.rs`), which serves an opaque id and never a path. The WebView is
//! never given a filesystem URL, so there is nothing for one to be tricked into
//! resolving.

use crate::error::{MediaError, RefusalKind};
use crate::redact::redact_url;

/// Schemes Luma will open or fetch. Deliberately short.
pub const SAFE_SCHEMES: [&str; 2] = ["http", "https"];

/// Longest URL accepted.
///
/// Browsers and servers disagree about the limit; 8 KiB is past every real URL
/// and inside the smallest limit any of them enforce, so a URL longer than this
/// is one that will fail somewhere less legible.
pub const MAX_URL_CHARS: usize = 8 * 1024;

/// Extract a URL's scheme, mirroring `schemeOf` in `@luma/media-core`.
///
/// Follows RFC 3986: `ALPHA *( ALPHA / DIGIT / "+" / "-" / "." )`, terminated by
/// a colon. Returns the scheme as written, so callers compare case-insensitively.
///
/// The Windows case is why this is not a two-line split. `C:\Users\ana` contains
/// a colon after a single letter and satisfies the grammar exactly, so a naive
/// implementation reports the scheme `c` and a path becomes a URL — the precise
/// confusion that lets `assert_revealable_path` reject a real file or, worse,
/// lets a caller decide a path is safe to hand to a URL fetcher.
pub fn scheme_of(value: &str) -> Option<&str> {
    let colon = value.find(':')?;
    let scheme = &value[..colon];

    let mut chars = scheme.chars();
    if !chars.next()?.is_ascii_alphabetic() {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return None;
    }

    // A one-letter scheme followed by a separator is a drive letter, not a scheme.
    if scheme.len() == 1 {
        if let Some(next) = value[colon + 1..].chars().next() {
            if next == '/' || next == '\\' {
                return None;
            }
        }
    }

    Some(scheme)
}

/// Whether a scheme is one Luma will fetch or open. Case-insensitive.
pub fn is_safe_scheme(scheme: &str) -> bool {
    SAFE_SCHEMES
        .iter()
        .any(|safe| scheme.eq_ignore_ascii_case(safe))
}

/// Reasons a URL is not acceptable, as a single refusal.
fn refuse(reason: &str, subject: &str) -> MediaError {
    MediaError::new(RefusalKind::Scheme, reason).with_subject(redact_url(subject))
}

/// Validate a URL that is about to be opened in the user's browser.
///
/// The one place a user-supplied string reaches the operating system, so it is
/// checked before it gets there: safe scheme, has an authority, and carries no
/// embedded credentials. A URL with userinfo (`https://user:pass@host/`) is
/// refused rather than stripped — silently changing what the user is about to
/// visit is worse than declining to.
pub fn assert_openable_external(url: &str) -> Result<(), MediaError> {
    // Control characters are checked **before** trimming, and the order is the
    // whole point. Trimming first would silently repair `"https://x/\n"` into a
    // valid URL, which means the caller and this function would disagree about
    // what is being opened. Leading and trailing *spaces* are still tolerated —
    // a URL pasted out of a document carries them, and `is_control` is false for
    // U+0020 — so the strictness costs nothing real. A newline has no place in a
    // URL and every place in a smuggling attempt: it is how a header gets split.
    if url.chars().any(char::is_control) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "The URL contains control characters.",
        )
        .with_subject(redact_url(url)));
    }

    let value = url.trim();
    if value.is_empty() {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "There is no URL to open.",
        ));
    }
    if value.chars().count() > MAX_URL_CHARS {
        return Err(MediaError::new(
            RefusalKind::Oversize,
            "The URL is longer than Luma will open.",
        )
        .with_subject(redact_url(value)));
    }

    let scheme = scheme_of(value)
        .ok_or_else(|| refuse("Only an absolute http or https URL can be opened.", value))?;
    if !is_safe_scheme(scheme) {
        return Err(refuse(
            "Luma only opens http and https links. Other schemes are refused.",
            value,
        ));
    }

    let after_scheme = &value[scheme.len() + 1..];
    let authority = after_scheme
        .trim_start_matches("//")
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    if authority.is_empty() {
        return Err(refuse("The URL has no host.", value));
    }
    if authority.contains('@') {
        return Err(refuse(
            "The URL carries embedded credentials, which Luma will not open.",
            value,
        ));
    }

    Ok(())
}

/// Validate a URL that is about to be fetched as a media source or playlist.
///
/// Deliberately the same rules as [`assert_openable_external`]. They are one
/// function's worth of logic apart today, and keeping them separate would invite
/// someone to relax the fetch path "because it is only data" — which is exactly
/// the path where § 67's SSRF concern lives. Folding them together means a
/// relaxation has to be argued for once, in one place, on the record.
///
/// What this does *not* do is bound redirects or apply a timeout. Those are
/// properties of the fetch, not of the string, and they belong to whoever
/// performs it — see the note in `stream.rs`.
pub fn assert_fetchable_source(url: &str) -> Result<(), MediaError> {
    assert_openable_external(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schemes_are_extracted_the_ordinary_way() {
        assert_eq!(scheme_of("https://example.com/a"), Some("https"));
        assert_eq!(scheme_of("http://example.com"), Some("http"));
        assert_eq!(scheme_of("file:///etc/passwd"), Some("file"));
        assert_eq!(scheme_of("JAVASCRIPT:alert(1)"), Some("JAVASCRIPT"));
        assert_eq!(scheme_of("noscheme"), None);
        assert_eq!(scheme_of(""), None);
        assert_eq!(scheme_of(":leading-colon"), None);
        assert_eq!(scheme_of("1http://x"), None);
    }

    /// The case a naive split gets wrong, and the one that matters: turning a
    /// real Windows path into a URL is how a path guard gets bypassed.
    #[test]
    fn a_windows_drive_is_not_a_scheme() {
        assert_eq!(scheme_of("C:\\Users\\ana\\x.mkv"), None);
        assert_eq!(scheme_of("C:/Users/ana/x.mkv"), None);
        assert_eq!(scheme_of("c:\\x"), None);
    }

    /// …and the one-letter case must not swallow a genuine short scheme.
    #[test]
    fn a_one_letter_scheme_without_a_separator_is_still_a_scheme() {
        assert_eq!(scheme_of("a:b"), Some("a"));
    }

    #[test]
    fn opening_refuses_everything_that_is_not_http_or_https() {
        for bad in [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "vbscript:msgbox(1)",
            "blob:https://example.com/uuid",
            "ftp://example.com/x",
            "chrome://settings",
            "fsa:/Videos",
        ] {
            let err = assert_openable_external(bad).unwrap_err();
            assert_eq!(err.kind, RefusalKind::Scheme, "{bad} should be refused");
        }
    }

    #[test]
    fn opening_accepts_ordinary_links() {
        for ok in [
            "https://example.com",
            "https://example.com/a/b?q=1#frag",
            "http://127.0.0.1:8080/x",
            "HTTPS://EXAMPLE.COM/X",
        ] {
            assert!(
                assert_openable_external(ok).is_ok(),
                "{ok} should be accepted"
            );
        }
    }

    #[test]
    fn embedded_credentials_are_refused_rather_than_stripped() {
        let err = assert_openable_external("https://user:pass@example.com/x").unwrap_err();
        assert_eq!(err.kind, RefusalKind::Scheme);
        assert!(
            !err.to_string().contains("pass"),
            "the refusal echoed the credential"
        );
    }

    /// Every position, including the ends — a trailing newline is trimmed away
    /// by the next line if the check runs after the trim, which is why it runs
    /// before it.
    #[test]
    fn control_characters_are_refused_anywhere_including_the_ends() {
        for hostile in [
            "https://example.com/\r\nHost: evil",
            "https://example.com/\0",
            "https://example.com/\n",
            "\nhttps://example.com/",
            "https://exam\tple.com/",
        ] {
            let err = assert_openable_external(hostile).unwrap_err();
            assert_eq!(
                err.kind,
                RefusalKind::Malformed,
                "{hostile:?} should be refused"
            );
        }
    }

    /// …and the strictness must not have swallowed the ordinary paste, which
    /// carries spaces rather than control characters.
    #[test]
    fn surrounding_spaces_are_still_tolerated() {
        assert!(assert_openable_external("  https://example.com/x  ").is_ok());
    }

    #[test]
    fn a_missing_host_is_refused() {
        assert!(assert_openable_external("https:///path").is_err());
        assert!(assert_openable_external("https://").is_err());
    }

    /// A refusal that quoted the URL back would put a token into a toast, a log
    /// and a screenshot of a bug report. The subject is a redacted copy, and the
    /// message describes the rule without naming what broke it.
    ///
    /// The host and path deliberately survive — see `redact_url`'s doc — so the
    /// assertion is about the *secret* half being gone, not the whole string.
    #[test]
    fn a_refusal_does_not_echo_the_credential_half_of_the_url() {
        let err = assert_openable_external("ftp://user:pw@example.com/live?token=s3cret#frag")
            .unwrap_err();
        assert_eq!(err.kind, RefusalKind::Scheme);

        let rendered = err.to_string();
        assert!(
            !rendered.contains("pw"),
            "the password survived: {rendered}"
        );
        assert!(
            !rendered.contains("s3cret"),
            "the token survived: {rendered}"
        );
        assert!(
            !rendered.contains("user:"),
            "the userinfo survived: {rendered}"
        );
        assert!(
            !rendered.contains("frag"),
            "the fragment survived: {rendered}"
        );

        assert_eq!(err.subject.as_deref(), Some("ftp://example.com/live"));
        assert!(
            !err.message.contains("example.com"),
            "the message should describe the rule only"
        );
    }

    #[test]
    fn an_oversized_url_is_refused_before_it_is_parsed() {
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL_CHARS));
        assert_eq!(
            assert_openable_external(&long).unwrap_err().kind,
            RefusalKind::Oversize
        );
    }

    /// The two entry points must not drift: relaxing one is how a media fetch
    /// ends up with weaker rules than a link click.
    #[test]
    fn the_fetch_rule_is_the_open_rule() {
        for value in [
            "https://example.com/x.m3u8",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/plain,x",
            "not a url",
        ] {
            assert_eq!(
                assert_openable_external(value).is_ok(),
                assert_fetchable_source(value).is_ok(),
                "{value} is treated differently by the open and fetch rules"
            );
        }
    }
}
