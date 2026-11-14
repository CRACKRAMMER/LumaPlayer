> English | [简体中文](KNOWN_LIMITATIONS.zh-CN.md)

# Luma — Known Limitations

> What is missing, what is unverified, and what was left out on purpose.
>
> § 111: *"Do not hide problems in order to look finished."* This is the document where that rule is
> kept. Everything here was found by looking, not by guessing, and each entry says how it was found.

---

## How to read this

Four kinds of entry, and the difference is the point:

| Kind                       | Meaning                                                                       |
| -------------------------- | ------------------------------------------------------------------------------- |
| **NOT VERIFIED**           | The code may be right. **Nobody has run it on that platform.** § 81 requires this be said rather than approximated. |
| **Built but not connected**| The code exists, is tested, and nothing calls it.                                |
| **Not built**              | The feature does not exist.                                                      |
| **Deliberately absent**    | Not a defect. It was considered and decided against, with a reason.              |

---

## 1. NOT VERIFIED

Everything in this repository was verified on **Arch Linux x86_64**. Nothing else has been run.

| # | Thing                              | Why it is unverified                                                            |
| - | ---------------------------------- | --------------------------------------------------------------------------------- |
| 1.1 | **Windows**                      | No machine. The drive-letter rule, `\\server\share`, Windows trailing-space stripping, the `%ProgramFiles%` ffmpeg search and the WebView2 `http://luma.localhost/` URI shape are all written and none has ever executed. |
| 1.2 | **macOS**                        | No machine. The WKWebView URI shape and `minimumSystemVersion 10.15` are declared and untested. |
| 1.3 | **Firefox**                      | Not installed.                                                                   |
| 1.4 | **WebKit / Safari**              | Not installed. The HLS engine's native-fallback branch exists **specifically** for iOS Safari's native HLS playback and has never run. |
| 1.5 | **The Tauri bundle**             | The frontend builds and the Rust workspace compiles. **No installer has been produced or run**, on any platform. |
| 1.6 | **The OS drag on the desktop**   | jsdom has no `DataTransfer` carrying real files, and Tauri never delivers one to the WebView. A green test says the classification and the reads are right, not that dragging a file onto the window works. |
| 1.7 | **`alwaysOnTop`, and delivery of a real `luma://opened` event** | No Tauri runtime in jsdom. The adapter *asks* correctly; nothing has confirmed the shell *answers*. |
| 1.8 | **The refusal wire format**      | Asserted against a hand-written literal rather than against Rust's serialiser. If `MediaError::kind` changed its rename rule, the TypeScript tests would keep passing. `REFUSAL_KINDS` is the list both sides are written from; **a Rust test asserting the same nine strings is what would close this.** |
| 1.9 | **Canvas taint and cross-origin capture** | Only detectable at runtime by design. A pre-check would refuse captures that would have worked and would still miss the real case, so there is nothing to verify statically. |
| 1.10 | **`grep`-verified claims about Linux only** | Every `webkit2gtk-4.1` behaviour claim is a Linux claim. |

Closing 1.1–1.5 requires machines or CI runners. There is **no CI at all** — no `.github/`, no
workflow file.

---

## 2. Built but not connected (and recently closed gaps)

Historically, several core modules were built and tested before any application screen rendered or
invoked them. Most of those gaps were closed during the unified workbench overhaul; the remaining
unwired items are listed alongside them for transparency:

### 2.1 Playback planner & media inspector — **Closed**

`planPlayback` and `explainUnsupported` in `packages/media-core/src/playback-plan.ts` are now wired
through `apps/web/src/lib/playback-plan-runner.ts` (`inspectAndPlan`) and surfaced in
`PlayerScreen` and `MediaInspectorDrawer`. Users can inspect container/codec compatibility, review
the chosen strategy (`Direct`, `Remux`, `Transcode`), and see actionable fallback explanations.

### 2.2 Rust `media_tools` commands — **Mostly closed**

`probe`, `start_remux`, `start_transcode`, and `generate_thumbnail` are now exposed through
`MediaToolsContract` (`packages/platform/src/contracts/media-tools.ts`), implemented in
`packages/platform/src/desktop/media-tools.ts`, and called by `inspectAndPlan`,
`MediaInspectorDrawer`, and `useThumbnails`.

*Remaining gap:* `generate_waveform` is still implemented in Rust with no frontend waveform
visualisation caller yet.

### 2.3 Audio, music, queue, chapters, and stream menus — **Closed**

`AudioPlayerBar`, `NowPlaying`, `AlbumArt`, `QueueView` (via `QueueDrawer`), `MiniPlayerBar`,
`ChapterMenu`, `QualityMenu`, `AudioTrackMenu`, `PlaybackRateMenu`, `ShortcutsDialog`, and
`CommandPalette` are now wired into `apps/web` (and `apps/desktop` via `@luma/web`), with
`Video`/`Music` presentation switching automatically on `isAudioOnlyContainer` while remaining
manually switchable.

