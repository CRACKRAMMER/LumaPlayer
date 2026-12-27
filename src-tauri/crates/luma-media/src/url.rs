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

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use crate::error::{MediaError, RefusalKind};
use crate::redact::redact_url;

/// Schemes Luma will open or fetch. Deliberately short.
pub const SAFE_SCHEMES: [&str; 2] = ["http", "https"];

/// Additional live-streaming schemes supported exclusively by the desktop native `libmpv` engine.
pub const NATIVE_STREAM_SCHEMES: [&str; 5] = ["http", "https", "rtsp", "rtmp", "rtmps"];

/// Well-known cloud metadata hostnames blocked on fetchable sources regardless
/// of DNS resolution.
const BLOCKED_METADATA_HOSTS: [&str; 4] = [
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
    "instance-data",
];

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

/// Validate and return the trimmed URL ready to open in the user's browser.
pub fn validate_openable_external(url: &str) -> Result<String, MediaError> {
    // Control characters are checked **before** trimming so `"https://x/\n"`
    // is never silently repaired into a valid URL.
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
    if value.chars().any(char::is_whitespace) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "The URL contains whitespace characters.",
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
    let Some(after_slashes) = after_scheme.strip_prefix("//") else {
        return Err(refuse(
            "Only an absolute http:// or https:// URL with a host can be opened.",
            value,
        ));
    };

    let authority = after_slashes
        .split(['/', '?', '#', '\\'])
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

    let host = parse_authority_host(authority)
        .ok_or_else(|| refuse("The URL has an invalid host or port.", value))?;
    if host.is_empty() {
        return Err(refuse("The URL has no host.", value));
    }

    Ok(value.to_string())
}

/// Validate a URL that is about to be opened in the user's browser.
pub fn assert_openable_external(url: &str) -> Result<(), MediaError> {
    validate_openable_external(url).map(|_| ())
}

/// Extract the validated host and optional port from a validated http(s) URL.
pub fn host_and_port_of(url: &str) -> Option<(String, u16)> {
    let trimmed = url.trim();
    let scheme = scheme_of(trimmed)?;
    let default_port =
        if scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("rtmps") {
            443
        } else if scheme.eq_ignore_ascii_case("rtsp") {
            554
        } else if scheme.eq_ignore_ascii_case("rtmp") {
            1935
        } else {
            80
        };
    let after = trimmed[scheme.len() + 1..].strip_prefix("//")?;
    let authority = after.split(['/', '?', '#', '\\']).next()?;
    if authority.starts_with('[') {
        let close = authority.find(']')?;
        let host = &authority[1..close];
        let rest = &authority[close + 1..];
        let port = if rest.is_empty() {
            default_port
        } else {
            rest.strip_prefix(':')?.parse::<u16>().ok()?
        };
        Some((host.to_string(), port))
    } else if let Some((host, port_str)) = authority.rsplit_once(':') {
        let port = port_str.parse::<u16>().ok()?;
        Some((host.to_string(), port))
    } else {
        Some((authority.to_string(), default_port))
    }
}

/// Whether an IP address is blocked for media probing under layered SSRF rules.
///
/// Link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), unspecified
/// (`0.0.0.0/8`, `::`), broadcast, and multicast addresses are blocked.
/// Explicit private LAN (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`) and
/// loopback (`127.0.0.0/8`, `::1`) remain permitted for home NAS / Jellyfin /
/// Plex streaming.
pub fn is_blocked_fetch_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ipv4(mapped);
            }
            is_blocked_ipv6(v6)
        }
    }
}

fn is_blocked_ipv4(v4: Ipv4Addr) -> bool {
    let [a, b, _, _] = v4.octets();
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    (a == 169 && b == 254)
        // 0.0.0.0/8 ("this host on this network")
        || a == 0
        // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
        || a >= 224
}

fn is_blocked_ipv6(v6: Ipv6Addr) -> bool {
    let segments = v6.segments();
    if v6.is_unspecified()
        || v6.is_multicast()
        // fe80::/10 link-local
        || (segments[0] & 0xffc0) == 0xfe80
        // AWS IMDSv2 IPv6 endpoint fd00:ec2::254
        || segments == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254]
    {
        return true;
    }
    // Deprecated IPv4-compatible IPv6 (::a.b.c.d) excluding :: and ::1.
    if segments[0..6] == [0, 0, 0, 0, 0, 0] && !v6.is_loopback() && !v6.is_unspecified() {
        let octets = v6.octets();
        let v4 = Ipv4Addr::new(octets[12], octets[13], octets[14], octets[15]);
        if is_blocked_ipv4(v4) {
            return true;
        }
    }
    // NAT64 well-known prefix 64:ff9b::/96 embedding an IPv4 destination.
    if segments[0] == 0x0064 && segments[1] == 0xff9b && segments[2..6] == [0, 0, 0, 0] {
        let octets = v6.octets();
        let v4 = Ipv4Addr::new(octets[12], octets[13], octets[14], octets[15]);
        if is_blocked_ipv4(v4) {
            return true;
        }
    }
    // 6to4 prefix 2002::/16 embedding an IPv4 address in segments[1..3].
    if segments[0] == 0x2002 {
        let octets = v6.octets();
        let v4 = Ipv4Addr::new(octets[2], octets[3], octets[4], octets[5]);
        if is_blocked_ipv4(v4) {
            return true;
        }
    }
    false
}

