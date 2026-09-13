> English | [简体中文](SECURITY.zh-CN.md)

# Luma — Security

> Every boundary, every limit, and — in § 10 — what is **not** defended.

---

## 1. Posture

Luma opens files it did not create and documents it did not write. A `.mkv` from a friend, an `.ass`
from a fansub group, an `.m3u` from a website are all hostile input by default.

Four rules follow, and everything below is an instance of one of them:

1. **The renderer never executes anything it composed.** There is no shell, no `exec`, and no
   string-interpolated command line. Arguments are built from typed fields in Rust.
2. **The renderer never holds a local path.** Local media is served by opaque id over a custom
   scheme, so there is no path in a request to traverse and none in a URL to leak.
3. **Every attacker-controlled input is bounded, and the bound is a named constant with a stated
   reason** — never a number that merely seemed large enough.
4. **Naming is a leak.** An error that carries the offending value puts a local path into whatever
   the caller logs next. Refusals are designed not to.

There is **no telemetry of any kind**, and no path, filename or piece of metadata ever leaves the
machine. § 87 permits telemetry only as opt-in; none is implemented, so there is nothing to opt
into. § 88 is enforced by rule 4.

---

## 2. The desktop boundary (§ 66)

The brief names twelve concerns for the desktop. Each is answered here, and
[`src-tauri/`](../src-tauri) is where the answers live.

### 2.1 Arbitrary command execution — there is no such API

> *"So there is no function in this crate that accepts a command as text. Every entry point takes a
> request struct whose fields are typed, and the only thing that ever becomes an argument is a
> `PathBuf`, an integer, or a variant of an enum that maps to a literal."*
> — `crates/luma-media/src/argv.rs`

On the TypeScript side, `MediaToolsContract` exposes `probeEngine`, `available` and `versions()`. It
exposes **no** `run(command, args)`. The operations are named — `start_remux`, `start_transcode`,
`generate_thumbnail`, `generate_waveform`, `cancel_job` — and their parameters are typed structs.

The program to run is a `MediaTool` enum (`Ffprobe | Ffmpeg`). **A caller cannot name a program.**

### 2.2 Shell injection — there is no shell

Callers use `std::process::Command`, which `execve`s directly. Nothing is ever handed to `sh -c`,
so `;`, `|`, `` ` ``, `$()` and `*` are ordinary filename characters. This is pinned by a test:

```
a_shell_metacharacter_stays_inside_one_argument
  — "/media/; rm -rf ~ #.mkv" arrives as one verbatim argument
```

### 2.3 Path traversal

Three independent mechanisms, none of which relies on the others.

**Opaque ids.** `luma://media/<id>` carries no path. `is_well_formed_id` requires `m` followed by
ASCII lowercase hex, 2–64 characters. Test-pinned refusals: `/../../etc/passwd`, `%2e%2e%2f`,
`/media/<id>/extra`.

**Percent-encoding is never decoded.** A request containing `%` is refused rather than normalised —
it is someone trying `%2e%2e%2f` and hoping the handler decodes before it validates. Not decoding
removes the question rather than answering it.

**Granted roots.** A path is acted on only if it is inside a directory the user chose in a native
dialog. `pick_and_grant_folder` runs the picker **in Rust** — the renderer cannot name a root. The
check canonicalises, so a symlink out of the tree fails it, not just a `..`.

```
a_path_outside_every_granted_root_is_refused
a_symlink_out_of_the_root_cannot_be_registered
a_relative_traversal_is_refused_without_revealing_whether_it_exists
opening_a_path_does_not_grant_the_rest_of_the_disk
```

The last one is the interesting one: opening `/home/ana/film.mkv` grants `/home/ana`, not the disk.
And `a_file_beside_an_opened_one_is_readable` is the deliberate counterweight — a subtitle next to
the film it belongs to resolves, because refusing it would be security theatre with a usability cost.

