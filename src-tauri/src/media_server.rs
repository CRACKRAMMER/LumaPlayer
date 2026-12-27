//! Authenticated loopback HTTP/1.1 Range streaming server for desktop media.
//!
//! ## Why this exists alongside `luma://`
//!
//! Tauri's custom URI scheme API (`register_asynchronous_uri_scheme_protocol`)
//! requires a fully materialised `Vec<u8>` response body, which forces
//! [`crate::protocol`] to cap each response at `8 MiB` and return `206` even to
//! non-`Range` requests on larger files. On Linux WebKitGTK + GStreamer
//! (`webkitwebsrc` / `qtdemux`), truncating an initial whole-file request causes
//! standard MP4 files whose `moov` atom sits at the end of the file to fail
//! outright with `MEDIA_ERR_SRC_NOT_SUPPORTED`, and forces repeated multi-MB
//! memory allocations across the GTK main loop while seeking.
//!
//! Serving registered media over an ephemeral `127.0.0.1:0` TCP listener lets
//! the backend stream directly from disk in 256 KiB chunks with bounded
//! HTTP/1.1 Keep-Alive and strict RFC 9110 `200`/`206`/`416` byte-range
//! semantics — zero 8 MiB truncation, constant RAM even for multi-gigabyte 4K
//! files, and instant scrubbing on WebKitGTK, WKWebView, and WebView2.
//!
//! ## Security boundary
//!
//! - Bound exclusively to `127.0.0.1:0` (IPv4 loopback, OS-assigned port).
//! - Every request must present a per-media-id HMAC-SHA256 token derived from a
//!   256-bit OS-CSPRNG session key (`?t=…`), verified in constant time — leaking
//!   one media URL cannot grant access to any other registered media id.
//! - `Host` header is strictly verified against `127.0.0.1:<port>` (defense in
//!   depth against DNS rebinding).
//! - Duplicate `Host`/`Origin`/`Range` headers, malformed request lines, and
//!   unexpected request bodies are rejected with `400 Bad Request`.
//! - Requests with a browser `Origin` header outside Luma's allowlist are
//!   rejected with `403 Forbidden`.
//! - Pre-auth connections and active streaming permits are bounded separately,
//!   with write timeouts per chunk so slow/stalled peers cannot exhaust permits.
//! - Files are opened on a blocking pool via `O_NOFOLLOW` + regular-file check.

use std::io::SeekFrom;
use std::net::TcpListener as StdTcpListener;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use hmac::{Hmac, Mac};
use luma_stream::range::{parse_range, RangeRequest};
use luma_stream::MediaRegistry;
use sha2::Sha256;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

use crate::protocol::{
    allowed_cors_origin, content_type_for, is_well_formed_id, open_regular_nofollow,
};

const MAX_CONCURRENT_CONNS: usize = 128;
const MAX_CONCURRENT_STREAMS: usize = 64;
const MAX_KEEPALIVE_REQUESTS: usize = 64;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(5);
const KEEPALIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(15);
const STREAM_WRITE_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_CHUNK_BYTES: usize = 256 * 1024;

/// Running loopback media server handle owned by [`crate::state::AppState`].
#[derive(Clone)]
pub struct MediaServerHandle {
    port: u16,
    secret_key: Arc<[u8; 32]>,
    shutdown: watch::Sender<bool>,
}

impl MediaServerHandle {
    /// Start the loopback HTTP Range server backed by `registry`.
    ///
    /// Binds synchronously to `127.0.0.1:0` so the assigned port is immediately
    /// available before the WebView opens any media, then accepts connections on
    /// Tauri's async runtime.
    pub fn start(registry: Arc<RwLock<MediaRegistry>>) -> std::io::Result<Self> {
        let std_listener = StdTcpListener::bind(("127.0.0.1", 0))?;
        std_listener.set_nonblocking(true)?;
        let port = std_listener.local_addr()?.port();
        let secret_key = Arc::new(generate_session_key()?);
        let (shutdown, mut shutdown_rx) = watch::channel(false);

        let key_for_server = Arc::clone(&secret_key);
        let conn_permits = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNS));
        let stream_permits = Arc::new(Semaphore::new(MAX_CONCURRENT_STREAMS));

        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                return;
            };
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        let Ok((stream, _peer)) = accepted else {
                            continue;
                        };
                        let Ok(conn_permit) = Arc::clone(&conn_permits).try_acquire_owned() else {
                            drop(stream);
                            continue;
                        };
                        let reg = Arc::clone(&registry);
                        let key = Arc::clone(&key_for_server);
                        let s_permits = Arc::clone(&stream_permits);
                        tauri::async_runtime::spawn(async move {
                            let _conn_permit = conn_permit;
                            let _ = handle_connection(stream, port, reg, key, s_permits).await;
                        });
                    }
                }
            }
        });

        Ok(Self {
            port,
            secret_key,
            shutdown,
        })
    }

    /// Build the authenticated loopback streaming URL for an opaque media id,
    /// using a token bound specifically to `id`.
    pub fn url_for(&self, id: &str) -> String {
        let token = derive_media_token(&self.secret_key, id);
        format!("http://127.0.0.1:{}/media/{id}?t={token}", self.port)
    }

    /// Signal the accept loop to stop when the application exits.
    pub fn stop(&self) {
        let _ = self.shutdown.send(true);
    }
}

