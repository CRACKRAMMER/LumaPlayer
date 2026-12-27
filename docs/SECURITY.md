English | [简体中文](SECURITY.zh-CN.md)

# Security and privacy

Luma runs with the user's OS permissions. Treat media files, playlists, subtitle text and remote streams as untrusted. Keep the system WebView, graphics drivers and media libraries updated. The application is a player with limited IPC commands, not a sandbox for a compromised operating system or decoder.

## Opening local files

- The browser and Android receive files from the user. The browser can retain supported file handles in IndexedDB and may require renewed permission. Android's appearance bridge accepts four theme/fullscreen messages from the application's own main frame.
- Desktop pickers, launch arguments and OS drops populate the native registry. A selected folder authorizes scans within its canonical root. A selected file grants that file plus non-recursive access to supported sidecar subtitles in the same directory. A playlist entry alone cannot add a root.
- Paths supplied to operations such as scanning, registration and reveal are checked by Rust. Canonicalization and regular-file checks reduce traversal and symlink risks. The registry is not a filesystem sandbox. Avoid working from directories other users can change while a tool is running.
- The WebView can receive paths for library operations. Its local media URLs use opaque registry IDs. The desktop loopback server binds an OS-assigned port on `127.0.0.1`, checks a per-ID HMAC derived from the current session key and supports bounded HTTP range reads. It checks the Host header and rejects disallowed browser origins. The `luma:` protocol is also available. Treat signed loopback URLs as capabilities and keep them out of reports. The server has no remote-fetch endpoint.

See [registry](../src-tauri/crates/luma-stream/src/registry.rs), [grants](../src-tauri/src/grants.rs), [streaming server](../src-tauri/src/media_server.rs), [protocol](../src-tauri/src/protocol.rs) and [desktop commands](../src-tauri/src/commands/mod.rs).

## Privacy controls

Desktop file and folder grants are remembered by default in `grants.v1.json` under the application local data directory. Startup verifies the canonical path before restoring access. Temporarily missing volumes may require reconnection. Disabling saved access writes a path-free opt-out. Session grants acquired while disabled are not retroactively saved when re-enabled.

The access list, media library, playback history and queued items have separate lifetimes. Disabling history also suppresses automatic queue persistence and restoration. To remove existing information use the corresponding clear or remove actions. Library names, paths, artwork and bookmarks can identify a person even without playback history. The app's local storage is not encrypted by Luma. Protect the OS account, device and backups.

Luma does not send telemetry or automatically upload local media. Network input, playlists and segment URLs can contact third parties. A server may retain the URL, query parameters and client address. Avoid embedding credentials in URLs. Saved history and queue filtering cannot remove every possible identifier from a path, filename or title.

## Media, network and tools

Browser playback depends on browser security policy and CORS. The standard remote path accepts HTTP(S). The native engine also supports selected streaming schemes. Native URL validation rejects malformed authorities and blocks known metadata endpoints and restricted address classes. DNS, redirects and the behavior of decoders vary by engine. A protocol allowlist cannot guarantee that every destination is trustworthy. Only open network sources you trust.

The desktop host invokes specific executables with structured argument lists. Tool discovery searches the executable directory and fixed system locations, including Homebrew on macOS and the FFmpeg installation under Program Files on Windows. Keep these locations trusted. Local FFmpeg jobs allow file and crypto protocols. Remote probes exclude local files. In the native engine, automatic loading of scripts, adjacent subtitles and referenced playlists is restricted.

Subtitle and playlist data are parsed as text. The native limits include 16 MiB for subtitles, 4 MiB for playlists and 8 MiB for probe output. Additional parsing, time and item limits apply. The exact rules live in the [limits](../src-tauri/crates/luma-media/src/limits.rs), [tool arguments](../src-tauri/crates/luma-media/src/argv.rs), [URL validation](../src-tauri/crates/luma-media/src/url.rs) and [libmpv initialization](../src-tauri/crates/luma-mpv/src/lib.rs).

## Releases and reporting

Download the [official release](https://github.com/CRACKRAMMER/LumaPlayer/releases/latest), verify the file against `SHA256SUMS` and compare the signing certificate on Android with the fingerprint in the release notes. Checksums alone do not authenticate a publisher. The Windows and macOS artifacts have no publisher signature. Signing keys, passwords and local test output must stay out of Git and CI logs.

Include the version, platform and smallest reproducible example when reporting a problem. Remove private filenames, full URLs, access tokens, signed loopback URLs and private media. Do not post sensitive examples in a public issue.