**Segment shape.** In `@luma/platform`'s `paths.ts`, a path segment is refused unless it is a single
path component: not empty, not `.`, not `..`, no `/` or `\`, no NUL, and `segment.trim() === segment`
— because Windows strips trailing spaces, so `"a.mkv "` names a *different* file.

There is deliberately **no symlink resolution and no `realpath`** in the TypeScript guard.
Canonicalisation is lexical in `library-core`, and a platform layer that resolved links would produce
identities that disagree with the library's. Rust does the real check because Rust is the boundary.

### 2.4 The file URL — there isn't one

`file:` is refused **even on the desktop**, as an input to every command and as a media URL. The
renderer never receives one.

`protocol.rs`'s content-type table is **closed**. Anything not in it is `application/octet-stream`:
`.html`, `.svg`, `.xml`, `.js`, `.m3u8` and `.vtt` are all pinned by test to be non-executable.
Every response, refusals included, carries `X-Content-Type-Options: nosniff` and
`Cache-Control: no-store`.

> `luma://` is an origin the app's own scripts run in, so a `.html` file renamed to `.mkv` is one
> content-sniffing decision away from execution.

### 2.5 The localhost streaming server — there is none

The brief (§ 十四) permits a localhost media proxy when a fallback is needed: random port,
localhost-only, random token, no LAN, path-traversal prevention, Range support, session lifecycle,
cancellable ffmpeg. **Luma does not have one**, and does not need one, because the custom scheme
serves the same purpose with a smaller surface:

| Requirement              | How the absence is satisfied                                              |
| ------------------------ | ------------------------------------------------------------------------- |
| Random port              | Nothing binds a port.                                                      |
| Localhost-only, no LAN   | There is no listener to bind to a LAN address.                             |
| Random token             | Ids are random-seeded and session-scoped; `ids_differ_between_sessions` pins it. |
| Path traversal           | The request carries an id, not a path.                                     |
| Range support            | `range.rs` parses `bytes=` and caps the response.                          |
| Session lifecycle        | `MediaRegistry::clear` at end of playback; `sweep()` at startup and on exit. |
| Cancellable ffmpeg       | `cancel_job` → a `watch` channel → `tokio::select!` → kill-then-wait.       |

The `proxiedNetwork` capability is `false` on **both** platforms, with a comment saying it must
become `true` in the same commit that adds a proxy — so the SSRF review, if that day comes, will be
done on the correct side of the boundary.

### 2.6 FFmpeg argument construction

| Guard                                     | Why                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| Input and output must be **absolute**      | ffmpeg reads a bare positional as its output, so a *relative* output named `-y` is read as the overwrite flag. Absolute paths remove the class rather than relying on an option parser's behaviour. |
| A leading `-` is refused                   | The same class, for a file legitimately named `--help`.                                   |
| No NUL bytes; `MAX_ARGUMENT_CHARS = 4096`  |                                                                                            |
| `-nostdin` on every invocation             | An ffmpeg that reads stdin will consume the terminal.                                       |
| `-map` values are `u32`s                   | `-map 0:<n>` cannot express anything but a stream selector.                                 |
| The preset is an **enum**                  | A caller cannot supply a `-preset` string or a quality number.                              |
| Thumbnail width is a bounded integer       | A width cannot introduce a filter separator.                                                |

### 2.7 Playlist-driven file disclosure — the sharpest edge

An M3U is attacker-influenced text that **ffmpeg will parse**. `concat:/etc/passwd` inside one turns
a thumbnail job into a file disclosure.

```
-protocol_whitelist file,crypto                       (local input)
-protocol_whitelist file,http,https,tcp,tls,crypto    (a caller that declared network access)
```

`concat`, `subfile`, `data`, `pipe`, `udp`, `rtmp` and `rtsp` are excluded. **`-safe 0` is never
passed.** Tests:

```
no_request_would_let_ffmpeg_read_a_concat_list
remote_access_widens_the_whitelist_without_adding_concat
a_thumbnail_width_cannot_introduce_a_filter_separator
```

The second one is the one that would be missed by an implementation that only checked the default
case: widening the whitelist for a legitimate remote stream must not widen it for `concat`.

### 2.8 Which binary runs

`tool.rs` resolves ffmpeg and ffprobe over a **fixed list of OS-owned directories** —
`[executable_dir, /usr/local/bin, /usr/bin, /bin]`, or `%ProgramFiles%\ffmpeg\bin` on Windows.
**`PATH` is never consulted**, because a `PATH` entry is attacker-influenced. A candidate must be a
regular file with an execute bit.

Resolution happens **once at startup** and is stored in `ToolPaths`, so a directory becoming
writable mid-session cannot change what runs next. A missing tool returns `Unsupported`, not
`Tool` — the feature is hidden rather than retried.

### 2.9 Process lifecycle

`std::process::Child` has no way to express a deadline, which is why `tool_run.rs` uses
`tokio::process::Command` with `kill_on_drop(true)` and a `tokio::select!` over four arms:
cancellation, deadline, `next_line()`, and `child.wait()`. Kill-then-wait on both cancellation and
timeout. Stderr is read by an independent task capped at `MAX_STDERR_BYTES = 64 KiB`, so a full pipe
cannot look like a hung tool.

Job ids are `job-<n>` from an `AtomicU64`; `cancel_all` runs on `RunEvent::Exit` before `sweep()`.

---

## 3. URL playback (§ 67)

### The rules

`assertExternalLink` in `@luma/platform/src/security/url.ts`, in order:

| # | Check                                        | Refusal                                                             |
| - | -------------------------------------------- | ------------------------------------------------------------------- |
| 1 | Not empty after trimming                      | `malformed`                                                          |
| 2 | No control character — checked on the **raw** string, before parsing | `malformed` — "after parsing the evidence is gone"          |
| 3 | `new URL()` does not throw                    | `relative` — a relative link is refused, never resolved              |
| 4 | Scheme is `http:` or `https:`                 | `scheme` — "Luma only opens http and https links."                   |
| 5 | No embedded credentials                       | `credentials` — "visible to the operating system and to every proxy in between." |

Rule 2 is the subtle one. A `\n` is the classic way to smuggle a second line into a log, a shell
argument or an HTTP header, and after `new URL()` has parsed the string there is nothing left to
detect it in.

Rule 3 exists because `openExternal("index.html")` would navigate the app's **own** window.

Rule 5 **refuses rather than strips**. `https://user:pass@host/` is not silently turned into
`https://host/`; it is refused, because stripping hides that the user was about to send a credential
to whatever hosts that URL. `a_refusal_does_not_echo_the_credential_half_of_the_url` is the
corresponding test.

### `javascript:` specifically

Two independent mechanisms:

- `urlSource()` in `media-core` **throws** `unsupportedFormatError` for any scheme that is not
  http/https. Not "classifies as unknown" — throws, because a classifier that fell back to "probably
  a URL" is how `javascript:` ends up in the `http` bucket.
- `isAllowedMediaUrl` is the pure predicate, and `schemeOf` lives in `media-core` rather than being
  reimplemented in the platform layer, because it carries the drive-letter rule — `C:\videos` is not
  a `c:` scheme. **Two spellings of that rule is how a `javascript:` check gets bypassed.**

Rust refuses the same inputs independently (`opening_refuses_everything_that_is_not_http_or_https`,
`the_fetch_rule_is_the_open_rule`), because the TypeScript check runs in the same context as the code
it protects.

### SSRF

The desktop does not proxy fetches, so there is no server-side request to forge. The one place a URL
from outside enters is `MediaSource::Remote`, and it goes through
`luma_media::url::assert_fetchable_source` — described in the code as **"the only place in Luma a URL
from outside enters."** A URL source is refused by every command that takes a path
(`a_url_source_is_refused_by_the_path_taking_commands`), so the two input kinds cannot be confused
for one another.

