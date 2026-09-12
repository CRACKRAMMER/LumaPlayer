//! Everything Luma's desktop build decides *before* it runs a program.
//!
//! This crate is the part of the Rust side that is worth testing without a GUI,
//! which turns out to be the part that matters most: what may be executed, with
//! which arguments, on which inputs, and how much of them may be read. It has no
//! dependency on Tauri, no dependency on a display server, and no `unsafe`.
//!
//! ## Where it sits
//!
//! ```text
//! @luma/platform  (TypeScript)   ── the same rules, so the UI can refuse early
//!        │  invoke("probe_media", { … })
//!        ▼
//! luma-desktop    (Tauri)        ── the IPC boundary; parses the request
//!        │
//!        ▼
//! luma-media      (this crate)   ── argv, guards, caps — and the enforcement
//! ```
//!
//! ## Why the rules are written twice
//!
//! `@luma/platform`'s `security/` modules and this crate hold the same rules on
//! purpose, and it is not a duplication to be tidied away later. The TypeScript
//! copy runs in the same JavaScript context as the code it protects; anything
//! that can execute there — a compromised WebView, a bug in a parser fed hostile
//! input — removes it. This copy runs in a separate process, reached only
//! through an explicit command list, and survives that. The first exists so the
//! user gets a good error before anything is spawned. The second is the boundary.
//!
//! Where the two differ, this one is stricter, and it says so at each site: it
//! canonicalises paths (`path::assert_within_root`) where the TypeScript is
//! lexical by design, because this is the layer that actually opens the file.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod argv;
pub mod error;
pub mod limits;
pub mod path;
pub mod redact;
pub mod tool;
pub mod url;

pub use error::{MediaError, RefusalKind};
pub use limits::{
    CONVERSION_TIMEOUT_SECS, MAX_PLAYLIST_BYTES, MAX_PROBE_BYTES, MAX_SUBTITLE_BYTES,
    PROBE_TIMEOUT_SECS, SNIFF_BYTES,
};
