> English | [简体中文](MEDIA_PIPELINE.zh-CN.md)

# Luma — Media Pipeline

> From a file the user chose to a picture on screen, and from a `.srt` on disk to two independently
> styled subtitle layers. `@luma/media-core`, `@luma/player-core`, `@luma/subtitles`, and the Rust
> media-tool boundary.

---

## 0. The shape

```
    a file / a URL / a drop
              │
              ▼
      ┌───────────────┐
      │ media-core    │  What is this?     source · container · codecs · metadata · capabilities
      └───────────────┘
              │
              ▼
      ┌───────────────┐
      │ player-core   │  What should play it, and what state is it in?
      └───────────────┘  state machine · engine · controller · queue · history · resume · A-B
              │
              ▼
      ┌───────────────┐
      │ media-ui      │  What does it look like?   (a separate document, and a separate package)
      └───────────────┘

      subtitles ──────▶  decode · detect · parse · sanitise · timeline ──────▶ media-ui
      (standalone; it does not know a player exists)
```

Three claims this document defends:

- **`player-core` has no React, no DOM UI and no platform SDK.** The lint refuses the import.
- **`subtitles` is a standalone engine.** It parses text; it does not know what a video is.
- **The engine's report is authoritative for what the media element owns.** The controller's state
  is authoritative only for what the element *cannot* own — see § 4.

---

## 1. Sources — what the user actually handed us

Six variants, all in `packages/media-core/src/source.ts`:

| Variant                | `kind`             | Scheme      | What it means                                                       |
| ---------------------- | ------------------ | ----------- | -------------------------------------------------------------------- |
| `FilePathSource`       | `file`             | `file`      | A path the runtime reads directly. **Desktop only.**                  |
| `UrlSource`            | `url`              | `http(s)`   | Progressive or a manifest. Carries `stream?`, `headers?`, `timeoutMs?`. |
| `BlobSource`           | `blob`             | `blob`      | A `File`/`Blob` in memory — `<input type=file>` and every web drop.   |
| `FileHandleSource`     | `handle`           | `handle`    | A File System Access API handle. Distinct from a path because it can go **stale**. |
| `MemorySource`         | `memory`           | `memory`    | Runtime-synthesised bytes: a generated tone, a decoded buffer, a fixture. |
| `PlaylistEntrySource`  | `playlist-entry`   | —           | A wrapper around `target: MediaSource` plus `index` and `title`.      |

`ResolvedSource = Exclude<MediaSource, PlaylistEntrySource>` — the entries are not playable until
they are resolved.

### Two details that matter