fn generate_session_key() -> std::io::Result<[u8; 32]> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|err| {
        std::io::Error::other(format!(
            "failed to obtain OS entropy for media server key: {err}"
        ))
    })?;
    Ok(bytes)
}

fn media_mac(key: &[u8; 32], id: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts a 32-byte key");
    mac.update(id.as_bytes());
    mac
}

fn derive_media_token(key: &[u8; 32], id: &str) -> String {
    hex::encode(media_mac(key, id).finalize().into_bytes())
}

fn verify_media_token(key: &[u8; 32], id: &str, token: &str) -> bool {
    let mut tag = [0; 32];
    hex::decode_to_slice(token, &mut tag).is_ok() && media_mac(key, id).verify_slice(&tag).is_ok()
}

struct ParsedRequest {
    method: String,
    target: String,
    host: Option<String>,
    range: Option<String>,
    origin: Option<String>,
    keep_alive: bool,
}

async fn read_request(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    timeout: Duration,
) -> std::io::Result<Option<ParsedRequest>> {
    let mut chunk = [0u8; 1024];
    let mut search_from = 0usize;

    let header_end = tokio::time::timeout(timeout, async {
        loop {
            if let Some(pos) = find_header_end_from(buf, search_from) {
                return Ok::<Option<usize>, std::io::Error>(Some(pos));
            }
            search_from = buf.len().saturating_sub(3);
            if buf.len() >= MAX_HEADER_BYTES {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "request headers too large",
                ));
            }
            let room = (MAX_HEADER_BYTES - buf.len()).min(chunk.len());
            let n = stream.read(&mut chunk[..room]).await?;
            if n == 0 {
                if buf.is_empty() {
                    return Ok(None);
                }
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "truncated headers",
                ));
            }
            buf.extend_from_slice(&chunk[..n]);
        }
    })
    .await
    .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "header read timed out"))??;

    let Some(header_end) = header_end else {
        return Ok(None);
    };

    let header_bytes = &buf[..header_end];
    let header_text = std::str::from_utf8(header_bytes)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "non-utf8 headers"))?;

    let mut lines = header_text.split("\r\n");
    let Some(request_line) = lines.next() else {
        return Ok(None);
    };
    if request_line.contains('\r') || request_line.contains('\n') {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "bare CR/LF in request line",
        ));
    }
    let mut parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "malformed request line",
        ));
    };
    if method.is_empty() || target.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "empty request token",
        ));
    }
    let is_http_1_1 = match version {
        "HTTP/1.1" => true,
        "HTTP/1.0" => false,
        _ => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "unsupported HTTP version",
            ));
        }
    };

    let mut host: Option<String> = None;
    let mut range: Option<String> = None;
    let mut origin: Option<String> = None;
    let mut connection_close = false;
    let mut connection_keep_alive = false;

    for line in lines {
        if line.is_empty() {
            break;
        }
        if line.contains('\r') || line.contains('\n') {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "bare CR/LF in header",
            ));
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "malformed header line",
            ));
        };
        if name.is_empty() || name.bytes().any(|b| b.is_ascii_whitespace()) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "invalid header name",
            ));
        }
        let value = value.trim();
        if name.eq_ignore_ascii_case("host") {
            if host.is_some() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "duplicate Host header",
                ));
            }
            host = Some(value.to_string());
        } else if name.eq_ignore_ascii_case("range") {
            if range.is_some() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "duplicate Range header",
                ));
            }
            range = Some(value.to_string());
        } else if name.eq_ignore_ascii_case("origin") {
            if origin.is_some() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "duplicate Origin header",
                ));
            }
            origin = Some(value.to_string());
        } else if name.eq_ignore_ascii_case("content-length") {
            if value != "0" {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "unexpected request body",
                ));
            }
        } else if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "transfer-encoding not allowed",
            ));
        } else if name.eq_ignore_ascii_case("connection") {
            for token in value.split(',').map(str::trim) {
                if token.eq_ignore_ascii_case("close") {
                    connection_close = true;
                } else if token.eq_ignore_ascii_case("keep-alive") {
                    connection_keep_alive = true;
                }
            }
        }
    }

    let method = method.to_string();
    let target = target.to_string();
    let consumed = header_end + 4;
    buf.drain(..consumed);
    // Reject unexpected pipelined/body bytes on keep-alive to keep framing strict.
    let keep_alive = if !buf.is_empty() {
        false
    } else if is_http_1_1 {
        !connection_close
    } else {
        connection_keep_alive && !connection_close
    };

    Ok(Some(ParsedRequest {
        method,
        target,
        host,
        range,
        origin,
        keep_alive,
    }))
}