Fetch timeouts are enforced in the media-tools layer — `PROBE_TIMEOUT_SECS = 30` for a probe and
`CONVERSION_TIMEOUT_SECS = 7 200` for a conversion — so no ffmpeg or ffprobe invocation is unbounded.

**Redirect bounds are not implemented on the Rust side, and the code says so.** `assert_fetchable_source`
validates the *string*, and its doc comment records that bounding redirects and applying a timeout
"are properties of the fetch, not of the string, and they belong to whoever performs it". Luma is not
that party: the desktop does not proxy the network (`proxiedNetwork: false`), so a remote URL goes to
the browser or to the media element and inherits whatever redirect policy that engine applies.
`UrlSource` carries an optional `timeoutMs` field for a future fetch owner; nothing reads it today.

---

## 4. Subtitles (§ 68)

> *"Subtitle content is untrusted input. It must not: put arbitrary HTML from ASS / VTT into
> `innerHTML`. It must: parse, sanitize, render safely."*

The sanitiser in `packages/subtitles/src/sanitize.ts` is ~1 900 lines and its entire job is to make
the forbidden thing impossible rather than unlikely.

| Property                              | How                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **It never produces markup**          | Its output is a typed tree (`SubtitleSegment[]`). There is no HTML string in the package, so there is no code path to `innerHTML`. |
| **It never re-parses tokenised text** | A decoded `&lt;script&gt;` becomes a *text* segment. It has already been tokenised, so it is data, not a tag. This closes the decode-then-reinterpret hole that makes naive sanitisers bypassable. |
| **It fails closed**                   | Unknown tags, unknown attributes, `javascript:` URLs, event handlers and non-whitelisted colours are **dropped**. An unrecognised construct is removed, never passed through on the assumption the renderer will cope. |
| **It is bounded**                     | See the table below.                                                                            |

| Limit               | Value   | Effect when exceeded                                                             |
| ------------------- | ------- | ---------------------------------------------------------------------------------- |
| `maxCueTextLength`  | 4 096   | Truncated; warning `"truncated-text"`.                                             |
| `maxNestingDepth`   | 8       | Flattened, **not dropped** — becomes transparent; warning `"too-deep"`.             |
| `maxSegmentsPerCue` | 256     | The rest of the cue is discarded; warning `"too-many-segments"`.                    |
| `maxCues`           | 20 000  | The parser stops reading; warning `"truncated-cues"`.                               |
| `maxWarnings`       | 64      | The rest are summarised in one `"too-many-warnings"`.                               |
| `MAX_TAG_LENGTH`    | 96      |                                                                                     |
| `MAX_OVERRIDE_LENGTH`| 512    |                                                                                     |

Flattening rather than dropping at the depth limit is a deliberate choice in both directions: a
hostile file cannot *hide* text by nesting it nine deep, and an innocent file with one stray tag
still shows its words.

The byte-level cap sits outside this package: `MAX_SUBTITLE_BYTES = 16 MiB`, enforced in Rust and
mirrored in `@luma/platform`, with the TypeScript copy refusing early so the user gets a good error
and the Rust copy refusing for real.

**Subtitle styling settings are untrusted too.** They persist to disk and are read back by a later
build, so `SUBTITLE_LAYER_LIMITS` bounds `fontSize` to `{1, 20}`, `verticalOffset` to `{0, 50}` and
`delayMs` to `±60 000` — because a settings blob must not be able to produce `font-size: 900cqh` that
covers the frame, or a delay of an hour that makes the subtitle look broken.

---

## 5. Playlists (§ 69)

An M3U may contain URLs, local paths and malformed content. Three stated rules: **nothing throws**,
**everything is bounded**, **URLs are classified, not trusted**.