fn parse_authority_host(authority: &str) -> Option<&str> {
    if authority.starts_with('[') {
        let close = authority.find(']')?;
        let inner = &authority[1..close];
        inner.parse::<Ipv6Addr>().ok()?;
        let rest = &authority[close + 1..];
        if !rest.is_empty() {
            let port_str = rest.strip_prefix(':')?;
            if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let port = port_str.parse::<u16>().ok()?;
            if port == 0 {
                return None;
            }
        }
        return Some(inner);
    }

    let (host, port_opt) = match authority.find(':') {
        Some(idx) => (&authority[..idx], Some(&authority[idx + 1..])),
        None => (authority, None),
    };
    if let Some(port_str) = port_opt {
        if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let port = port_str.parse::<u16>().ok()?;
        if port == 0 {
            return None;
        }
    }

    if host.is_empty() || host.starts_with('-') || host.starts_with('.') || host.contains("..") {
        return None;
    }
    if !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
    {
        return None;
    }
    Some(host)
}

/// Detect legacy numeric IPv4 encodings (integer, hex, octal) such as
/// `2852039166` or `0xa9fea9fe` or `0251.0376.0251.0376` that OS resolvers
/// translate to `169.254.169.254`.
fn parse_obfuscated_ipv4(host: &str) -> Option<Ipv4Addr> {
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return Some(v4);
    }
    let trimmed = host.trim_end_matches('.');
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut nums = Vec::with_capacity(parts.len());
    for part in parts {
        if part.is_empty() {
            return None;
        }
        let val = if let Some(hex) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
            u32::from_str_radix(hex, 16).ok()?
        } else if part.len() > 1 && part.starts_with('0') {
            u32::from_str_radix(part, 8).ok()?
        } else {
            part.parse::<u32>().ok()?
        };
        nums.push(val);
    }
    let ip_u32 = match nums.as_slice() {
        [a] => *a,
        [a, b] if *a <= 0xff && *b <= 0x00ff_ffff => (*a << 24) | *b,
        [a, b, c] if *a <= 0xff && *b <= 0xff && *c <= 0xffff => (*a << 24) | (*b << 16) | *c,
        [a, b, c, d] if *a <= 0xff && *b <= 0xff && *c <= 0xff && *d <= 0xff => {
            (*a << 24) | (*b << 16) | (*c << 8) | *d
        }
        _ => return None,
    };
    Some(Ipv4Addr::from(ip_u32))
}

/// Validate and return a trimmed URL permitted for media probing/fetching.
///
/// Applies all [`validate_openable_external`] checks plus layered SSRF guards
/// blocking cloud metadata hostnames and link-local/unspecified/multicast IPs
/// while permitting home LAN / loopback media servers.
pub fn validate_fetchable_source(url: &str) -> Result<String, MediaError> {
    let normalized = validate_openable_external(url)?;
    if let Some((host, _)) = host_and_port_of(&normalized) {
        let lower = host.trim_end_matches('.').to_ascii_lowercase();
        if BLOCKED_METADATA_HOSTS.contains(&lower.as_str()) {
            return Err(refuse(
                "Cloud metadata endpoints cannot be probed as media sources.",
                &normalized,
            ));
        }
        if let Ok(ip) = host.parse::<IpAddr>() {
            if is_blocked_fetch_ip(ip) {
                return Err(refuse(
                    "Link-local, metadata, or reserved network addresses cannot be probed.",
                    &normalized,
                ));
            }
        } else if let Some(v4) = parse_obfuscated_ipv4(&host) {
            if is_blocked_ipv4(v4) {
                return Err(refuse(
                    "Link-local, metadata, or reserved network addresses cannot be probed.",
                    &normalized,
                ));
            }
        }
    }
    Ok(normalized)
}

/// Whether a scheme is allowed for the desktop native `libmpv` stream engine.
pub fn is_native_stream_scheme(scheme: &str) -> bool {
    NATIVE_STREAM_SCHEMES
        .iter()
        .any(|safe| scheme.eq_ignore_ascii_case(safe))
}

