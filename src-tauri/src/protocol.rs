//! The `luma://` handler: local bytes, no local paths (§ 66 "File URL
//! exposure", § 67).
//!
//! ## What the renderer is allowed to ask for
//!
//! `<video src="luma://media/m9f3a1c0…">`. Not a path, not a file URL, not a
//! port. The id was minted by [`luma_stream::MediaRegistry`] when the user
//! opened the file, and the registry is the only thing that can turn it back
//! into one. A request naming an id that was never registered resolves to
//! nothing, and there is no way to express "the file next to that one" because
//! there is no path in the request to modify.
//!
//! ## Why the response is not the whole file
//!
//! Tauri's protocol API takes a materialised body — `Response<Cow<'static,
//! [u8]>>`, not a stream — so answering a 40 GB file means allocating 40 GB.
//! Every response is capped at [`MAX_RESPONSE_BYTES`] and says exactly which
//! bytes it carries in `Content-Range`; the element asks for the next chunk from
//! where that one ended. See the constant for why a `206` naming a smaller range
//! than was requested is the correct answer rather than a lie.
//!
//! ## Why the content type is an allowlist
//!
//! `luma://` is an origin the application's own scripts run in. A response whose
//! body is a user's file and whose `Content-Type` is derived from that file's
//! extension is one content-sniffing decision away from being executed: rename a
//! file to `.html`, or find an extension a browser sniffs, and a media element's
//! request becomes a script tag the browser was talked into. So the type comes
//! from a closed table, anything unrecognised is `application/octet-stream`, and
//! every response carries `X-Content-Type-Options: nosniff` so that the
//! table's answer is the one used rather than the first guess of a sniffer.

use std::borrow::Cow;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::OnceLock;

use luma_stream::range::{parse_range, RangeRequest};
use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};
use tokio::sync::Semaphore;

use crate::state::AppState;

const MAX_CONCURRENT_CHUNKS: usize = 16;

fn chunk_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_CHUNKS))
}

pub(crate) fn allowed_cors_origin(origin: Option<&str>) -> Option<&'static str> {
    match origin? {
        "tauri://localhost" => Some("tauri://localhost"),
        "http://tauri.localhost" => Some("http://tauri.localhost"),
        "https://tauri.localhost" => Some("https://tauri.localhost"),
        #[cfg(debug_assertions)]
        "http://localhost:5174" => Some("http://localhost:5174"),
        _ => None,
    }
}

pub(crate) fn open_regular_nofollow(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT prevents transparently following symlinks/junctions.
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        let meta = file.metadata()?;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "reparse points are not allowed",
            ));
        }
    }
    Ok(file)
}

/// The scheme the frontend asks for. Exported to TypeScript in
/// `@luma/platform`; changing it here without changing it there produces a
/// player that shows a black rectangle and logs nothing.
pub const SCHEME: &str = "luma";

/// The host segment some platforms put in front of the path.
///
/// WebKitGTK and WKWebView request `luma://localhost/media/<id>` where Windows'
/// WebView2 requests `http://luma.localhost/media/<id>`; Tauri normalises both
/// to this scheme, and the authority survives on some builds and not others. It
/// is stripped rather than required so that the handler does not depend on which
/// of those a given platform chose.
const LOCALHOST: &str = "localhost";

/// Turn a request into a response. Never panics, never reads a path from input.
///
/// `responder` is a `FnOnce` and is consumed on every path, which is why the
/// refusals below return early rather than setting a variable: exactly one of
/// them runs, and the compiler enforces it.
pub fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let method = request.method().clone();
    if method != Method::GET && method != Method::HEAD {
        responder.respond(
            Response::builder()
                .status(StatusCode::METHOD_NOT_ALLOWED)
                .header(header::ALLOW, "GET, HEAD")
                .header(NOSNIFF_NAME, NOSNIFF_VALUE)
                .header(header::CONTENT_LENGTH, "0")
                .body(Cow::Borrowed(&[][..]))
                .expect("static headers are valid"),
        );
        return;
    }

    let uri = request.uri();
    #[cfg(target_os = "windows")]
    if let Some(host) = uri.host() {
        if !host.eq_ignore_ascii_case(LOCALHOST) && !host.eq_ignore_ascii_case("media") {
            responder.respond(plain(StatusCode::NOT_FOUND, "No such media."));
            return;
        }
    }

    let Some(id) = media_id_from_uri(uri.host(), uri.path()) else {
        responder.respond(plain(StatusCode::NOT_FOUND, "No such media."));
        return;
    };

    let path = {
        let state = context.app_handle().state::<AppState>();
        match state.resolve_media(&id) {
            Ok(path) => path,
            Err(_) => {
                responder.respond(plain(StatusCode::NOT_FOUND, "No such media."));
                return;
            }
        }
    };

    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let raw_origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let cors_origin = match raw_origin {
        None => None,
        Some(origin) => match allowed_cors_origin(Some(origin)) {
            Some(allowed) => Some(allowed),
            None => {
                responder.respond(plain(StatusCode::FORBIDDEN, "Origin not allowed."));
                return;
            }
        },
    };
    let head_only = method == Method::HEAD;

    tauri::async_runtime::spawn(async move {
        let Ok(_permit) = chunk_semaphore().acquire().await else {
            responder.respond(plain(
                StatusCode::SERVICE_UNAVAILABLE,
                "Media server shutting down.",
            ));
            return;
        };
        let response = tauri::async_runtime::spawn_blocking(move || {
            read_chunk_with_options(&path, range_header.as_deref(), head_only, cors_origin)
        })
        .await
        .unwrap_or_else(|_| {
            plain(
                StatusCode::INTERNAL_SERVER_ERROR,
                "That file cannot be read.",
            )
        });
        responder.respond(response);
    });
}