fn find_header_end_from(buf: &[u8], start: usize) -> Option<usize> {
    if buf.len() < start + 4 {
        return None;
    }
    buf[start..]
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|offset| start + offset)
}

fn is_valid_loopback_host(host: Option<&str>, port: u16) -> bool {
    let Some(host) = host else {
        return false;
    };
    let expected_ip = format!("127.0.0.1:{port}");
    host.eq_ignore_ascii_case(&expected_ip) || host == "127.0.0.1"
}

fn parse_target(target: &str) -> Option<(&str, &str)> {
    let (path, query) = target.split_once('?')?;
    let id = path.strip_prefix("/media/")?;
    if !is_well_formed_id(id) {
        return None;
    }
    let mut token = None;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "t" {
                if token.is_some() {
                    return None;
                }
                token = Some(v);
            }
        }
    }
    let token = token?;
    Some((id, token))
}

async fn write_all_timed(stream: &mut TcpStream, data: &[u8]) -> std::io::Result<()> {
    tokio::time::timeout(STREAM_WRITE_TIMEOUT, stream.write_all(data))
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "stream write timed out"))?
}

async fn write_simple(
    stream: &mut TcpStream,
    status_line: &str,
    extra_headers: &str,
    body: &[u8],
    keep_alive: bool,
) -> std::io::Result<()> {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let head = format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Cache-Control: private, no-store\r\n\
         Connection: {conn}\r\n\
         {extra_headers}\r\n",
        body.len()
    );
    write_all_timed(stream, head.as_bytes()).await?;
    if !body.is_empty() {
        write_all_timed(stream, body).await?;
    }
    tokio::time::timeout(STREAM_WRITE_TIMEOUT, stream.flush())
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "flush timed out"))?
}