/// Validate a network URL for the desktop native `libmpv` engine (`http`, `https`, `rtsp`, `rtmp`, `rtmps`).
///
/// Enforces the same control-character, length, credential, authority, and layered
/// SSRF checks as [`validate_fetchable_source`], while strictly rejecting `file://`
/// and every other non-streaming scheme.
pub fn validate_native_stream_source(url: &str) -> Result<String, MediaError> {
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
    if value.chars().any(char::is_whitespace) {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "The URL contains whitespace characters.",
        )
        .with_subject(redact_url(value)));
    }

    let scheme = scheme_of(value).ok_or_else(|| {
        refuse(
            "Only absolute http, https, rtsp, rtmp, or rtmps stream URLs are allowed.",
            value,
        )
    })?;
    if !is_native_stream_scheme(scheme) {
        return Err(refuse(
            "Only http, https, rtsp, rtmp, and rtmps URLs can be played.",
            value,
        ));
    }

    let after_scheme = &value[scheme.len() + 1..];
    let Some(after_slashes) = after_scheme.strip_prefix("//") else {
        return Err(refuse("The stream URL must include a host.", value));
    };
    let authority = after_slashes
        .split(['/', '?', '#', '\\'])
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
    let host = parse_authority_host(authority)
        .ok_or_else(|| refuse("The URL has an invalid host or port.", value))?;
    if host.is_empty() {
        return Err(refuse("The URL has no host.", value));
    }

    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if BLOCKED_METADATA_HOSTS.contains(&lower.as_str()) {
        return Err(refuse(
            "Cloud metadata endpoints cannot be opened as media sources.",
            value,
        ));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_blocked_fetch_ip(ip) {
            return Err(refuse(
                "Link-local, metadata, or reserved network addresses cannot be opened.",
                value,
            ));
        }
    } else if let Some(v4) = parse_obfuscated_ipv4(host) {
        if is_blocked_ipv4(v4) {
            return Err(refuse(
                "Link-local, metadata, or reserved network addresses cannot be opened.",
                value,
            ));
        }
    }
    Ok(value.to_string())
}

/// Validate a URL that is about to be fetched as a media source or playlist.
pub fn assert_fetchable_source(url: &str) -> Result<(), MediaError> {
    validate_fetchable_source(url).map(|_| ())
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

    #[test]
    fn opaque_and_malformed_http_urls_are_refused() {
        for bad in [
            "http:example.com",
            "http:file:///etc/passwd",
            "http://////etc/passwd",
            "https://example.com --flag",
            "https://example.com:0/x",
            "https://-badhost/x",
        ] {
            assert!(
                assert_openable_external(bad).is_err(),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn layered_ssrf_blocks_metadata_and_link_local_while_allowing_home_lan() {
        for blocked in [
            "http://169.254.169.254/latest/meta-data/",
            "http://2852039166/latest/meta-data/",
            "http://0xa9fea9fe/latest/meta-data/",
            "http://[fe80::1]/stream.m3u8",
            "http://[::ffff:169.254.169.254]/meta",
            "http://[fd00:ec2::254]/latest/meta-data/",
            "http://[::169.254.169.254]/latest/meta-data/",
            "http://[64:ff9b::169.254.169.254]/latest/meta-data/",
            "http://[2002:a9fe:a9fe::1]/latest/meta-data/",
            "http://0.0.0.0/x",
            "http://metadata.google.internal/computeMetadata/v1/",
        ] {
            assert!(
                assert_fetchable_source(blocked).is_err(),
                "{blocked} must be blocked by layered SSRF guard"
            );
        }

        for allowed in [
            "http://192.168.1.50:8096/Items/1/stream.m3u8",
            "http://10.0.0.10:32400/video.mp4",
            "http://127.0.0.1:8080/live.m3u8",
            "http://[::1]:8080/live.m3u8",
        ] {
            assert!(
                assert_fetchable_source(allowed).is_ok(),
                "{allowed} must remain allowed for home LAN / local streaming"
            );
        }
    }

    #[test]
    fn native_stream_source_allows_rtsp_rtmp_and_blocks_file_and_metadata() {
        for ok in [
            "https://example.com/live/master.m3u8",
            "rtsp://192.168.1.50:554/stream1",
            "rtmp://live.example.com/app/stream",
            "rtmps://live.example.com/app/stream",
        ] {
            assert!(
                validate_native_stream_source(ok).is_ok(),
                "{ok} should be allowed for native libmpv playback"
            );
        }

        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "rtsp://169.254.169.254/latest",
            "rtmp://metadata.google.internal/live",
            "rtsp://user:secret@192.168.1.50/cam",
            "rtsp://192.168.1.50/cam\n",
        ] {
            assert!(
                validate_native_stream_source(bad).is_err(),
                "{bad} must be refused for native libmpv playback"
            );
        }
    }
}