#[cfg(test)]
fn read_chunk(path: &Path, range_header: Option<&str>) -> Response<Cow<'static, [u8]>> {
    read_chunk_with_options(path, range_header, false, None)
}

/// Read the requested bytes, or headers only for HEAD.
fn read_chunk_with_options(
    path: &Path,
    range_header: Option<&str>,
    head_only: bool,
    cors_origin: Option<&'static str>,
) -> Response<Cow<'static, [u8]>> {
    let mut file = match open_regular_nofollow(path) {
        Ok(file) => file,
        Err(_) => return plain(StatusCode::NOT_FOUND, "That file is no longer readable."),
    };

    let metadata = match file.metadata() {
        Ok(metadata) => metadata,
        Err(_) => {
            return plain(
                StatusCode::INTERNAL_SERVER_ERROR,
                "That file cannot be read.",
            )
        }
    };
    if !metadata.is_file() {
        return plain(StatusCode::NOT_FOUND, "That file is no longer readable.");
    }
    let total = metadata.len();

    let request = parse_range(range_header, total);
    if head_only {
        match request {
            RangeRequest::Whole => {
                let mut builder = Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, content_type_for(path))
                    .header(header::CONTENT_LENGTH, total.to_string())
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CACHE_CONTROL, "no-store")
                    .header(NOSNIFF_NAME, NOSNIFF_VALUE);
                if let Some(origin) = cors_origin {
                    builder = builder
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
                        .header(header::VARY, "Origin");
                }
                return builder
                    .body(Cow::Borrowed(&[][..]))
                    .expect("static headers are valid");
            }
            RangeRequest::Partial(range) => {
                let range = range.capped();
                let wanted = range.length();
                let mut builder = Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, content_type_for(path))
                    .header(header::CONTENT_LENGTH, wanted.to_string())
                    .header(header::CONTENT_RANGE, range.content_range(total))
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(header::CACHE_CONTROL, "no-store")
                    .header(NOSNIFF_NAME, NOSNIFF_VALUE);
                if let Some(origin) = cors_origin {
                    builder = builder
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
                        .header(header::VARY, "Origin");
                }
                return builder
                    .body(Cow::Borrowed(&[][..]))
                    .expect("static headers are valid");
            }
            RangeRequest::Unsatisfiable => {}
        }
    }

    if total == 0 && matches!(request, RangeRequest::Whole) {
        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type_for(path))
            .header(header::CONTENT_LENGTH, "0")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store")
            .header(NOSNIFF_NAME, NOSNIFF_VALUE);
        if let Some(origin) = cors_origin {
            builder = builder
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
                .header(header::VARY, "Origin");
        }
        return builder
            .body(Cow::Borrowed(&[][..]))
            .expect("static headers are valid");
    }
    let range = match request {
        RangeRequest::Whole => luma_stream::ByteRange {
            start: 0,
            end: total.saturating_sub(1),
        },
        RangeRequest::Partial(range) => range,
        RangeRequest::Unsatisfiable => {
            let mut builder = Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, "0")
                .header(NOSNIFF_NAME, NOSNIFF_VALUE);
            if let Some(origin) = cors_origin {
                builder = builder
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
                    .header(header::VARY, "Origin");
            }
            return builder
                .body(Cow::Borrowed(&[][..]))
                .expect("a response with no body cannot fail to build");
        }
    };

    let range = range.capped();
    let wanted = range.length();

    if file.seek(SeekFrom::Start(range.start)).is_err() {
        return plain(
            StatusCode::INTERNAL_SERVER_ERROR,
            "That file cannot be read.",
        );
    }

    let mut body = Vec::with_capacity(wanted as usize);
    if file.take(wanted).read_to_end(&mut body).is_err() {
        return plain(
            StatusCode::INTERNAL_SERVER_ERROR,
            "That file cannot be read.",
        );
    }

    if body.len() as u64 != wanted {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .header(NOSNIFF_NAME, NOSNIFF_VALUE)
            .header(header::CONTENT_LENGTH, "0")
            .body(Cow::Borrowed(&[][..]))
            .expect("a response with no body cannot fail to build");
    }

    let partial = matches!(request, RangeRequest::Partial(_)) || range.end + 1 < total;
    let content_type = content_type_for(path);

    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, wanted.to_string())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header(NOSNIFF_NAME, NOSNIFF_VALUE);

    if let Some(origin) = cors_origin {
        builder = builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
            .header(header::VARY, "Origin");
    }

    if partial {
        builder = builder.header(header::CONTENT_RANGE, range.content_range(total));
    }

    builder.body(Cow::Owned(body)).unwrap_or_else(|_| {
        plain(
            StatusCode::INTERNAL_SERVER_ERROR,
            "That file cannot be read.",
        )
    })
}

