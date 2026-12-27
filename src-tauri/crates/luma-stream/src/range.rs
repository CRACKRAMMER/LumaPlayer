//! HTTP byte-range parsing (§ 66 "File URL exposure").
//!
//! A `<video>` element seeks by asking for a byte range, so this runs on every
//! scrub. It is also the one place in the streaming path where a *string from
//! the renderer* is parsed into numbers that index into a file, which makes it
//! the place a length is turned into an out-of-bounds slice if it is wrong.
//!
//! ## What is deliberately not supported
//!
//! **Multiple ranges.** RFC 9110 § 14.2 permits a server to ignore a `Range`
//! header entirely and answer `200` with the whole representation, and that is
//! what a multi-range request gets here. The alternative — `multipart/byteranges`
//! — would mean the response body is assembled from several file regions with
//! boundaries the client parses, and no media element ever asks for it. Writing
//! a body-synthesis path for a request that does not occur, in the module whose
//! bugs are slice bugs, is a bad trade.
//!
//! **A range that starts past the end** is refused rather than clamped. RFC 9110
//! wants `416` with a `Content-Range: bytes */<len>`, and the media element
//! responds to that by re-reading the length and retrying — which is exactly the
//! recovery a clamped `200` would prevent.

/// The most bytes Luma will hand to the WebView in one response body.
///
/// ## Why there is a cap at all
///
/// Tauri's custom-protocol API takes a **materialised** body — the handler
/// returns `Response<Cow<'static, [u8]>>`, not a stream — so "send the file" on
/// a 40 GB remux means allocating 40 GB. A renderer that asks for `bytes=0-`,
/// which is what a media element asks for once it knows the length, would take
/// the whole application down. The cap is what makes that impossible rather than
/// unlikely (§ 71).
///
/// ## Why 8 MiB, and why answering less than was asked for is correct
///
/// A `206` may carry a smaller range than the request named: the response
/// states exactly which bytes it contains in `Content-Range`, and a client that
/// wants more asks again from where it stopped. That is how every CDN with a
/// chunk limit serves media, and it is the only response that tells the truth
/// when the body cannot be the whole representation.
///
/// The size is a trade, not a measurement. 8 MiB is roughly eight seconds of
/// 8 Mbps video, so the next request is issued long before the buffer drains;
/// and it is small enough that a handful of concurrent requests — a second video
/// element, a waveform job — cannot exhaust memory.
pub const MAX_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;

/// A resolved, inclusive byte range within a file of known length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    /// First byte to send. Inclusive.
    pub start: u64,
    /// Last byte to send. Inclusive, and always `< length`.
    pub end: u64,
}

impl ByteRange {
    /// Bytes in the range. Saturates instead of overflowing/panicking on
    /// manually constructed extreme bounds.
    pub fn length(self) -> u64 {
        if self.end < self.start {
            return 0;
        }
        (self.end - self.start).saturating_add(1)
    }

    /// The `Content-Range` header value for a `206` over a file of `total` bytes.
    pub fn content_range(self, total: u64) -> String {
        format!("bytes {}-{}/{}", self.start, self.end, total)
    }

    /// The largest prefix of this range that fits in one response body.
    ///
    /// A prefix and not a sample: the client resumes from `end + 1`, so anything
    /// other than a prefix of the untouched byte stream would produce a file
    /// that is subtly wrong rather than obviously broken.
    pub fn capped(self) -> Self {
        let end = self.start.saturating_add(MAX_RESPONSE_BYTES - 1);
        Self {
            end: end.min(self.end),
            ..self
        }
    }
}

/// What a `Range` header asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeRequest {
    /// No header, or one this server declines to honour. Send the whole file.
    Whole,
    /// A single satisfiable range. Send `206`.
    Partial(ByteRange),
    /// A syntactically valid range that lies past the end. Send `416`.
    Unsatisfiable,
}

fn parse_strict_u64(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse::<u64>().ok()
}

