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

## 2. Built but not connected

These are the most important entries in this document, because each is a place where the repository
looks more complete from the outside than it is.

### 2.1 The playback planner is not wired — **the largest gap**

`planPlayback` in `packages/media-core/src/playback-plan.ts` is **complete and tested**. It decides
between Direct Play, Remux and Transcode and produces `requiresDesktop`, a reason, a blocker and a
list of alternatives. `explainUnsupported` turns the result into user-facing copy.

**Nothing in the application calls it.** A repository-wide search for `planPlayback` and
`explainUnsupported` outside the module and its own test returns **zero hits**.

What actually chooses the engine is a much simpler function,
`engineKindFor(source)` in `apps/web/src/lib/playback-engine.ts`:

```ts
resolveTarget(source).stream ?? "progressive"   // "progressive" | "hls" | "dash"
```

Two consequences, both real:

- A `.mkv` that the planner would correctly route to a desktop remux arrives at the browser engine
  and fails there with a decode error, rather than offering the fallback the plan describes.
- The remux and transcode strategies have **no user-visible path** at all.

*How it was found:* a survey of the media pipeline traced every caller of the planner and found none.

*What would close it:* the player screen asks `planPlayback` before choosing an engine, and renders
`plan.alternatives` as the "Luma can try: Remux / Transcode" affordance the module's own header
comment describes.

### 2.2 The Rust remux and transcode commands have no caller

`start_remux` and `start_transcode` are implemented, registered, with progress events, cancellation,
process tracking, timeouts and argv guards. `MediaToolsContract` exposes them.

**No TypeScript in `apps/` or `packages/` calls either.** The grep hits are comments and type
declarations only.

This is 2.1's consequence: with no plan driving the UI, there is nothing to offer the user, so
nothing invokes the commands.

*Note:* the same is true of `generate_thumbnail` and `generate_waveform` — implemented in Rust, with
no frontend caller. Cover art and waveforms are therefore not shown anywhere.

### 2.3 The audio, music and queue components are rendered by nobody

`@luma/media-ui` exports `AudioPlayerBar`, `NowPlaying`, `AlbumArt` and `QueueView`. They are built,
typed, tested and demonstrated in the showcase.

**No application renders any of them.** A search across `apps/` for all four names returns nothing.

Two user-visible consequences:

- **A multi-file drop is queued and nothing shows the queue.** Drop three files and the first plays;
  the other two are on the controller and there is no list of them anywhere on screen. The queue
  *works* — `next()` advances it, and the E2E suite asserts that the second file plays — but the user
  cannot see it or reorder it.
- **There is no music mode.** An `.mp3` opens in the video player.

*What would close it:* a screen that renders `QueueView` from `controller.getQueue()`, and a
decision about when Music Mode applies — `classifyBytes` already reports `isAudioOnlyContainer`, so
the information is there.

### 2.4 `apps/web` mounts no `ToastProvider`

`ToastProvider` and `useToast` exist in `@luma/ui` and are used **only by the showcase**. Neither
`apps/web` nor `apps/desktop` mounts one, so nothing in the product can raise a toast.

Transient feedback currently goes through `role="status"` regions instead — the drop notices, the
busy indicator. That works and is accessible, but it is a different mechanism from the one the design
system provides.

### 2.5 `isAllowedMediaUrl` has no caller

Defined in `packages/media-core/src/source.ts` and exported, with no in-repo caller. `urlSource()`
throws for a disallowed scheme instead, and that is the path playback actually takes.

The predicate is not wrong and is worth keeping — it is the pure form of the rule — but it is
currently dead code, and a reader should know that before assuming some guard depends on it.

---

## 3. Not built

| # | Thing                                    | State                                                                                          |
| - | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 3.1 | **No service worker**                  | The PWA is installable and **not** offline-capable. Asserted by `e2e/web-app.spec.ts`, so the absence is recorded rather than discovered. |
| 3.2 | **No single-instance routing**          | `singleInstance: false`. A second launch opens a second window instead of routing its file into the running one. § 四十九 prefers the other behaviour. § 四十八's "open with" still works — `luma movie.mkv` plays. |
| 3.3 | **No desktop notifications**            | `notifications: false`. Work not done, not a platform fact.                                       |
| 3.4 | **No media-session integration**        | `mediaControls: false`. OS media keys and the Now Playing overlay are not wired on either platform, though `MediaControlsContract` exists and `navigator.mediaSession` is detected. |
| 3.5 | **No SQLite storage**                   | `StorageKind` admits `"sqlite"`. It does not exist. Both platforms use IndexedDB, and the desktop adapter says so rather than pretending. |
| 3.6 | **No updater, signing or notarisation** | Deliberately not faked — see § 5.3.                                                               |
| 3.7 | **No CI**                               | No `.github/`, no workflow. `pnpm verify` is run by hand.                                         |
| 3.8 | **No `fileAssociations`**               | Deliberately — see § 4.2.                                                                         |
| 3.9 | **No library folder persistence for web handles** | File System Access handles do not survive a reload. Re-granting a folder is a normal part of the web flow. |
| 3.10 | **No visual regression tests**          | The brief's § 109 mentions visual tests; there are none. `e2e/showcase.spec.ts` asserts layout *relationships* (a grid's second card is right of the first) rather than pixel snapshots, which catch a different class of problem. |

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

Three of the entries are worth more attention than the rest, and they are the three that describe
something a user would notice:

1. **§ 2.1, the planner is not wired** — the fallback story for an unplayable file is designed,
   tested and unreachable. A `.mkv` fails in the browser rather than offering the remux the plan
   describes, and § 2.2 follows from it: the Rust commands that would do the work have no caller.
2. **§ 2.3, no queue UI and no music mode** — `AudioPlayerBar`, `NowPlaying`, `AlbumArt` and
   `QueueView` are built, tested and demonstrated, and no application renders any of them. Drop
   three files and two of them are queued somewhere with no way to see them.
3. **§ 1.1–1.5, nothing outside Linux has been run** — including the installer, on every platform.