/// `X-Content-Type-Options`, spelled out because `header::` has no constant.
const NOSNIFF_NAME: &str = "x-content-type-options";
/// The only value the header has.
const NOSNIFF_VALUE: &str = "nosniff";

/// The media type for a file, from a closed table.
///
/// Anything not in the table is `application/octet-stream`, which no browser
/// executes and no browser sniffs past. `.html`, `.svg`, `.xml` and everything
/// else that can carry script are therefore *served as bytes*, which is the
/// whole point: the table is not a convenience, it is the boundary between "a
/// file the user happens to have" and "a document in the application's origin".
///
/// The list is limited to what a `<video>`, `<audio>`, or `<img>` element is
/// given (strictly non-scriptable raster image types only; `.svg` stays
/// `application/octet-stream`). Subtitles arrive over IPC, not over this scheme.
pub fn content_type_for(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    match extension.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "ts" | "m2ts" | "mts" => "video/mp2t",
        "mpg" | "mpeg" | "vob" => "video/mpeg",
        "ogv" => "video/ogg",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
        "asf" => "video/x-ms-asf",
        "flv" => "video/x-flv",
        "3gp" => "video/3gpp",
        "mp3" => "audio/mpeg",
        "m4a" | "m4b" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "wma" => "audio/x-ms-wma",
        "aif" | "aiff" => "audio/aiff",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

/// The media id in a request, or `None` if the request is not shaped like one.
///
/// Both `luma://media/<id>` and `luma://localhost/media/<id>` are accepted; the
/// host is only treated as a path segment when it is not the placeholder a
/// WebView adds.
///
/// The id is checked against a closed alphabet rather than percent-decoded.
/// Decoding would be the reflex, and it is the wrong move: an id never contains
/// anything needing escape — it is `m` followed by hex, minted by the registry —
/// so a request containing `%` is not an id with an encoding, it is someone
/// trying `%2e%2e%2f` and hoping the handler decodes before it validates. Not
/// decoding removes the question.
fn media_id_from_uri(host: Option<&str>, path: &str) -> Option<String> {
    let mut segments: Vec<&str> = Vec::new();
    if let Some(host) = host {
        if !host.is_empty() && !host.eq_ignore_ascii_case(LOCALHOST) {
            segments.push(host);
        }
    }
    segments.extend(path.split('/').filter(|segment| !segment.is_empty()));

    match segments.as_slice() {
        ["media", id] if is_well_formed_id(id) => Some((*id).to_string()),
        _ => None,
    }
}

/// Whether a string can be an id the registry minted.
///
/// The alphabet is the one [`luma_stream::MediaRegistry`] produces: `m`, then
/// lowercase hex, then the eight-hex-digit counter. Length is bounded as well as
/// the alphabet, so a request cannot send a megabyte of hex to be hashed.
pub(crate) fn is_well_formed_id(id: &str) -> bool {
    const MAX_ID_CHARS: usize = 64;
    id.len() >= 2
        && id.len() <= MAX_ID_CHARS
        && id.starts_with('m')
        && id[1..]
            .chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// A small text response, for refusals.
fn plain(status: StatusCode, message: &'static str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(NOSNIFF_NAME, NOSNIFF_VALUE)
        .header(header::CONTENT_LENGTH, message.len().to_string())
        .body(Cow::Borrowed(message.as_bytes()))
        .expect("a static message cannot fail to build a response")
}

#[cfg(test)]
mod tests {
    use super::*;
    use luma_stream::range::MAX_RESPONSE_BYTES;
    use std::path::PathBuf;

    fn id(uri_host: Option<&str>, path: &str) -> Option<String> {
        media_id_from_uri(uri_host, path)
    }

    #[test]
    fn a_bare_scheme_url_yields_the_id() {
        // `luma://media/abc` arrives with `media` as the authority.
        assert_eq!(
            id(Some("media"), "/m1a2b3c4d5e6f70800000001"),
            Some("m1a2b3c4d5e6f70800000001".into())
        );
    }

    #[test]
    fn the_localhost_placeholder_is_not_part_of_the_path() {
        assert_eq!(
            id(Some("localhost"), "/media/m1a2b3c4d5e6f70800000001"),
            Some("m1a2b3c4d5e6f70800000001".into())
        );
        assert_eq!(
            id(Some("LOCALHOST"), "/media/m1a2b3c4d5e6f70800000001"),
            Some("m1a2b3c4d5e6f70800000001".into())
        );
    }

    /// The attempts this function exists to refuse. Each is a real shape an
    /// attacker would try against a handler that decoded or joined before it
    /// validated.
    #[test]
    fn traversal_attempts_yield_nothing() {
        for (host, path) in [
            (Some("media"), "/../../etc/passwd"),
            (
                Some("media"),
                "/m1a2b3c4d5e6f70800000001/../../../../etc/passwd",
            ),
            (Some("media"), "/media/%2e%2e%2f%2e%2e%2fetc%2fpasswd"),
            (None, "/media/..%2f..%2fetc%2fpasswd"),
            (Some("media"), "/m1a2b3c4d5e6f70800000001/extra"),
        ] {
            assert_eq!(id(host, path), None, "{host:?} {path:?} must not resolve");
        }
    }

    #[test]
    fn percent_encoding_is_not_decoded() {
        // A `%` cannot appear in an id, so a request containing one is refused
        // rather than decoded into something that could.
        assert_eq!(id(Some("media"), "/media/m%31a2b3c4d5e6f70800000001"), None);
    }

    #[test]
    fn an_id_outside_the_alphabet_is_refused() {
        for candidate in [
            "mZZZZ",               // not hex
            "m",                   // too short to be minted
            "x1a2b3c4d5e6f708",    // wrong prefix
            "m1A2B3C4D",           // uppercase is not what the registry produces
            "m1a2b3c4d5e6f708-01", // a separator
            "",
        ] {
            assert!(
                !is_well_formed_id(candidate),
                "{candidate:?} must be refused"
            );
        }
    }

    #[test]
    fn an_over_long_id_is_refused_without_being_hashed() {
        let enormous = format!("m{}", "a".repeat(10_000));
        assert!(!is_well_formed_id(&enormous));
    }

    #[test]
    fn a_realistic_id_is_accepted() {
        // The shape `MediaRegistry::mint` produces: `m`, 16 hex, 8 hex.
        assert!(is_well_formed_id("m9f3a1c04b7e2d8812345678"));
    }

    /// The table's reason for existing. A user's file must never be served as
    /// something a browser will execute, whatever it is named.
    #[test]
    fn nothing_executable_is_ever_a_content_type() {
        for name in [
            "movie.html",
            "movie.svg",
            "movie.xml",
            "movie.js",
            "movie.m3u8",
            "movie.vtt",
            "movie",
            "movie.MP4.html",
        ] {
            let content_type = content_type_for(&PathBuf::from(name));
            assert_eq!(
                content_type, "application/octet-stream",
                "{name} must not be served as something a browser acts on"
            );
        }
    }

    #[test]
    fn media_types_are_recognised_case_insensitively() {
        assert_eq!(content_type_for(&PathBuf::from("a.MP4")), "video/mp4");
        assert_eq!(
            content_type_for(&PathBuf::from("a.MkV")),
            "video/x-matroska"
        );
        assert_eq!(content_type_for(&PathBuf::from("a.WMV")), "video/x-ms-wmv");
        assert_eq!(content_type_for(&PathBuf::from("a.asf")), "video/x-ms-asf");
        assert_eq!(content_type_for(&PathBuf::from("a.flv")), "video/x-flv");
        assert_eq!(content_type_for(&PathBuf::from("a.mpeg")), "video/mpeg");
        assert_eq!(content_type_for(&PathBuf::from("a.WMA")), "audio/x-ms-wma");
        assert_eq!(content_type_for(&PathBuf::from("a.MP3")), "audio/mpeg");
        assert_eq!(content_type_for(&PathBuf::from("a.PNG")), "image/png");
        assert_eq!(content_type_for(&PathBuf::from("a.JpEg")), "image/jpeg");
        assert_eq!(content_type_for(&PathBuf::from("a.webp")), "image/webp");
        assert_eq!(content_type_for(&PathBuf::from("a.GIF")), "image/gif");
        assert_eq!(content_type_for(&PathBuf::from("a.avif")), "image/avif");
        assert_eq!(content_type_for(&PathBuf::from("a.bmp")), "image/bmp");
    }

    /// A dot in a directory is not an extension — the same rule the redactor
    /// follows, and for the same reason.
    #[test]
    fn an_extensionless_path_is_octet_stream() {
        assert_eq!(
            content_type_for(&PathBuf::from("/media/archive.2024/movie")),
            "application/octet-stream"
        );
    }

    /// A no-range request on a small file is a plain `200` with the whole thing.
    #[test]
    fn a_small_file_with_no_range_is_served_whole() {
        let dir = std::env::temp_dir().join(format!("luma-proto-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tiny.mp4");
        std::fs::write(&file, b"0123456789").unwrap();

        let response = read_chunk(&file, None);
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body().as_ref(), b"0123456789");
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "video/mp4"
        );
        assert_eq!(
            response.headers().get(NOSNIFF_NAME).unwrap(),
            NOSNIFF_VALUE,
            "every response carries nosniff"
        );
    }

    #[test]
    fn empty_files_and_whole_file_range_requests_have_consistent_lengths() {
        let file = std::env::temp_dir().join(format!("luma-range-{}.mp4", std::process::id()));
        std::fs::write(&file, b"").unwrap();
        let empty = read_chunk(&file, None);
        assert_eq!(empty.status(), StatusCode::OK);
        assert!(empty.body().is_empty());
        assert_eq!(
            read_chunk(&file, Some("bytes=0-")).status(),
            StatusCode::RANGE_NOT_SATISFIABLE
        );
        std::fs::write(&file, b"abc").unwrap();
        let full = read_chunk(&file, Some("bytes=0-"));
        assert_eq!(full.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(full.headers()[header::CONTENT_RANGE], "bytes 0-2/3");
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_range_request_is_a_partial_response_with_content_range() {
        let dir = std::env::temp_dir().join(format!("luma-proto-r-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tiny.mp4");
        std::fs::write(&file, b"0123456789").unwrap();

        let response = read_chunk(&file, Some("bytes=2-5"));
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body().as_ref(), b"2345");
        assert_eq!(
            response.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 2-5/10"
        );
    }

    /// Past the end is a 416 with the length, which is what makes a media
    /// element re-read the size and carry on rather than giving up.
    #[test]
    fn a_range_past_the_end_is_refused_with_the_length() {
        let dir = std::env::temp_dir().join(format!("luma-proto-u-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tiny.mp4");
        std::fs::write(&file, b"0123456789").unwrap();

        let response = read_chunk(&file, Some("bytes=100-"));
        assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            response.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes */10"
        );
        assert!(response.body().is_empty());
    }

    #[test]
    fn a_missing_file_is_not_found_rather_than_an_error() {
        let response = read_chunk(Path::new("/nonexistent/luma/movie.mkv"), None);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    /// The cap, end to end: `bytes=0-` on a file larger than one response must
    /// produce a partial response that stops at the cap and names the true total.
    #[test]
    fn a_large_file_is_cut_to_one_response() {
        let file_path =
            std::env::temp_dir().join(format!("luma-proto-large-{}.mkv", std::process::id()));
        let path = file_path.as_path();
        // Written sparsely so the test does not create a real 8 MiB file.
        let file = std::fs::File::create(path).unwrap();
        file.set_len(MAX_RESPONSE_BYTES * 3).unwrap();
        drop(file);

        let response = read_chunk(path, Some("bytes=0-"));
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body().len() as u64, MAX_RESPONSE_BYTES);
        assert_eq!(
            response
                .headers()
                .get(header::CONTENT_RANGE)
                .unwrap()
                .to_str()
                .unwrap(),
            format!(
                "bytes 0-{}/{}",
                MAX_RESPONSE_BYTES - 1,
                MAX_RESPONSE_BYTES * 3
            )
        );

        let _ = std::fs::remove_file(path);
    }
}