fn cors_headers(origin: Option<&str>) -> Result<String, ()> {
    match origin {
        None => Ok(String::new()),
        Some(raw) => match allowed_cors_origin(Some(raw)) {
            Some(allowed) => Ok(format!(
                "Access-Control-Allow-Origin: {allowed}\r\n\
                 Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
                 Access-Control-Allow-Headers: Range\r\n\
                 Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
                 Vary: Origin\r\n"
            )),
            None => Err(()),
        },
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    port: u16,
    registry: Arc<RwLock<MediaRegistry>>,
    secret_key: Arc<[u8; 32]>,
    stream_permits: Arc<Semaphore>,
) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let mut read_buf = Vec::with_capacity(1024);

    for req_index in 0..MAX_KEEPALIVE_REQUESTS {
        let timeout = if req_index == 0 {
            HEADER_READ_TIMEOUT
        } else {
            KEEPALIVE_IDLE_TIMEOUT
        };
        let parsed = match read_request(&mut stream, &mut read_buf, timeout).await {
            Ok(Some(req)) => req,
            Ok(None) => return Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::TimedOut && req_index > 0 => {
                return Ok(());
            }
            Err(_) => {
                let _ =
                    write_simple(&mut stream, "400 Bad Request", "", b"Bad request.", false).await;
                return Ok(());
            }
        };

        if !is_valid_loopback_host(parsed.host.as_deref(), port) {
            let _ = write_simple(&mut stream, "400 Bad Request", "", b"Invalid Host.", false).await;
            return Ok(());
        }

        let cors = match cors_headers(parsed.origin.as_deref()) {
            Ok(headers) => headers,
            Err(()) => {
                let _ = write_simple(
                    &mut stream,
                    "403 Forbidden",
                    "",
                    b"Origin not allowed.",
                    false,
                )
                .await;
                return Ok(());
            }
        };

        let Some((id, provided_token)) = parse_target(&parsed.target) else {
            let _ = write_simple(
                &mut stream,
                "404 Not Found",
                &cors,
                b"No such media.",
                false,
            )
            .await;
            return Ok(());
        };

        if !verify_media_token(&secret_key, id, provided_token) {
            let _ =
                write_simple(&mut stream, "403 Forbidden", &cors, b"Unauthorized.", false).await;
            return Ok(());
        }

        let can_keep_alive = parsed.keep_alive && req_index + 1 < MAX_KEEPALIVE_REQUESTS;
        let conn_header = if can_keep_alive {
            "keep-alive"
        } else {
            "close"
        };

        if parsed.method == "OPTIONS" {
            let head = format!(
                "HTTP/1.1 204 No Content\r\n\
                 Content-Length: 0\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Connection: {conn_header}\r\n\
                 {cors}\r\n"
            );
            write_all_timed(&mut stream, head.as_bytes()).await?;
            stream.flush().await?;
            if !can_keep_alive {
                return Ok(());
            }
            continue;
        }

        let head_only = match parsed.method.as_str() {
            "GET" => false,
            "HEAD" => true,
            _ => {
                let _ = write_simple(
                    &mut stream,
                    "405 Method Not Allowed",
                    &format!("Allow: GET, HEAD, OPTIONS\r\n{cors}"),
                    b"Method not allowed.",
                    false,
                )
                .await;
                return Ok(());
            }
        };

        let resolved_path: Result<Option<PathBuf>, ()> = match registry.read() {
            Ok(guard) => Ok(guard.resolve(id).map(|entry| entry.path.clone())),
            Err(_) => Err(()),
        };
        let path: PathBuf = match resolved_path {
            Ok(Some(path)) => path,
            Ok(None) => {
                write_simple(
                    &mut stream,
                    "404 Not Found",
                    &cors,
                    b"No such media.",
                    can_keep_alive,
                )
                .await?;
                if !can_keep_alive {
                    return Ok(());
                }
                continue;
            }
            Err(()) => {
                let _ = write_simple(
                    &mut stream,
                    "503 Service Unavailable",
                    &cors,
                    b"Registry unavailable.",
                    false,
                )
                .await;
                return Ok(());
            }
        };

        let Ok(stream_permit) = Arc::clone(&stream_permits).try_acquire_owned() else {
            let _ = write_simple(
                &mut stream,
                "503 Service Unavailable",
                &cors,
                b"Too many concurrent streams.",
                false,
            )
            .await;
            return Ok(());
        };

        let open_path = path.clone();
        let opened =
            tokio::task::spawn_blocking(move || -> std::io::Result<(std::fs::File, u64)> {
                let file = open_regular_nofollow(&open_path)?;
                let meta = file.metadata()?;
                if !meta.is_file() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "not a regular file",
                    ));
                }
                Ok((file, meta.len()))
            })
            .await;

        let (std_file, total) = match opened {
            Ok(Ok(pair)) => pair,
            _ => {
                drop(stream_permit);
                write_simple(
                    &mut stream,
                    "404 Not Found",
                    &cors,
                    b"That file is no longer readable.",
                    can_keep_alive,
                )
                .await?;
                if !can_keep_alive {
                    return Ok(());
                }
                continue;
            }
        };

        let content_type = content_type_for(&path);
        let range_req = parse_range(parsed.range.as_deref(), total);

        let completed = match range_req {
            RangeRequest::Unsatisfiable => {
                let head = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{total}\r\n\
                     Accept-Ranges: bytes\r\n\
                     Content-Length: 0\r\n\
                     X-Content-Type-Options: nosniff\r\n\
                     Cache-Control: private, no-store\r\n\
                     Connection: {conn_header}\r\n\
                     {cors}\r\n"
                );
                write_all_timed(&mut stream, head.as_bytes()).await?;
                stream.flush().await?;
                true
            }
            RangeRequest::Whole => {
                let head = format!(
                    "HTTP/1.1 200 OK\r\n\
                     Content-Type: {content_type}\r\n\
                     Content-Length: {total}\r\n\
                     Accept-Ranges: bytes\r\n\
                     X-Content-Type-Options: nosniff\r\n\
                     Cache-Control: private, no-store\r\n\
                     Connection: {conn_header}\r\n\
                     {cors}\r\n"
                );
                write_all_timed(&mut stream, head.as_bytes()).await?;
                if head_only || total == 0 {
                    stream.flush().await?;
                    true
                } else {
                    let mut file = tokio::fs::File::from_std(std_file);
                    stream_bytes(&mut file, &mut stream, total).await?
                }
            }
            RangeRequest::Partial(range) => {
                let wanted = range.length();
                let content_range = range.content_range(total);
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\n\
                     Content-Type: {content_type}\r\n\
                     Content-Length: {wanted}\r\n\
                     Content-Range: {content_range}\r\n\
                     Accept-Ranges: bytes\r\n\
                     X-Content-Type-Options: nosniff\r\n\
                     Cache-Control: private, no-store\r\n\
                     Connection: {conn_header}\r\n\
                     {cors}\r\n"
                );
                write_all_timed(&mut stream, head.as_bytes()).await?;
                if head_only || wanted == 0 {
                    stream.flush().await?;
                    true
                } else {
                    let mut file = tokio::fs::File::from_std(std_file);
                    file.seek(SeekFrom::Start(range.start)).await?;
                    stream_bytes(&mut file, &mut stream, wanted).await?
                }
            }
        };

        drop(stream_permit);
        if !can_keep_alive || !completed {
            return Ok(());
        }
    }

    Ok(())
}

