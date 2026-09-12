//! Getting local bytes into a WebView without telling it where they came from.
//!
//! Two pieces, and they are separable on purpose so each can be tested without
//! the other:
//!
//! - [`registry::MediaRegistry`] turns a canonical path into an opaque id and
//!   back, refusing anything outside a granted root. The renderer holds ids.
//! - [`range::parse_range`] answers the byte-range question a media element asks
//!   on every seek, and is the only place a string from the renderer becomes a
//!   number that indexes into a file.
//!
//! Neither knows what a Tauri command is. The wiring that exposes them over a
//! custom URI scheme lives in `luma-desktop`, which is a few dozen lines precisely
//! because the decisions are here.
//!
//! ## Why not a loopback HTTP server
//!
//! § 66 lists "localhost streaming server" among the desktop risks, and the
//! usual desktop-player answer to "how does the WebView read a local file" is
//! exactly that: bind `127.0.0.1:0`, hand out a token, serve ranges. It works,
//! and it means every page that can reach loopback can reach the user's library
//! if the token leaks or the port is re-bound.
//!
//! Luma registers a custom URI scheme instead. The WebView asks for
//! `luma://media/<id>`, the request is handled in-process by the same Rust that
//! owns the registry, and nothing is listening on a socket. There is no port to
//! scan, no token to leak, no `Origin` to check and no `localhost` for a
//! hostile page to reach. The registry is written so that a loopback listener
//! could be added later without changing it — see the note on ids in
//! `registry.rs` — but the default is to not have one.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod range;
pub mod registry;

pub use range::{parse_range, ByteRange, RangeRequest};
pub use registry::{MediaEntry, MediaRegistry};