/// Parse a `Range` header against a file's length.
///
/// Only `bytes=` is understood, which is the only unit RFC 9110 defines. An
/// unparseable header is not an error: it means the client asked for something
/// this server does not do, and the correct answer is the whole file rather than
/// a failure the client cannot act on.
pub fn parse_range(header: Option<&str>, length: u64) -> RangeRequest {
    let Some(header) = header else {
        return RangeRequest::Whole;
    };
    let trimmed = header.trim();
    let Some((unit, spec)) = trimmed.split_once('=') else {
        return RangeRequest::Whole;
    };
    if !unit.eq_ignore_ascii_case("bytes") {
        return RangeRequest::Whole;
    }

    let spec = spec.trim();
    let Some((first, last)) = spec.split_once('-') else {
        return RangeRequest::Whole;
    };

    match (first.is_empty(), last.is_empty()) {
        // `bytes=-N`: the last N bytes.
        (true, false) => match parse_strict_u64(last) {
            Some(0) => RangeRequest::Unsatisfiable,
            Some(_) if length == 0 => RangeRequest::Unsatisfiable,
            Some(suffix) => {
                let start = length.saturating_sub(suffix);
                RangeRequest::Partial(ByteRange {
                    start,
                    end: length - 1,
                })
            }
            None => RangeRequest::Whole,
        },
        // `bytes=N-`: from N to the end.
        (false, true) => match parse_strict_u64(first) {
            Some(start) if start < length => RangeRequest::Partial(ByteRange {
                start,
                end: length - 1,
            }),
            Some(_) => RangeRequest::Unsatisfiable,
            None => RangeRequest::Whole,
        },
        // `bytes=N-M`: closed.
        (false, false) => match (parse_strict_u64(first), parse_strict_u64(last)) {
            (Some(start), Some(end)) if start > end => RangeRequest::Whole,
            (Some(start), Some(end)) if start < length => RangeRequest::Partial(ByteRange {
                start,
                end: end.min(length - 1),
            }),
            (Some(_), Some(_)) => RangeRequest::Unsatisfiable,
            _ => RangeRequest::Whole,
        },
        // `bytes=-` names nothing.
        (true, true) => RangeRequest::Whole,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEN: u64 = 1000;

    fn partial(header: &str) -> ByteRange {
        match parse_range(Some(header), LEN) {
            RangeRequest::Partial(range) => range,
            other => panic!("{header} should parse to a range, got {other:?}"),
        }
    }

    #[test]
    fn no_header_means_the_whole_file() {
        assert_eq!(parse_range(None, LEN), RangeRequest::Whole);
    }

    /// The form a media element uses to read a container's trailing index. The
    /// bug this guards against is reading `-500` as the range `0..500`, which
    /// serves the *first* half of the file and looks like corruption.
    #[test]
    fn a_suffix_range_counts_backwards_from_the_end() {
        assert_eq!(
            partial("bytes=-500"),
            ByteRange {
                start: 500,
                end: 999
            }
        );
    }

    #[test]
    fn a_suffix_longer_than_the_file_starts_at_zero() {
        assert_eq!(partial("bytes=-5000"), ByteRange { start: 0, end: 999 });
    }

    #[test]
    fn an_open_ended_range_runs_to_the_last_byte() {
        assert_eq!(partial("bytes=0-"), ByteRange { start: 0, end: 999 });
        assert_eq!(
            partial("bytes=900-"),
            ByteRange {
                start: 900,
                end: 999
            }
        );
    }

    #[test]
    fn a_closed_range_is_exact() {
        assert_eq!(
            partial("bytes=100-199"),
            ByteRange {
                start: 100,
                end: 199
            }
        );
        assert_eq!(partial("bytes=0-0"), ByteRange { start: 0, end: 0 });
        assert_eq!(
            partial("bytes=999-999"),
            ByteRange {
                start: 999,
                end: 999
            }
        );
    }

    /// Asking for more than exists is a request for "up to here", not an error.
    #[test]
    fn an_end_past_the_file_is_clamped() {
        assert_eq!(
            partial("bytes=900-99999"),
            ByteRange {
                start: 900,
                end: 999
            }
        );
    }

    #[test]
    fn a_start_at_or_past_the_end_is_unsatisfiable() {
        assert_eq!(
            parse_range(Some("bytes=1000-"), LEN),
            RangeRequest::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=5000-"), LEN),
            RangeRequest::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=1000-2000"), LEN),
            RangeRequest::Unsatisfiable
        );
    }

    /// A typo must not be reported as end-of-file. `start > end` is malformed,
    /// and RFC 9110 says a malformed range is ignored rather than refused.
    #[test]
    fn a_backwards_range_is_ignored_rather_than_refused() {
        assert_eq!(parse_range(Some("bytes=500-100"), LEN), RangeRequest::Whole);
    }

    #[test]
    fn an_empty_file_has_nothing_to_serve() {
        assert_eq!(
            parse_range(Some("bytes=0-"), 0),
            RangeRequest::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=-10"), 0),
            RangeRequest::Unsatisfiable
        );
        // With no header there is still nothing, but the answer is a 200 with
        // zero bytes rather than a 416 — the client did not ask for a range.
        assert_eq!(parse_range(None, 0), RangeRequest::Whole);
    }

    #[test]
    fn a_zero_length_suffix_is_unsatisfiable() {
        assert_eq!(
            parse_range(Some("bytes=-0"), LEN),
            RangeRequest::Unsatisfiable
        );
    }

    /// Everything a confused or hostile client might send. None of it may panic,
    /// and none of it may produce a range — the failure mode here is a slice
    /// index derived from an attacker-controlled number.
    #[test]
    fn malformed_headers_are_ignored_without_panicking() {
        for header in [
            "",
            "bytes=",
            "bytes=-",
            "bytes=abc",
            "bytes=abc-def",
            "bytes=1-2-3",
            "items=0-10",
            "bytes=0-10,20-30",
            "bytes=+5-10",
            "bytes=1e3-2e3",
            "bytes=-  10",
            "  ",
            "bytes=0 - 10",
            "bytes=99999999999999999999999-",
        ] {
            let result = parse_range(Some(header), LEN);
            assert_eq!(
                result,
                RangeRequest::Whole,
                "{header:?} must be ignored as malformed"
            );
        }
        assert_eq!(
            parse_range(Some("bytes=abc"), 0),
            RangeRequest::Whole,
            "malformed range on empty file must yield Whole, not 416"
        );
        assert_eq!(
            partial("BYTES=10-19"),
            ByteRange { start: 10, end: 19 },
            "range unit must be case-insensitive"
        );
    }

    /// A multi-range header gets the whole file, which RFC 9110 § 14.2 permits
    /// and which the module header argues for over `multipart/byteranges`.
    ///
    /// Asserted rather than merely implied, because the mechanism that produces
    /// it — a comma poisoning the integer parse — is not obvious from the code
    /// and is the thing that would break if the parse were ever loosened.
    #[test]
    fn multi_range_headers_get_the_whole_file() {
        for header in [
            "bytes=0-10,20-30",
            "bytes=0-",
            "bytes=0-10, 20-30, 40-50",
            "bytes=-100,200-299",
            "bytes=0-10,",
            "bytes=,20-30",
        ] {
            let request = parse_range(Some(header), LEN);
            if header == "bytes=0-" {
                continue; // the one legitimate single range in the list
            }
            assert_eq!(
                request,
                RangeRequest::Whole,
                "{header:?} must not be answered with a single range"
            );
        }
    }

    /// Whitespace around the header and around the numbers is legal and common.
    #[test]
    fn surrounding_whitespace_is_tolerated() {
        assert_eq!(partial("  bytes=0-99  "), ByteRange { start: 0, end: 99 });
        assert_eq!(partial("bytes= 0-99 "), ByteRange { start: 0, end: 99 });
    }

    /// The maximum a `u64` can hold must not overflow into a wrapped, tiny range.
    #[test]
    fn an_enormous_suffix_does_not_underflow() {
        let range = partial("bytes=-18446744073709551615");
        assert_eq!(
            range,
            ByteRange {
                start: 0,
                end: LEN - 1
            }
        );
    }

    /// A range under the cap must come back untouched, or every small file pays
    /// for a limit that only large ones need.
    #[test]
    fn a_range_under_the_cap_is_not_altered() {
        let range = ByteRange { start: 0, end: 999 };
        assert_eq!(range.capped(), range);
    }

    #[test]
    fn a_range_over_the_cap_is_cut_to_the_cap() {
        let range = ByteRange {
            start: 0,
            end: u64::MAX,
        };
        let capped = range.capped();
        assert_eq!(capped.start, 0);
        assert_eq!(capped.length(), MAX_RESPONSE_BYTES);
        assert!(capped.end < u64::MAX, "the end must actually move");
    }

    /// `start + MAX - 1` overflows for a start near `u64::MAX`. A wrapped end
    /// would be *below* the start, which is a backwards range and an
    /// out-of-bounds slice at the far end of a `u64`-length file.
    #[test]
    fn capping_near_the_top_of_the_type_does_not_wrap() {
        let capped = ByteRange {
            start: u64::MAX - 1,
            end: u64::MAX,
        }
        .capped();
        assert_eq!(capped.start, u64::MAX - 1);
        assert_eq!(capped.end, u64::MAX);
        assert!(capped.start <= capped.end);
    }

    /// The property that makes capping safe rather than merely bounded: walking
    /// a file by asking for `bytes=(previous end + 1)-` must cover every byte
    /// exactly once. An off-by-one here duplicates or skips a byte, and a
    /// duplicated byte in the middle of a video is corruption that looks like a
    /// decoder bug.
    #[test]
    fn walking_a_file_in_capped_chunks_covers_it_exactly_once() {
        let total = MAX_RESPONSE_BYTES * 2 + 12345;
        let mut cursor = 0u64;
        let mut seen = 0u64;
        let mut requests = 0;

        while cursor < total {
            let request = parse_range(Some(&format!("bytes={cursor}-")), total);
            let RangeRequest::Partial(range) = request else {
                panic!("bytes={cursor}- on a {total}-byte file should be satisfiable");
            };
            let capped = range.capped();
            assert_eq!(
                capped.start, cursor,
                "a chunk must resume where the last ended"
            );
            assert!(capped.length() <= MAX_RESPONSE_BYTES);

            seen += capped.length();
            cursor = capped.end + 1;
            requests += 1;
        }

        assert_eq!(seen, total, "every byte must be sent exactly once");
        assert_eq!(requests, 3, "and in as few requests as the cap allows");
    }

    #[test]
    fn length_and_content_range_read_the_way_rfc_9110_says() {
        let range = ByteRange { start: 0, end: 99 };
        assert_eq!(range.length(), 100);
        assert_eq!(range.content_range(1000), "bytes 0-99/1000");

        let single = ByteRange { start: 5, end: 5 };
        assert_eq!(
            single.length(),
            1,
            "an inclusive range of one byte is length 1"
        );
    }
}
