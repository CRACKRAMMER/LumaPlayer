//! Pseudonyms for paths and URLs (§ 53, § 88).
//!
//! ## Why this is a port rather than an original
//!
//! `@luma/shared`'s `redactPath` already defines what Luma considers safe to log:
//! `media#<fnv1a-32>.mkv`. If the Rust side invented its own, the same file would
//! appear under two different pseudonyms depending on which layer happened to
//! fail, and correlating a desktop job failure with a renderer log — the one
//! thing this exists to make possible — would stop working.
//!
//! So the hash is FNV-1a 32 over **UTF-16 code units**, which is what
//! JavaScript's `charCodeAt` iterates. Hashing the UTF-8 bytes instead is the
//! obvious implementation and it is wrong: the two would agree on every ASCII
//! path and diverge on the first non-ASCII one, which is exactly the case a user
//! is most likely to report as a bug.

/// FNV-1a, 32-bit, over UTF-16 code units — matching `stableHash` in
/// `packages/shared/src/logger.ts` bit for bit.
pub fn stable_hash(input: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for unit in input.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// Replace a path with something safe to log, keeping only its extension.
///
/// `/home/ana/Private/holiday.mp4` → `media#3f9a1c02.mp4`
///
/// The extension survives because diagnostics genuinely need it — "it failed on
/// the .mkv" is a useful bug report and "it failed on a file" is not — and it is
/// the one component that is not identifying.
pub fn redact_path(path: &str) -> String {
    let last_dot = path.rfind('.');
    let last_sep = path.rfind(['/', '\\']).map(|i| i as isize).unwrap_or(-1);
    let has_extension = matches!(last_dot, Some(dot) if dot as isize > last_sep);
    let extension = if has_extension {
        path[last_dot.unwrap() + 1..].to_ascii_lowercase()
    } else {
        String::new()
    };

    let digest = format!("{:08x}", stable_hash(path));
    if extension.is_empty() {
        format!("media#{digest}")
    } else {
        format!("media#{digest}.{extension}")
    }
}

/// Strip credentials, query and fragment from a URL, keeping its shape.
///
/// A URL's *path* is often the sensitive part and is deliberately kept: § 53 is
/// about not shipping a user's media locations anywhere, and a URL's origin and
/// path are what make a failure diagnosable. What is dropped is what
/// authenticates and what identifies a session.
///
/// Returns `"invalid-url"` for anything that does not parse, which is the honest
/// answer and not a leak — an unparseable string could be anything, including a
/// path, so it is not echoed.
pub fn redact_url(url: &str) -> String {
    match url::Split::parse(url) {
        Some(parts) => parts.rebuild_redacted(),
        None => "invalid-url".to_string(),
    }
}

/// The smallest URL split this needs: scheme, authority, path.
///
/// Hand-rolled rather than pulled from the `url` crate because the only caller
/// wants to *remove* things from a string it will not dereference, and a full
/// parser would invite using its normalisation as validation. Validation is
/// [`crate::url::assert_openable_external`]'s job, and it is deliberately
/// stricter.
mod url {
    pub struct Split<'a> {
        scheme: &'a str,
        authority: &'a str,
        path: &'a str,
    }

    impl<'a> Split<'a> {
        /// Split `scheme://authority/path?query#fragment`, discarding the last two.
        pub fn parse(value: &'a str) -> Option<Self> {
            let (scheme, rest) = value.split_once("://")?;
            if scheme.is_empty() {
                return None;
            }
            let end = rest.find(['?', '#']).unwrap_or(rest.len());
            let without_query = &rest[..end];
            let (authority, path) = match without_query.find('/') {
                Some(slash) => (&without_query[..slash], &without_query[slash..]),
                None => (without_query, ""),
            };
            // Userinfo is the credential half and never survives.
            let authority = match authority.rfind('@') {
                Some(at) => &authority[at + 1..],
                None => authority,
            };
            Some(Self {
                scheme,
                authority,
                path,
            })
        }

        pub fn rebuild_redacted(&self) -> String {
            format!("{}://{}{}", self.scheme, self.authority, self.path)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pinned against the JavaScript implementation, by value.
    ///
    /// These constants were produced by running `stableHash` from
    /// `packages/shared/src/logger.ts` — not by this function. That distinction
    /// is the entire value of the test: a table computed by the code under test
    /// agrees with itself no matter how wrong it is, and the failure this guards
    /// against (the two languages drifting apart) is invisible to any check that
    /// only ever runs one of them.
    #[test]
    fn the_hash_matches_the_javascript_implementation() {
        for (input, expected) in [
            ("", "811c9dc5"),
            ("a", "e40c292c"),
            ("/home/ana/holiday.mp4", "7a96c5a6"),
            ("视频.mkv", "68e6755c"),
            ("no-extension", "2d2bd78a"),
            ("/a/b.mkv", "1dc1b7c8"),
            ("/media/archive.2024/movie", "ae7ef420"),
        ] {
            assert_eq!(
                format!("{:08x}", stable_hash(input)),
                expected,
                "stableHash({input:?}) no longer matches packages/shared/src/logger.ts"
            );
        }
    }

    /// The reason the hash is over UTF-16 and not UTF-8. A non-ASCII path is not
    /// exotic — it is the common case for a large fraction of the world — and it
    /// is the one where a UTF-8 implementation silently disagrees.
    #[test]
    fn non_ascii_hashes_over_code_units() {
        let mut over_utf8: u32 = 0x811c_9dc5;
        for byte in "视频.mkv".bytes() {
            over_utf8 ^= u32::from(byte);
            over_utf8 = over_utf8.wrapping_mul(0x0100_0193);
        }
        let mut over_units: u32 = 0x811c_9dc5;
        for unit in "视频.mkv".encode_utf16() {
            over_units ^= u32::from(unit);
            over_units = over_units.wrapping_mul(0x0100_0193);
        }
        assert_ne!(
            over_utf8, over_units,
            "the two implementations must differ here"
        );
        assert_eq!(stable_hash("视频.mkv"), over_units);
    }

    #[test]
    fn redaction_keeps_the_extension_and_drops_the_path() {
        let redacted = redact_path("/home/ana/Private/holiday.MP4");
        assert!(redacted.starts_with("media#"), "{redacted}");
        assert!(
            redacted.ends_with(".mp4"),
            "extension is lower-cased: {redacted}"
        );
        assert!(!redacted.contains("ana"), "{redacted}");
        assert!(!redacted.contains("holiday"), "{redacted}");
    }

    /// A dot in a directory name is not an extension. `archive.2024/movie` has no
    /// suffix, and reporting `.2024/movie` as one would be nonsense in a log.
    #[test]
    fn a_dot_in_a_directory_is_not_an_extension() {
        assert!(!redact_path("/media/archive.2024/movie").contains('.'));
        // The literal is the value JavaScript produces, not one computed here —
        // see `the_hash_matches_the_javascript_implementation`.
        assert_eq!(redact_path("no-extension"), "media#2d2bd78a");
        assert_eq!(redact_path("/media/archive.2024/movie"), "media#ae7ef420");
    }

    #[test]
    fn redaction_is_deterministic() {
        assert_eq!(redact_path("/a/b.mkv"), redact_path("/a/b.mkv"));
        assert_ne!(redact_path("/a/b.mkv"), redact_path("/a/c.mkv"));
    }

    #[test]
    fn a_url_loses_its_credentials_query_and_fragment() {
        let redacted = redact_url("https://user:pass@example.com/live/stream.m3u8?token=abc#t=10");
        assert_eq!(redacted, "https://example.com/live/stream.m3u8");
        assert!(!redacted.contains("pass"));
        assert!(!redacted.contains("token"));
    }

    #[test]
    fn an_unparseable_url_is_not_echoed_back() {
        assert_eq!(redact_url("/home/ana/private.mkv"), "invalid-url");
        assert_eq!(redact_url(""), "invalid-url");
    }
}
