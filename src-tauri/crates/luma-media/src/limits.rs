//! Byte and time budgets for everything this crate runs or reads (§ 66
//! "oversized files", § 69 "限制：文件大小").
//!
//! ## These mirror `@luma/platform`'s `security/limits.ts`, and that is not
//! duplication
//!
//! The TypeScript constants refuse input early, in the layer that can give the
//! user a decent message. These refuse it again, in the process that actually
//! opens the file. The second check is not redundant defence of the first: the
//! first lives in the same JavaScript context as the code it is protecting, so
//! anything that can run code there — a compromised WebView, a bug in a parser —
//! removes it entirely. What survives is the boundary.
//!
//! The numbers are therefore deliberately identical, and the test at the bottom
//! of this file pins the ones that are also declared in TypeScript. A drift
//! between the two is a bug that only shows up as "the UI let me pick it and the
//! backend refused it", which is exactly the sort of thing that gets diagnosed as
//! user error.

/// Bytes of a file prefix handed to a classifier.
///
/// `media-core`'s `classifyBytes` reads at most 2 KiB — "enough for every
/// container signature below and for the HLS/playlist distinction" — so the cap
/// is the consumer's own documented requirement rather than a number chosen
/// here.
pub const SNIFF_BYTES: u64 = 2 * 1024;

/// Largest subtitle file read from disk.
///
/// Subtitles are text; the largest real case is a merged multi-language SDH set
/// at a few hundred kilobytes. 16 MiB is far past any real file and still small
/// enough that a hostile one cannot exhaust memory before `@luma/subtitles`
/// applies its own parse limits.
pub const MAX_SUBTITLE_BYTES: u64 = 16 * 1024 * 1024;

/// Largest playlist read from disk or over the network.
///
/// Mirrors `MAX_PLAYLIST_BYTES` in `@luma/media-core`. A playlist is a list of
/// lines; the largest legitimate HLS master playlist is tens of kilobytes.
pub const MAX_PLAYLIST_BYTES: u64 = 4 * 1024 * 1024;

/// Largest ffprobe document accepted.
///
/// ffprobe output grows with stream count, and a file may declare up to 256
/// streams (`MAX_STREAMS` in media-core). A stream's entry is well under a
/// kilobyte, so even a pathological file lands in the low hundreds of kilobytes.
/// 8 MiB is a runaway bound, not a target — it exists so a malformed container
/// claiming millions of streams cannot be used to allocate the machine to death
/// before the JSON parser sees the object close.
pub const MAX_PROBE_BYTES: usize = 8 * 1024 * 1024;

/// Seconds an ffprobe run may take before it is killed.
///
/// A probe reads headers, not frames, so a healthy file answers in milliseconds
/// even from cold storage. The budget is generous for a spun-down external disk
/// and still finite, which is the property that matters: without it, a malformed
/// file that makes ffprobe loop holds a process and a file handle forever.
pub const PROBE_TIMEOUT_SECS: u64 = 30;

/// Seconds an ffmpeg conversion may take before it is killed.
///
/// Unlike a probe this does real work, so the budget is per *job* and callers
/// that need longer pass their own. Two hours covers a feature-length transcode
/// on a slow machine; a job that has not finished by then has hit something the
/// timeout is the right answer to.
pub const CONVERSION_TIMEOUT_SECS: u64 = 2 * 60 * 60;

/// Characters accepted in a single command-line argument built from user input.
///
/// Not a security boundary on its own — the argv builder never concatenates, so
/// length is not what stops injection. It bounds the *work*: an argument longer
/// than this is either a bug or an attempt to make the OS argument limit the
/// failure point, where the error is far less legible.
pub const MAX_ARGUMENT_CHARS: usize = 4096;

#[cfg(test)]
mod tests {
    use super::*;

    /// Values that also exist in `packages/platform/src/security/limits.ts`.
    /// Changing one without the other is the drift this test exists to catch.
    #[test]
    fn caps_agree_with_the_typescript_declarations() {
        assert_eq!(SNIFF_BYTES, 2 * 1024, "SNIFF_BYTES vs security/limits.ts");
        assert_eq!(
            MAX_SUBTITLE_BYTES,
            16 * 1024 * 1024,
            "MAX_SUBTITLE_BYTES vs security/limits.ts"
        );
    }

    // A probe reads headers; a conversion reads everything. If the probe budget
    // ever exceeded the conversion budget, one of them is wrong.
    //
    // A compile-time assertion rather than a `#[test]`, because both sides are
    // constants: a runtime test would be asserting something the compiler
    // already knows, and clippy is right to say so. This form fails the *build*,
    // which is the correct moment for an invariant that no input can violate.
    const _: () = assert!(PROBE_TIMEOUT_SECS < CONVERSION_TIMEOUT_SECS);
    const _: () = assert!(PROBE_TIMEOUT_SECS > 0);
}