### 2.4 `apps/web` mounts `ToastProvider` — **Closed**

`ToastProvider` is mounted at the root of `apps/web/src/app.tsx` and drives transient status
notifications alongside `role="status"` / `DropNotices` announcements.

### 2.5 `isAllowedMediaUrl` has no direct in-repo caller

Defined in `packages/media-core/src/source.ts` and exported, with no direct in-repo caller.
`OpenUrlDialog` validates `http:`/`https:` schemes on form submission and `urlSource()` enforces
the scheme rules at construction time, so `isAllowedMediaUrl` itself remains a pure standalone
predicate.

---

## 3. Not built & Platform Scope Limits

| # | Thing                                    | State                                                                                          |
| - | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 3.1 | **No service worker**                  | The PWA is installable and **not** offline-capable. Asserted by `e2e/web-app.spec.ts`, so the absence is recorded rather than discovered. |
| 3.2 | **No single-instance routing**          | `singleInstance: false`. A second launch opens a second window instead of routing its file into the running one. § 四十九 prefers the other behaviour. § 四十八's "open with" still works — `luma movie.mkv` plays. |
| 3.3 | **No desktop notifications**            | `notifications: false`. Work not done, not a platform fact.                                       |
| 3.4 | **Web Media Session wired; native Rust OS bridge absent** | `WebMediaControls` (`packages/platform/src/web/system.ts`) detects `navigator.mediaSession` and wires OS media keys, metadata, and position state during playback when supported by the browser/WebView. A separate native Rust OS bridge is not implemented. |
| 3.5 | **No SQLite storage**                   | `StorageKind` admits `"sqlite"`. It does not exist. Both platforms use IndexedDB, and the desktop adapter says so rather than pretending. |
| 3.6 | **No updater, signing or notarisation** | Deliberately not faked — see § 5.3.                                                               |
| 3.7 | **No CI**                               | No `.github/`, no workflow. `pnpm verify` is run by hand.                                         |
| 3.8 | **No `fileAssociations`**               | Deliberately — see § 4.2.                                                                         |
| 3.9 | **No library folder persistence for web handles** | File System Access handles do not survive a reload. Re-granting a folder is a normal part of the web flow. |
| 3.10 | **No visual regression tests**          | The brief's § 109 mentions visual tests; there are none. `e2e/showcase.spec.ts` asserts layout *relationships* (a grid's second card is right of the first) rather than pixel snapshots, which catch a different class of problem. |
| 3.11 | **Browser-mode local-path M3U & FFmpeg limits** | In the browser runtime (`apps/web` outside Tauri), FFmpeg remux/transcode and thumbnail extraction are unavailable (`RequiresDesktop`), and imported M3U playlists cannot read arbitrary local disk paths without user selection (remote `http(s)` URLs and already-loaded library entries work). |
| 3.12 | **Bitmap subtitles (PGS / VobSub)**    | Container inspection detects bitmap subtitle streams, while canvas rendering and OCR for bitmap subtitle formats are not built (text formats SRT/VTT/ASS/SSA/TTML are parsed and rendered safely). |

---

## 4. Deliberately absent

Not defects. Each was considered and decided against, and the code says so.

### 4.1 No localhost streaming server

§ 十四 permits one. The custom `luma://` scheme serves the same purpose with a strictly smaller
surface: nothing binds a port, so there is nothing for a hostile page on `127.0.0.1` to reach.
`proxiedNetwork` is `false` on both platforms with a comment requiring it to flip in the same commit
that would add a proxy.

### 4.2 No file association, and no change to the default player

§ 47 forbids changing the default player at install time without consent. There is no
`fileAssociations` entry and no installer step that touches a file-type registration. Registering
Luma is the user's decision, in their OS.

### 4.3 No symlink resolution in the TypeScript path guards

Canonicalisation is lexical in `library-core`, and a platform layer that resolved links would produce
identities that disagree with the library's. Rust does the real check, because Rust is the boundary.

### 4.4 No telemetry

§ 87 permits it only as opt-in. None is implemented, so there is nothing to opt into. An updater
would be the first network request Luma makes about itself, and § 5.3 treats that as something to
design rather than slip in.

### 4.5 No coverage thresholds

`pnpm test:coverage` exists; there is no gate. A coverage number can be satisfied without testing
anything that matters, and this repository would rather have 3 209 tests chosen for what they prove.

### 4.6 Streaming libraries are never imported

`hls.js` and `dash.js` are **injected** into their engines, and the root ESLint config blocks the
import. This is why they end up as separate chunks, and why a user playing an MP4 downloads neither.

---

## 5. Correctness gaps recorded in the code

Small, precise, and each one is a comment in the source rather than a surprise later.

### 5.1 `MediaErrorKind` has no kind for "this operation does not apply"

`packages/media-core/src/errors.ts` has 11 kinds and none means *"you asked a valid question about
media that cannot answer it"*. The engines report `MediaError("unknown", …)` with a specific message
instead. It works; it is imprecise, and a caller that switched on the kind would be misled.