| Limit                 | Value      |
| --------------------- | ---------- |
| `MAX_PLAYLIST_BYTES`  | 4 MiB      |
| `MAX_PLAYLIST_ENTRIES`| 10 000     |
| `MAX_LINE_LENGTH`     | 8 192      |
| `MAX_URI_LENGTH`      | 4 096      |
| `MAX_TITLE_LENGTH`    | 512        |
| `MAX_TAG_ATTRIBUTES`  | 64         |
| `ALLOWED_URL_SCHEMES` | `http:`, `https:` |
| `BLOCKED_URL_SCHEMES` | `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` |

Oversize input is `rejected: "too-large"` — distinct from `truncated: true`, because **a truncated
playlist is a different playlist**. A blocked scheme is *recorded and dropped with a warning* rather
than silently passed to a fetch.

`allowLocalPaths` defaults to `true` and is set to `false` on the web, where a path is not openable.
A dropped `.m3u` on the web is refused with a stated reason rather than becoming a queue of items
that each fail when reached.

---

## 6. Malformed and hostile media

| Concern                     | Defence                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| **A file that lies about its type** | `classifyBytes` reads the first 2 KiB and trusts content over the extension.       |
| **A container claiming millions of streams** | `MAX_STREAMS = 256` in `probe.ts`; excess is reported as a warning naming the count. `MAX_PROBE_BYTES = 8 MiB` on the Rust side is "a runaway bound, not a target". |
| **A chapter list of unbounded length** | `MAX_CHAPTERS = 10 000`. |
| **A file that grows or shrinks mid-read** | The protocol handler returns `500` for a short read rather than a truncated `206` with a `Content-Range` that lies. |
| **A file whose decode hangs** | `PROBE_TIMEOUT_SECS = 30`, `ARTEFACT_TIMEOUT_SECS = 60`, `CONVERSION_TIMEOUT_SECS = 7 200`, each with a stated reason. |
| **A file larger than memory** | `MAX_RESPONSE_BYTES = 8 MiB` per protocol response; Tauri's protocol API materialises a body, so an unbounded range would take the application down. |
| **A media element that stalls** | The `buffering` state and the retry policy below. |

---

## 7. Retry policy (§ 54)

Retryability is a property of the error kind and nothing else. A caller **cannot** mark a permanent
failure retryable — `failTo` derives it via `isRetryable(error)`.

Retryable: **`network`** and **`stream-server`**, and nothing else. A retry of a codec the browser
does not have is theatre; a retry of bytes that failed to decode produces the same failure.

`isRetryable(error) = error.retryable && error.kind !== "aborted"`. The second clause exists because
`aborted` is the one kind a caller can plausibly set by accident, and **a cancelled load that retries
itself is an infinite loop with extra steps**.

`PlayerViewport` renders a retry button only when `onRetry !== undefined && retryable` — so an
unplayable codec produces an explanation and no button, and the E2E suite asserts that the button is
absent.

---

## 8. Privacy (§ 87, § 88, § 53)

| Rule                                              | How                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **No telemetry**                                   | None is implemented. § 87 permits it only as opt-in, so there is nothing to opt into. |
| **No local path leaves the device**                | `SecurityRefusal` deliberately **does not carry the offending value**. An error that carried `{ value: "/home/ana/Private/holiday.mp4" }` would put a path into whatever the caller logs next — the guard would be the leak. |
| **No path in a diagnostic**                        | `redact.rs` replaces every path Luma passed in with a pseudonym before stderr is returned, logged or shown, so a job failure can be pasted into a bug report. |
| **Names, never paths, in the UI**                  | The drop notices carry the display name the platform supplied. Nothing reads or forwards a path. |
| **The renderer never sends a path to Rust**        | It sends an opaque id.                                                                |