**A source's id is deliberately not just its location.** `BlobSource`'s id folds in
`name:size:lastModified`, so replacing a file with a different file of the same name invalidates the
resume point rather than silently resuming into the wrong film. `PlaylistEntrySource` keeps its own
id (an `entry:` prefix over a hash of the target's own id and its index), so the same file at two
playlist positions is **two queue rows and one history entry** — which is what a user means by both.

**`urlSource()` throws for anything that carries a scheme other than `http:` or `https:`.** Not
"classifies it as unknown" — throws. A URL with no scheme at all is allowed, and deliberately so: it
has no scheme to lie about, and it resolves against the application's own origin. The reason for the
strictness is specific: a classifier that fell back to "probably a URL" would let `javascript:` be
sorted into the `http` bucket by a caller that forgot to check, and § 67 exists precisely because
that is the mistake that gets made.

`isLoadableInBrowser(source)` is `false` for `file` and `handle`. That single predicate is why the
web build and the desktop build behave differently, and it is deliberately in `media-core` rather
than in an app: it is a fact about the *source*, not about the platform adapter.

---

## 2. Classification — what is this file, really

`classifyBytes(prefix, extension)` in `container.ts`. It reads **at most the first 2 KiB** and bails
to the extension's answer entirely if it was given fewer than 12 bytes — a file too short to have a
signature is not evidence of anything.

Decision order, content first:

| # | Signature                          | Result                                                    |
| - | ---------------------------------- | --------------------------------------------------------- |
| 1 | `#EXTM3U` + `#EXT-X-`              | `playlist` / `hls`, `isHlsManifest: true`                  |
| 2 | `<MPD`                             | `playlist` / `dash`                                        |
| 3 | `#EXTM3U` without `#EXT-X-`        | `playlist`, container from the extension (the `.m3u8` collision) |
| 4 | `WEBVTT`                           | `subtitle`                                                 |
| 5 | ISO-BMFF brand                     | `mov` if the brand is `"qt  "`, else `mp4`                 |
| 6 | `1A 45 DF A3`                      | `webm` if the DocType says so, else `matroska`             |
| 7 | `OggS`                             | container `ogg`, **kind from the extension**               |
| 8 | `RIFF` + `WAVE` / `AVI `           | `wav` / `avi`                                              |
| 9 | `fLaC` / `ID3`                     | `flac` / `mp3`                                             |
| 10| MPEG-TS sync-byte pattern          | `mpeg-ts`                                                  |
| 11| nothing matched                    | the extension's answer, `sniffed: false`                   |

Row 7 is the one worth reading twice. Ogg carries Theora *and* Opus and FLAC, so a sniffer that
decided "Ogg means audio" would route a Theora video into Music Mode. It reports the container it
knows and declines to guess the kind.

Row 11 is why `sniffed` is on the result: a caller that wants to know whether it is looking at
evidence or at a filename asks.

### Container and codec vocabulary

- `isBrowserFriendlyContainer` — `mp4`, `webm`, `mov`, `hls`, `dash`, `mp3`, `flac`, `wav`, `aac`,
  `ogg-audio`. **`ogg` is deliberately absent** — it is remuxable, not playable, and the two sets are
  different questions.
- `isRemuxableContainer` — `matroska`, `mpeg-ts`, `mpeg-ps`, `avi`, `flv`, `ogg`.
- `isAudioOnlyContainer` — `mp3`, `flac`, `wav`, `aac`, `ogg-audio`.
- `remuxTarget(container, videoCodec, audioCodec)` → `"mp4" | "webm" | undefined`. VP8/VP9/AV1 go to
  WebM (and only if the audio is absent, Opus or Vorbis); H.264/HEVC go to MP4; anything else is
  `undefined`, which means "no container change will save this".

---

## 3. The playback plan — implemented, tested, **not yet wired**

> ⚠️ **Read this before believing the rest of the section.** `planPlayback` is complete and covered
> by tests, and **nothing in the application calls it.** The engine that actually plays a source is
> chosen by `engineKindFor(source)` in `apps/web/src/lib/playback-engine.ts`, which reads
> `resolveTarget(source).stream ?? "progressive"`. So a Matroska file that the planner would
> correctly route to a desktop remux arrives at the browser engine and fails there.
>
> This is recorded rather than glossed: it is in
> [`KNOWN_LIMITATIONS.md`](KNOWN_LIMITATIONS.md), and it is the largest single gap between what is
> built and what is connected.

`packages/media-core/src/playback-plan.ts`:

```ts
export type PlaybackStrategy = "direct" | "remux" | "transcode" | "unsupported";

export interface PlaybackPlan {
  readonly strategy: PlaybackStrategy;
  readonly targetContainer?: "mp4" | "webm";
  readonly requiresDesktop: boolean;
  readonly reason: PlanReason;
  readonly blocker?: PlanBlocker;
  readonly alternatives: readonly PlaybackStrategy[];
}
```

Inputs (`PlanInput`): the container, the tracks, the `CapabilityRecord`, `hasDesktopFallback`,
`isStream`, and an optional `forcedStrategy`.

Evaluation order:

1. **`forcedStrategy`** — the user asked for a specific strategy. It wins.
2. **`isStream`** → `direct`, reason `"streaming-manifest"`. A manifest is already the adaptive path;
   there is nothing to remux.
3. **Neither a video nor an audio codec is known** → `direct`, reason `"unprobed-assume-playable"`.
   Unknown is not unplayable, and the brief is explicit that it must never be collapsed to `false`.
4. Compute a support level for the container, the video codec and the audio codec. **`"unknown"`
   never rules out direct play.** A container is unplayable if it is `unsupported`, *or* if it is
   merely not-confirmed-supported **and** is not on the browser-friendly list.
5. If nothing is unplayable → `direct`.
6. Otherwise, gated on `canFallBack = hasDesktopFallback`:
   - container is the problem, it is remuxable, and a target exists → **`remux`**,
     reason `"container-not-supported-remuxable"`. This is the ordinary `.mkv` case.
   - a codec is definitively unsupported and a target exists → **`transcode`**,
     reason `"codec-supported-after-remux"`, with `alternatives: ["remux", "transcode"]` — remux is
     offered first because it is far cheaper and the capability record may simply have been wrong.
   - otherwise → **`transcode`**, reason `"no-direct-path"`.
7. No fallback available → **`unsupported`**, reason `"fallback-unavailable-on-web"` on the web and
   `"no-direct-path"` on the desktop.

`fallbackPlan()` is the only producer of `requiresDesktop: true`, and every remux and transcode
branch goes through it — so "this needs the desktop build" is a property of the plan rather than
something an app decides for itself.

`explainUnsupported(plan, engineName)` turns the plan into user-facing copy. `PlanBlocker` carries
the codec and container so the message can say "HEVC" rather than "the video track"; `CODEC_LABELS`
supplies those names.

---

## 4. The state machine

`packages/player-core/src/state/index.ts`. Nine states, no loose booleans:

```
idle ──load──▶ loading ──loaded──▶ ready ⇄ playing ⇄ paused
                  │                  │        │
                  │                  │        ├──buffering──▶ buffering
                  │                  │        └──seek──▶ seeking
                  └──load-failed──▶ error    ended ◀──ended── playing
```

`PlaybackState` carries **per-state payload only**. `loading` has a source and a position of `0` and
**no duration**; `buffering` and `seeking` carry `resumeTo: "playing" | "paused"`; `seeking` adds
its target; `error` carries the error, its retryability and the source. There is no state with a
field that means something different depending on which state it is in.

`reducePlayback(state, event)` returns `{ state, outcome, reason }` where `outcome` is
`"applied" | "ignored" | "rejected"`. **`rejected` never throws** — a rejected transition is a
recorded fact with a reason slug, which is what makes the state machine testable as a table.

The rejections are the interesting part:

| Attempt                                     | Outcome    | Reason                        |
| ------------------------------------------- | ---------- | ----------------------------- |
| `loaded` outside `loading`                  | rejected   | `loaded-without-load`         |
| `error` while `idle`                        | rejected   | `error-while-idle`            |
| any playback event with no source loaded    | rejected   | `*-without-source`            |
| `seek` on an infinite duration              | rejected   | `seek-on-live`                |
| `buffering` from anything but playing/paused| rejected   | `buffering-not-playing`       |
| `play` while `loading`                      | rejected   | `play-while-loading`          |
| `play` after `error`                        | rejected   | `play-after-error`            |

And the deliberate non-rejections, which are equally load-bearing:

- **`load` is legal from any state, including `error`** (`"source-loading"`). Loading is always how
  you get out of a failure; making it conditional is how a player gets stuck.
- **An unrequested `seeked` is `applied`.** The element is the truth. If it says it seeked, it
  seeked, and a state machine that disagreed would be the one that is wrong.
- **`buffering` during a `seek` is `ignored`** (`"buffering-during-seek"`), not rejected. A stall
  mid-seek stays `seeking` — the user asked to seek, and that is what is happening.
- **`play` from `ended` replays from zero** (`"replay-from-end"`), and `seek` from `ended` resumes to
  playing (`"seek-from-end"`).
- **A second `seek` retargets** (`"seek-retargeted"`). The later target wins; the earlier one is not
  an error.

`failTo` derives `retryable` from `isRetryable(error)`, so **a caller cannot mark a permanent
failure retryable**. The retry policy is a property of the error kind and nothing else:

| Kind                 | Retryable | Why                                              |
| -------------------- | --------- | ------------------------------------------------ |
| `network`            | **yes**   | The network is allowed to come back.              |
| `stream-server`      | **yes**   | A transient local server failure.                 |
| `unsupported-format` | no        | Retrying a codec the browser does not have is theatre. |
| `decode`             | no        | The bytes are wrong; they will still be wrong.    |
| `file-not-found`     | no        |                                                  |
| `permission`         | no        |                                                  |
| `transcode`          | no        |                                                  |
| `metadata`           | no        |                                                  |
| `subtitle-parse`     | no        |                                                  |
| `aborted`            | no        | Cancellation is never retried, **even if a caller set `retryable: true`**. |
| `unknown`            | no        | Retrying the unexplained is how a loop starts.    |

`isRetryable(error) = error.retryable && error.kind !== "aborted"`. That second clause is there
because `aborted` is the one kind a caller can plausibly set by accident, and a cancelled load that
retries itself is an infinite loop with extra steps (§ 54).

---

## 5. The engines

`PlaybackEngine` is an interface, not a base class. It covers transport, tracks, quality, frame
stepping, capture, fullscreen and picture-in-picture, and every failure rejects with a `MediaError`.

**`EngineCapabilities` is `SupportLevel`, not `boolean`** — `frameStep`, `screenshot`,
`pictureInPicture`, `fullscreen`, `audioTrackSelection`, `subtitleTrackSelection`,
`qualitySelection` and `localFileAccess` are each `supported` / `unsupported` / `unknown`.

| Engine        | Built by            | Wraps                                   | Notes                                                        |
| ------------- | ------------------- | --------------------------------------- | ------------------------------------------------------------ |
| **Progressive**| `createWebEngine`  | an `HTMLMediaElementLike`               | The base. `engineId = "web"`. Attaches 16 element listeners and drives `reducePlayback` itself. |
| **HLS**       | `createHlsEngine`   | an **injected** `hls.js`                 | Uses the library for exactly two things: errors that never reach the element, and manifest structure. Falls back to native element playback where hls.js will not run and the element plays HLS (iOS Safari, no MSE). |
| **DASH**      | `createDashEngine`  | an **injected** dash.js `MediaPlayer`    | No native fallback, deliberately — no browser plays an MPD by itself. A runtime without MSE arrives as dash.js `error: "capability"` → `unsupported-format`, never retried. |

**Streaming libraries are injected, never imported.** `createHlsEngine({ hls: Hls })`. A headless
package that imported `hls.js` would drag a bundler-visible dependency into every consumer, and the
root ESLint config blocks the import outright so the injection cannot quietly become an import.

`WebPlaybackEngine` takes an injected `LocalSourceResolver` for `file` and `handle` sources —
returning `undefined` is a **supported answer**, not a failure, because "I decline to resolve this"
and "I cannot resolve this" are different things and the desktop and web adapters say different ones.

The instances are created in exactly one place: `apps/web/src/lib/playback-engine.ts`.
`apps/web/src/lib/player-frame.ts` owns the single `<video>` and calls
`controller.replaceEngine(...)` when the wanted kind changes.

---

## 6. The controller

`PlayerController` is the only thing an app talks to. Its surface, by concern:

| Concern           | Methods                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------- |
| **Reads**         | `getState`, `getQueue`, `getTracks`, `getBuffered`, `getCapabilities`, `getQualities`, `getHistory`, `getAbRepeat`, `getSnapshot`, `canGoBack`, `canGoForward`, `canStepFrames`, `frameStepAccuracy` |
| **Subscription**  | `subscribe(listener)` → an **idempotent** `Unsubscribe`                                       |
| **Queue**         | `loadQueue(entries, {startAtId})`, `enqueue`, `enqueueNext`, `removeFromQueue`, `clearQueue`, `moveInQueue`, `jumpTo`, `setUpcoming`, `setRepeat`, `setShuffle` |
| **Transport**     | `play`, `pause`, `togglePlay`, `stop`, `seek`, `seekBy`, `next`, `previous`, `setVolume`, `setMuted`, `toggleMute`, `setRate` |
| **History**       | `goBack()`, `goForward()` — both return `false` at the ends rather than throwing                |
| **A-B repeat**    | `markAbStart()`, `markAbEnd()`, `clearAbRepeat()`                                             |
| **Tracks**        | `selectQuality`, `selectAudioTrack`, `selectSubtitleTrack(id, slot)`                          |
| **Frames**        | `stepFrames(count)`                                                                            |
| **Display**       | `enterFullscreen`, `exitFullscreen`, `toggleFullscreen`, `enterPictureInPicture`, `exitPictureInPicture`, `captureFrame` |
| **Lifecycle**     | `replaceEngine(build)`, `openSource(source, {autoplay})`, `destroy()`                          |

`getSnapshot()` exists so a UI can read everything it needs in one call rather than subscribing to
eight values and rendering eight times.

### The authority split

> **The engine's report is authoritative for what the media element owns. The controller's state is
> authoritative only for what it cannot own.**

The element owns volume, mute, rate and the **primary** subtitle slot — it has `textTracks`, and
fighting it produces a UI that disagrees with the picture. The controller owns the queue, history,
A-B repeat and the **secondary** subtitle slot, because the element has no concept of any of them.

### `replaceEngine`

```ts
await controller.replaceEngine(() => buildEngine(kind, options));
```

Three deliberate properties: `build` is a **factory**, so the engine's lifetime stays in one place;
the old engine is destroyed **before** the new one is built, so two engines are never answering one
element; and nothing is loaded across the swap — queue, history, resume, volume, rate and A-B all
survive it, because they belong to the controller and always did. It emits `state-changed` with
`reason: "engine-replaced"`, which is explicitly *not* a `reducePlayback` slug — it did not happen
to the media, it happened to the player.

### Resume, history and A-B

Three small, pure modules drive them. Their constants, all named:

| Module     | Constants                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------- |
| `resume`   | `MIN_RESUME_SECONDS = 10`, `COMPLETION_TAIL_SECONDS = 30`, `PROGRESS_WRITE_INTERVAL_SECONDS = 5` |
| `history`  | `DEFAULT_HISTORY_CAPACITY = 50`                                                                |
| `abRepeat` | `MIN_AB_GAP_SECONDS = 0.25`                                                                    |
| time       | `COMPLETION_THRESHOLD = 0.95`, `RESUME_MIN_PROGRESS_SECONDS = 30`, `LIVE_EDGE_TOLERANCE = 12`   |

They are exported as **namespaces** (`resume.decideResume`), not as bare functions, because
`shouldRecordProgress` and `isCompleted` are names that would otherwise collide with everything.

---

## 7. Subtitles

A standalone package. It parses text; it does not know what a video is.

### The pipeline, in order

```
bytes ──▶ 1. decode ──▶ 2. detect ──▶ 3. parse ──▶ 4. sanitise ──▶ timeline ──▶ media-ui
```

**1. Decode** — `decodeSubtitleBytes(bytes, filename?, options?)`. Order: an explicit
`options.encoding`, then a BOM (`FF FE` UTF-16LE, `FE FF` UTF-16BE, `EF BB BF` UTF-8 — UTF-32 is
deliberately *not* recognised), then UTF-8, and then — on any U+FFFD — a retry as latin1/windows-1252
with a `"legacy-encoding"` warning. That last step is what makes a decade of `.srt` files from a
Windows machine readable.

**2. Detect** — `detectSubtitleFormat(content, filename)`. **Content first**, extension only as a
fallback. Content wins because a `.txt` containing SRT, an `.srt` containing ASS and a `.vtt`
containing SRT are all things that exist in the world. The answer `"unknown"` is returned rather
than guessed at.

**3. Parse** — `parseSubtitle(content, options): Result<ParsedSubtitle, MediaError>`. An error is
reserved for input that *cannot* produce a document: an empty file, a bitmap format (PGS, VobSub),
or a file that is plainly not subtitles. **A file with zero cues is a success with warnings** —
"this subtitle file has no cues" and "this file is not a subtitle file" are different facts and the
user is owed the difference.

**4. Sanitise** — the security boundary. See § 8.

### The output shape

A `Cue` is `{ id, index, start, end, rawText, segments, text, styleName?, style?, layer?,
position?, alignment?, isComment, source, … }`. Cues are active over `[start, end)`.

`segments` is a **closed tree** of `SubtitleSegment`, whose type names are
`text · bold · italic · underline · strike · color · font · class · voice · lang · ruby · linebreak ·
karaoke · timestamp`. A styled segment wraps `children: readonly SubtitleSegment[]` rather than
carrying a flat string, and a colour segment carries a **validated** CSS colour.

`rawText` is untrusted markup and **must never be rendered**. `text` is the plain-text projection.
The tree is the only thing that reaches the screen, and it reaches it as React elements.

### Limits

From `sanitize.ts` (`SubtitleLimits`; defined there to avoid an import cycle), all overridable per
call:

| Limit                  | Value   | Effect when exceeded                                            |
| ---------------------- | ------- | --------------------------------------------------------------- |
| `maxCueTextLength`     | 4 096   | The cue text is truncated; warning `"truncated-text"`.           |
| `maxNestingDepth`      | 8       | Deeper nesting is **flattened, not dropped** — it becomes transparent; warning `"too-deep"`. |
| `maxSegmentsPerCue`    | 256     | The rest of the cue is discarded; warning `"too-many-segments"`. |
| `maxCues`              | 20 000  | The parser stops reading; warning `"truncated-cues"`.            |
| `maxWarnings`          | 64      | The rest are summarised in one `"too-many-warnings"`.            |

Flattening rather than dropping at `maxNestingDepth` is the choice worth noting: a hostile file
cannot hide text by nesting it nine deep, and an innocent file with a stray tag still shows its
words.

A byte-level cap sits on the way *in*, outside this package: `MAX_SUBTITLE_BYTES = 16 MiB`, enforced
in Rust's `luma-media::limits` and mirrored in `packages/platform/src/security/limits.ts`.

### Two subtitles, independently styled

`DualSubtitleTimeline` returns a `DualSubtitleState { primary, secondary }`, and each side is a
`SubtitleLine = { role, cues, style, cssVariables }`. The two are separate cue lists with separate
style objects, rendered as two separate layers with their own size, position and style — **not two
strings concatenated**. That is what the design brief asks for and it is structural here: there is no
code path that could concatenate them, because there is no function that takes two lines and returns
one.

---

## 8. Subtitle security

> **A subtitle file is untrusted input.** § 68 is explicit: never `innerHTML` a fragment of ASS or
> VTT.

The sanitiser is ~1 900 lines and its whole job is to make that impossible rather than unlikely:

- **It never produces markup.** Its output is a typed tree. There is no string of HTML anywhere in
  the package, and therefore no code path to `innerHTML`.
- **It never re-parses already-tokenised text.** A decoded `&lt;script&gt;` becomes a *text*
  segment — it has already been tokenised, so it is data, not a tag. This closes the
  decode-then-reinterpret hole that makes naive sanitisers bypassable.
- **Unknown tags, unknown attributes, `javascript:` URLs, event handlers and non-whitelisted colours
  are dropped.** It fails closed: an unrecognised construct is removed, never passed through on the
  assumption that the renderer will handle it.
- **Every loop is bounded**, by the table in § 7.

The test that proves it is the ASS fixture in `pnpm fixtures`: `styled.ass` contains real styling
tags, a deliberately hostile-looking brace sequence, and a `Comment:` line — and the E2E test asserts
that the styled words are on screen, that `{`, `\i1` and `\c&H0000FF&` are **not**, and that the
comment line never appears at all.

---

## 9. FFmpeg — desktop only

**TypeScript never spawns a process.** `packages/platform/src/contracts/media-tools.ts` states the
contract: there is deliberately no generic `run(command, args)`, only named operations with
structured parameters. The argv is built in Rust.

| Operation            | Command            | Used for                                                     |
| -------------------- | ------------------ | ------------------------------------------------------------ |
| Probe                | `probe_media`      | The `probeEngine: "ffprobe"` case → `probeFromFfprobe`.      |
| Remux                | `start_remux`      | Container change with `-c copy`. Keeps subtitles and extra audio. |
| Transcode            | `start_transcode`  | Codec change, by fixed preset.                               |
| Thumbnail / waveform | `generate_thumbnail`, `generate_waveform` | Library art and Music Mode.        |

The browser builds get `probeFromBrowser` — duration and dimensions only, no codecs, marked
`partial`. That is why the web player knows less about a file than the desktop one, and why the
capability record has an `unknown` level rather than a `false` one.

### Process discipline

Every invocation begins `-nostdin -hide_banner -loglevel error` and an explicit
`-protocol_whitelist` derived from the caller's declared network access.

- **No shell, ever.** Every argument is a separate `OsString`. There is no command string to inject
  into.
- **Input and output must be absolute**, and a leading `-` is refused — so an output path named `-y`
  cannot be read as the overwrite flag, and neither can a file named `--help`.
- **`-map` arguments come from `u32`s** formatted as `-map 0:<n>`, which cannot express anything
  other than a stream selector.
- **The transcode preset is an enum**, never a caller-supplied `-preset` string or quality number:
  `H264Balanced` (libx264 medium, CRF 20, yuv420p, AAC 192k, MP4), `H264Small` (slow, CRF 26, AAC
  128k), `Vp9Balanced` (libvpx-vp9 CRF 32, libopus 128k, WebM).
- **The binary is resolved without consulting `PATH`** — a `PATH` entry is attacker-influenced. Known
  install locations only, resolved once at startup, so a directory becoming writable mid-session
  cannot change what runs next.
- **`-protocol_whitelist` excludes `concat`, `subfile`, `data` and `pipe`, and `-safe 0` is never
  passed.** A playlist is attacker-influenced input that ffmpeg parses; `concat:/etc/passwd` inside
  an M3U would turn a thumbnail job into a file disclosure (§ 69).
- **`redact_path`** replaces every path Luma passed in with a pseudonym before stderr is returned,
  logged or shown — so a job failure can be pasted into a bug report without leaking the user's
  directory structure (§ 88).

Timeouts are bounded: `PROBE_TIMEOUT_SECS = 30`, `CONVERSION_TIMEOUT_SECS = 7 200`. `cancel_job`
cancels, and the job's lifecycle is tracked in `tool_run.rs` so a cancelled job's process is actually
reaped.

### How a local file reaches the engine

There is deliberately **no loopback HTTP server**. `luma-stream`'s `MediaRegistry` maps a canonical
path inside a granted root to an opaque id, and `luma://media/<id>` is served in-process with
`Range` support. The renderer never holds a path, so there is no traversal to guard against, and
nothing binds a port, so there is nothing for a hostile page on `127.0.0.1` to reach.

`packages/platform/src/desktop/media-url.ts` mints the URL through `register_media` per call and
deliberately does **not** cache it: `MediaRegistry::clear` runs when playback ends, so a remembered
id would resolve to nothing on the next queue entry. A `FileHandleSource` is **declined** rather
than converted — there is no path to register — and declining is a supported answer in the
`LocalSourceResolver` contract.

The same input rules are written twice, in `@luma/platform` and in `luma-media`, and that is not
duplication to tidy away. The TypeScript copy runs in the same context as the code it protects and
is removed by anything that can execute there; the Rust copy **is** the boundary. Where they differ,
the Rust one is stricter, and a Rust test pins the shared constants against the TypeScript
declarations so they cannot drift.