### 5.2 Nothing can change the duration of a loaded state

The state machine has no event that updates a duration once loaded. A live stream that becomes
seekable keeps `LIVE_DURATION` (`Number.POSITIVE_INFINITY`) in its state while `seek()` works. The
player therefore cannot offer a scrub bar for a stream that has become finite.

### 5.3 The extension-decoding hole

`decodeSubtitleBytes` tries an explicit encoding, a BOM, UTF-8, then latin1. A `.srt` in GBK, Big5,
Shift-JIS, EUC-KR or a Cyrillic codepage **decodes to plausible garbage** rather than failing — latin1
never produces U+FFFD, so the retry succeeds with wrong text. This is documented at the top of
`format.ts`. Detecting it would require a charset detector; refusing it would break the latin1 files
the fallback exists for.

### 5.4 Stream truncation is a silent cap by design

A file declaring more than `MAX_STREAMS = 256` is truncated with a warning naming the count, not
refused. Deliberate — a file with 300 subtitle tracks is eccentric, not hostile — but it means
"all the streams" has an asterisk.

### 5.5 The TypeScript security guards are not the boundary

`packages/platform/src/security/` runs in the same JavaScript context as the code it protects.
Anything that can execute there removes them. They exist so the user gets a good error early; Rust
re-checks every path it is handed. `limits.rs` pins two shared constants against the TypeScript
declarations so the numbers cannot drift, but the *logic* is not shared and cannot be.

### 5.6 The Rust/TypeScript limits could still drift

`limits.rs` pins `SNIFF_BYTES` and `MAX_SUBTITLE_BYTES` by test. The others —
`MAX_PLAYLIST_BYTES`, `MAX_PROBE_BYTES` and the timeouts — are mirrored by hand. Drift shows up as
"the UI let me pick it and the backend refused it".

---

## 6. Documentation drift

Comments that were true when written and are not now. Recorded because a reader will find them and
should not believe them.

| Where                                            | Says                                                    | Actually                                              |
| ------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------ |
| `packages/platform/src/adapter.ts` (header)      | `src/desktop/` does not exist; the Rust commands do not exist yet | Both exist.                                           |
| `src-tauri/crates/luma-media/src/url.rs` (header) | Refers to a loopback registry in `stream.rs`             | There is no `stream.rs` and no loopback listener. The mechanism is `src-tauri/src/protocol.rs` over `crates/luma-stream/src/registry.rs`. |
| `PROJECT_STATUS.md` (pre-2026-09-12 revision)    | The Tauri shell crate, `tauri.conf.json` and the capability file are "not written yet" | All three exist.                                        |
| `packages/player-core/src/controller/resume.ts` (lines 19–21) | "`@luma/library-core` has a repository that satisfies it, and `@luma/platform` has adapters that do too" | Loose, and the second half is wrong. What actually implements `ProgressStore` is `apps/web/src/lib/progress-store.ts` — an **app-level** adapter over `LibraryService`, injected in `session.ts`. Neither the repository nor a platform adapter satisfies the interface structurally. **The feature works and resume does persist**; only the sentence is wrong. |

These are stale comments, not stale code. They are listed rather than quietly fixed so that the
distinction between "the documentation was wrong" and "the code was wrong" stays visible.

The `resume.ts` row is here because it is the useful kind of example: the comment names a structure
that does not exist, and the thing that *does* exist is one directory over in the app. A reader who
trusted the comment would go looking in `library-core` and find a different type with a different
shape.

---

## 7. Verification gaps in the test suite itself

| # | Gap                                                              |
| - | ------------------------------------------------------------------ |
| 7.1 | No test drags a slider handle with a real mouse. jsdom has no layout; a synthetic drag would assert the handler, not the drag. |
| 7.2 | `<img>` `onError` for cover art is untested — jsdom has no image to fail to load. |
| 7.3 | There are no visual regression tests (§ 3.10).                      |
| 7.4 | Firefox and WebKit are not in the Playwright matrix (§ 1.3, § 1.4). One Chromium project only. |

---

## 8. What this list is not

It is not a roadmap, and none of it is scheduled. It is the answer to the question *"what would I
find if I looked?"* — which is the question § 111 asks, and the reason this file exists at all.

Three of the remaining entries are worth more attention than the rest, and they are the ones a user
on another environment would notice:

1. **§ 1.1–1.5, nothing outside Linux has been run** — including the Tauri installer, on any platform.
2. **§ 3.11, browser-mode local-path M3U & FFmpeg limits** — in the standalone browser app without
   the Desktop FFmpeg backend, remux/transcode and thumbnail generation require Desktop, and imported
   M3U files cannot read arbitrary local disk paths silently.
3. **§ 3.12, bitmap subtitles (PGS / VobSub)** — detected by container probing, without client-side
   canvas/OCR rendering yet (`generate_waveform` in Rust § 2.2 also remains unwired).
