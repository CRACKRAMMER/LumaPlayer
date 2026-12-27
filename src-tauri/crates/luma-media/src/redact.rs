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
    const MAX_EXTENSION_CHARS: usize = 12;

    let last_dot = path.rfind('.');
    let last_sep = path.rfind(['/', '\\']).map(|i| i as isize).unwrap_or(-1);
    // Ignore dotfiles (`.secret_token`) where the dot sits immediately after
    // the separator (or at index 0), and retain only short ASCII alphanumeric
    // suffixes so filenames like `Dr. Smith Report` or query strings never leak.
    let extension = match last_dot {
        Some(dot) if dot as isize > last_sep + 1 => {
            let candidate = &path[dot + 1..];
            if !candidate.is_empty()
                && candidate.len() <= MAX_EXTENSION_CHARS
                && candidate.bytes().all(|b| b.is_ascii_alphanumeric())
            {
                candidate.to_ascii_lowercase()
            } else {
                String::new()
            }
        }
        _ => String::new(),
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

/// Replace every occurrence of each `from` in `text` with its `to`.
///
/// The general form of [`redact_occurrences`], for the case where the value that
/// must go is not a filesystem path and the pseudonym is not [`redact_path`]'s.
/// A URL is that case: `redact_path` keeps whatever follows the last `.`, and a
/// stream URL's query string follows the last `.` whenever the path ends in a
/// media extension — so `https://host/live.m3u8?token=s3cret` would be
/// "redacted" to a pseudonym with the token still attached. [`redact_url`] is
/// what a URL needs, and this is how it reaches a block of text.
///
/// An empty `from` is skipped rather than matched, because every string contains
/// the empty string and the result would be a pseudonym between every character.
pub fn replace_all(text: &str, replacements: &[(String, String)]) -> String {
    let mut result = text.to_string();
    for (from, to) in replacements {
        if from.is_empty() || !result.contains(from.as_str()) {
            continue;
        }
        result = result.replace(from.as_str(), to);
    }
    result
}

/// Replace every occurrence of each path in `secrets` with its pseudonym.
///
/// ## Why this exists
///
/// [`redact_path`] handles a value Luma itself chooses to report. This handles a
/// value Luma does not choose: the stderr of a media tool. ffmpeg's `-loglevel
/// error` output is short and useful — "No such file or directory", "Invalid
/// data found when processing input" — and it opens with the path it was given:
///
/// ```text
/// /home/ana/Private/holiday.mkv: Invalid data found when processing input
/// ```
///
/// That string is the single most useful thing to keep for diagnosing a failed
/// job (§ 85) and the single most likely thing to reach a log, a toast or a bug
/// report with a user's path in it (§ 53, § 88). Dropping the line loses the
/// diagnosis; keeping it verbatim leaks the path. So the paths Luma *knows* it
/// passed in are swapped for their pseudonyms and everything else is kept.
///
/// ## What it is not
///
/// It is not a sanitiser for arbitrary text. It removes exactly the strings it is
/// given, so a path ffmpeg derived on its own — a segment file it wrote, a
/// redirect target it followed — survives. That is the correct scope: this is a
/// whitelist of things to remove, and the caller owns it.
pub fn redact_occurrences(text: &str, secrets: &[&str]) -> String {
    let pairs: Vec<(String, String)> = secrets
        .iter()
        .filter(|secret| !secret.is_empty())
        .map(|secret| ((*secret).to_string(), redact_path(secret)))
        .collect();
    replace_all(text, &pairs)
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

    /// The real shape of the thing: ffmpeg's stderr with the diagnosis kept and
    /// the path gone.
    #[test]
    fn occurrences_are_replaced_but_the_diagnosis_survives() {
        let stderr = "/home/ana/Private/holiday.mkv: Invalid data found when processing input";
        let redacted = redact_occurrences(stderr, &["/home/ana/Private/holiday.mkv"]);

        assert!(!redacted.contains("ana"), "{redacted}");
        assert!(!redacted.contains("holiday"), "{redacted}");
        assert!(
            redacted.contains("Invalid data found when processing input"),
            "the reason must survive redaction, or the log is useless: {redacted}"
        );
        assert!(redacted.starts_with("media#"), "{redacted}");
    }

    /// A path that appears more than once — ffmpeg names the input in the error
    /// and again in the summary — must be replaced every time, not just the first.
    #[test]
    fn every_occurrence_is_replaced() {
        let stderr = "/a/movie.mkv: error\nfailed to open /a/movie.mkv\n";
        let redacted = redact_occurrences(stderr, &["/a/movie.mkv"]);
        assert!(!redacted.contains("/a/movie.mkv"), "{redacted}");
        assert_eq!(
            redacted.matches("media#").count(),
            2,
            "both mentions must be redacted: {redacted}"
        );
    }

    #[test]
    fn several_secrets_are_all_removed() {
        let text = "input /a/in.mkv output /b/out.mp4";
        let redacted = redact_occurrences(text, &["/a/in.mkv", "/b/out.mp4"]);
        assert!(!redacted.contains("/a/in.mkv"), "{redacted}");
        assert!(!redacted.contains("/b/out.mp4"), "{redacted}");
    }

    /// The empty string is a substring of everything, so matching it would put a
    /// pseudonym between every character. Skipped rather than guarded against at
    /// the call site, because the call site is where a missing path becomes `""`.
    #[test]
    fn an_empty_secret_is_skipped() {
        assert_eq!(redact_occurrences("hello", &[""]), "hello");
        // …and the non-empty secret beside it is still honoured.
        let both = redact_occurrences("hello", &["", "hello"]);
        assert!(both.starts_with("media#"), "{both}");
        assert!(!both.contains("hello"), "{both}");
    }

    #[test]
    fn text_with_no_secret_in_it_is_returned_unchanged() {
        assert_eq!(
            redact_occurrences("Conversion failed!", &["/a/movie.mkv"]),
            "Conversion failed!"
        );
    }

    #[test]
    fn dotfiles_and_long_or_query_suffixes_do_not_leak_through_redact_path() {
        let dotfile = redact_path("/home/ana/.secret_token");
        assert!(!dotfile.contains("secret_token"), "{dotfile}");
        assert!(!dotfile.contains('.'), "{dotfile}");

        let dotted_name = redact_path("/home/ana/Dr. Smith Medical Report");
        assert!(!dotted_name.contains("Smith"), "{dotted_name}");
        assert!(!dotted_name.contains("Report"), "{dotted_name}");

        let url = "https://example.com/live/index.m3u8?token=supersecret";
        let redacted = redact_occurrences(url, &[url]);
        assert!(!redacted.contains("supersecret"), "{redacted}");

        let right = replace_all(
            &format!("{url}: Server returned 403 Forbidden"),
            &[(url.to_string(), redact_url(url))],
        );
        assert!(!right.contains("supersecret"), "{right}");
        assert!(right.contains("403 Forbidden"), "{right}");
        assert!(
            right.starts_with("https://example.com/live/index.m3u8"),
            "{right}"
        );
    }

    #[test]
    fn replace_all_leaves_bystanders_alone() {
        let text = "a b c";
        assert_eq!(
            replace_all(text, &[("b".to_string(), "X".to_string())]),
            "a X c"
        );
        assert_eq!(
            replace_all(text, &[("".to_string(), "X".to_string())]),
            "a b c",
            "an empty pattern is skipped"
        );
    }
}