/// Streams `remaining` bytes from `file` to `stream`. Returns `Ok(true)` if the
/// exact promised byte count was written, or `Ok(false)` on premature file EOF
/// (telling the caller to close the connection instead of reusing it).
async fn stream_bytes(
    file: &mut tokio::fs::File,
    stream: &mut TcpStream,
    mut remaining: u64,
) -> std::io::Result<bool> {
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let to_read = remaining.min(buf.len() as u64) as usize;
        let n = file.read(&mut buf[..to_read]).await?;
        if n == 0 {
            return Ok(false);
        }
        write_all_timed(stream, &buf[..n]).await?;
        remaining -= n as u64;
    }
    tokio::time::timeout(STREAM_WRITE_TIMEOUT, stream.flush())
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "flush timed out"))??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn send_raw(port: u16, request: &str) -> Vec<u8> {
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        client.write_all(request.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        client.read_to_end(&mut out).await.unwrap();
        out
    }

    fn split_response(raw: &[u8]) -> (String, &[u8]) {
        let idx = find_header_end_from(raw, 0).expect("valid HTTP response headers");
        let head = String::from_utf8_lossy(&raw[..idx]).into_owned();
        (head, &raw[idx + 4..])
    }

    #[test]
    fn media_tokens_are_session_and_id_specific() {
        let key = [7; 32];
        let token = derive_media_token(&key, "one");
        assert_eq!(token.len(), 64);
        assert!(verify_media_token(&key, "one", &token));
        assert!(!verify_media_token(&key, "two", &token));
        assert!(!verify_media_token(&[8; 32], "one", &token));
        assert!(!verify_media_token(&key, "one", &token[..62]));
        assert!(!verify_media_token(&key, "one", &"z".repeat(64)));
    }

    #[test]
    fn streams_ranges_enforces_per_id_hmac_host_headers_and_keep_alive() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let dir = std::env::temp_dir().join(format!(
                "luma-media-server-test-{}",
                std::process::id()
            ));
            let _ = std::fs::create_dir_all(&dir);
            let file_path = dir.join("clip.mp4");
            let other_path = dir.join("other.mp4");
            let payload: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
            std::fs::write(&file_path, &payload).unwrap();
            std::fs::write(&other_path, b"other-video").unwrap();

            let registry = Arc::new(RwLock::new(MediaRegistry::new()));
            let (media_id, other_id) = {
                let mut guard = registry.write().unwrap();
                guard.grant_file(&file_path).unwrap();
                guard.grant_file(&other_path).unwrap();
                (
                    guard.register(&file_path).unwrap(),
                    guard.register(&other_path).unwrap(),
                )
            };

            let std_listener = StdTcpListener::bind(("127.0.0.1", 0)).unwrap();
            std_listener.set_nonblocking(true).unwrap();
            let port = std_listener.local_addr().unwrap().port();
            let secret_key = Arc::new(generate_session_key().unwrap());
            let token = derive_media_token(&secret_key, &media_id);
            let listener = TcpListener::from_std(std_listener).unwrap();
            let stream_permits = Arc::new(Semaphore::new(MAX_CONCURRENT_STREAMS));

            let reg_clone = Arc::clone(&registry);
            let key_clone = Arc::clone(&secret_key);
            let perm_clone = Arc::clone(&stream_permits);
            let server_task = tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    let r = Arc::clone(&reg_clone);
                    let k = Arc::clone(&key_clone);
                    let p = Arc::clone(&perm_clone);
                    tokio::spawn(async move {
                        let _ = handle_connection(stream, port, r, k, p).await;
                    });
                }
            });

            // 1. Whole-file GET returns 200 OK with full payload.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{media_id}?t={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, body) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 200 OK"), "{head}");
            assert!(head.contains("Content-Type: video/mp4"), "{head}");
            assert!(head.contains("Content-Length: 300000"), "{head}");
            assert_eq!(body, payload.as_slice());

            // 2. Partial Range GET returns 206 with exact slice.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{media_id}?t={token} HTTP/1.1\r\n\
                     Host: 127.0.0.1:{port}\r\n\
                     Range: bytes=150000-199999\r\n\
                     Connection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, body) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 206 Partial Content"), "{head}");
            assert!(
                head.contains("Content-Range: bytes 150000-199999/300000"),
                "{head}"
            );
            assert_eq!(body, &payload[150_000..200_000]);

            // 3. Per-ID HMAC isolation: token for media_id is rejected on other_id.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{other_id}?t={token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, _) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 403"), "{head}");

            // 4. DNS rebinding / invalid Host rejected with 400.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{media_id}?t={token} HTTP/1.1\r\nHost: evil.example:{port}\r\nConnection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, _) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 400"), "{head}");

            // 5. Duplicate Origin header rejected with 400.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{media_id}?t={token} HTTP/1.1\r\n\
                     Host: 127.0.0.1:{port}\r\n\
                     Origin: tauri://localhost\r\n\
                     Origin: https://evil.example\r\n\
                     Connection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, _) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 400"), "{head}");

            // 6. Disallowed Origin returns 403 Forbidden.
            let raw = send_raw(
                port,
                &format!(
                    "GET /media/{media_id}?t={token} HTTP/1.1\r\n\
                     Host: 127.0.0.1:{port}\r\n\
                     Origin: https://evil.example\r\n\
                     Connection: close\r\n\r\n"
                ),
            )
            .await;
            let (head, _) = split_response(&raw);
            assert!(head.starts_with("HTTP/1.1 403"), "{head}");

            // 7. Allowed Origin includes Access-Control-Expose-Headers & Keep-Alive works.
            let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let req1 = format!(
                "HEAD /media/{media_id}?t={token} HTTP/1.1\r\n\
                 Host: 127.0.0.1:{port}\r\n\
                 Origin: tauri://localhost\r\n\r\n"
            );
            client.write_all(req1.as_bytes()).await.unwrap();
            let mut resp1 = vec![0u8; 4096];
            let n1 = client.read(&mut resp1).await.unwrap();
            let head1 = String::from_utf8_lossy(&resp1[..n1]);
            assert!(head1.starts_with("HTTP/1.1 200 OK"), "{head1}");
            assert!(head1.contains("Connection: keep-alive"), "{head1}");
            assert!(
                head1.contains("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges"),
                "{head1}"
            );

            // Reuse the same TCP socket for a second request!
            let req2 = format!(
                "GET /media/{media_id}?t={token} HTTP/1.1\r\n\
                 Host: 127.0.0.1:{port}\r\n\
                 Range: bytes=0-9\r\n\
                 Connection: close\r\n\r\n"
            );
            client.write_all(req2.as_bytes()).await.unwrap();
            let mut resp2 = Vec::new();
            client.read_to_end(&mut resp2).await.unwrap();
            let (head2, body2) = split_response(&resp2);
            assert!(head2.starts_with("HTTP/1.1 206 Partial Content"), "{head2}");
            assert_eq!(body2, &payload[0..10]);

            server_task.abort();
            let _ = std::fs::remove_dir_all(&dir);
        });
    }
}