`SECURITY_REFUSAL_REASONS = ["scheme", "credentials", "traversal", "relative", "oversize",
"malformed"]` describes **what was wrong with the input**, not which guard rejected it — so two
guards refusing a `data:` URL read the same to the caller.

---

## 9. File association (§ 47)

Luma does **not** change the default player at install time. There is no `fileAssociations` entry in
`tauri.conf.json`, and no installer step that touches a file-type registration. Registering Luma as a
handler is the user's decision, made in their OS, and § 47 requires their consent rather than their
silence.

---

## 10. What is **not** defended

Recorded rather than implied. This section is deliberately as long as it needs to be.

**The TypeScript guards are not the boundary.** `packages/platform/src/security/` runs in the same
JavaScript context as the code it protects. Anything that can execute there removes them. They exist
so the user gets a good error early; **Rust re-checks every path it is handed**, because a
compromised WebView is precisely the threat the TypeScript guards cannot see. `limits.rs` carries a
test (`caps_agree_with_the_typescript_declarations`) pinning the shared constants so the two cannot
drift.

**A refusal's wire format is asserted against a hand-written literal.** `packages/platform/src/desktop/bridge.test.ts`
checks the refusal shape against a literal rather than against Rust's serialiser. If `MediaError::kind`
in `error.rs` changed its rename rule, those tests would keep passing. `REFUSAL_KINDS` is the list
both sides are written from, and **a Rust test asserting the same nine strings is what would close
this** — noted rather than papered over.

**`assertRevealablePath` guards shape, not provenance.** It cannot tell a real path from a string
that merely looks like one, and it says so. It is a precondition, not a proof; the granted-root check
is what actually holds.

**Compromised-renderer threat is out of scope by construction.** The design assumes the WebView is
where an attacker ends up, and puts the boundary behind it. It does not assume the WebView is
trustworthy. It also does not defend against a compromised **Rust** process — at that point there is
no boundary left to defend.

**No signing, no notarisation, no updater.** § 89 permits implementing the flow and the
documentation but forbids faking production signing. Neither exists: no
`bundle.macOS.signingIdentity`, no `notarize`, no updater plugin, no CI. A release story is in
[PACKAGING.md](PACKAGING.md) and is explicitly a plan rather than a pipeline.

**No security review has been performed by anyone other than the author.** Every claim above is
backed by a test in this repository. None is backed by an external audit.

**Windows, macOS and WebKit are NOT VERIFIED (§ 81).** Every guard above was exercised on Arch Linux
x86_64. The Windows path handling — the drive-letter rule, `\\server\share`, trailing-space
stripping — is written for Windows and has never run on it.

---

## 11. Where the code is

| Concern                        | File                                                              |
| ------------------------------ | ------------------------------------------------------------------ |
| Limits (TypeScript)             | `packages/platform/src/security/limits.ts`                          |
| Limits (Rust)                   | `src-tauri/crates/luma-media/src/limits.rs`                         |
| URL and scheme guards           | `packages/platform/src/security/url.ts`                             |
| Path shape guards               | `packages/platform/src/security/paths.ts`                           |
| The non-carrying refusal        | `packages/platform/src/security/refusal.ts`                         |
| Playlist bounds                 | `packages/media-core/src/playlist.ts`                               |
| Subtitle sanitiser              | `packages/subtitles/src/sanitize.ts`                                |
| The retry taxonomy              | `packages/media-core/src/errors.ts`                                 |
| Argv construction               | `src-tauri/crates/luma-media/src/argv.rs`                           |
| Binary resolution               | `src-tauri/crates/luma-media/src/tool.rs`                           |
| Process execution               | `src-tauri/src/tool_run.rs`                                         |
| Redaction                       | `src-tauri/crates/luma-media/src/redact.rs`                         |
| The custom scheme               | `src-tauri/src/protocol.rs`                                         |
| The command boundary            | `src-tauri/src/commands/`                                           |
| Path redaction (TS)             | `packages/shared/src/logger.ts`                                     |
