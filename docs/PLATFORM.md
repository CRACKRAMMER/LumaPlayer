> English | [简体中文](PLATFORM.zh-CN.md)

# Luma — Platform

> What a browser can do, what only the desktop can, and why the difference is a fact about the
> platform rather than a feature that has not been written yet.

---

## 1. One interface, three implementations

```
                    ┌──────────────────────────────┐
                    │        PlatformAdapter       │
                    │  kind · capabilities         │
                    │  storage    dialogs          │
                    │  dragDrop   system           │
                    │  mediaTools scanning         │
                    │  diagnostics() dispose()     │
                    └──────────────────────────────┘
                          ▲            ▲            ▲
             createWebPlatform   createDesktop   createMemory
                Adapter()        PlatformAdapter  PlatformAdapter
                                  ()  (async)
```

`PlatformKind = "web" | "desktop" | "memory"`. An application composes exactly one and injects it;
nothing below the composition root can tell which.

The barrel exports **types and pure guards only** — deliberately no backend. An app that imports
`@luma/platform` for a type should not thereby pull a browser's IndexedDB code into its bundle.
The four entry points are `.`, `./web`, `./memory` and `./desktop`.

The two factories differ in one way that matters: the web one is **synchronous** and the desktop one
is **async**, because two of the desktop adapter's fields are facts about this machine that only Rust
knows — whether ffprobe was found, and what the operating system is (`info`, which decides how `~` is
expanded and whether a folder is case-insensitive).

### The memory adapter

Not a mock and not a test double: a real, complete adapter whose storage is in memory. It is what
the `platform` and `integration` test projects run against, and it is why the library's behaviour
can be tested without a browser.

---

## 2. The capability map

`PlatformCapabilities` is a flat record of `boolean`s, and every `false` is deliberate. Three of
them are `false` on the desktop and mean three different things.

| Capability            | Web                      | Desktop            | Why                                                                                     |
| --------------------- | ------------------------ | ------------------ | --------------------------------------------------------------------------------------- |
| `directoryScanning`   | `showDirectoryPicker` present | **yes**       | The web uses the File System Access API; the desktop walks a granted root in Rust.        |
| `persistentStorage`   | `indexedDB` present      | **yes**            | Both are IndexedDB. See § 4.                                                             |
| `nativeDialogs`       | no                       | **yes**            | The web has `<input type=file>` and `showOpenFilePicker`; the desktop has the OS dialogs. |
| `revealInFolder`      | **no**                   | **yes**            | A browser tab has no file manager. Not "not yet implemented" — a capability of a different platform. |
| `notifications`       | `Notification` present   | **no** ⚠️          | Work not done, not a platform fact. See § 5.                                             |
| `mediaControls`       | `navigator.mediaSession` | **no** ⚠️          | Work not done.                                                                           |
| `alwaysOnTop`         | **no**                   | **yes**            | A browser tab cannot pin itself above other windows.                                     |
| `launchArguments`     | **no**                   | **yes**            | A browser tab is not started by double-clicking a file.                                  |
| `singleInstance`      | **no**                   | **no** ⚠️          | Preferable and not implemented. See § 5.                                                 |
| `proxiedNetwork`      | **no**                   | **no**             | True on both, and correct on both. See § 6.                                              |
| `probeEngine`         | `"browser"`              | `"ffprobe"`        | The single most consequential difference. See § 3.                                       |

The three ⚠️ rows are worth separating from the rest. `notifications` and `mediaControls` are `false`
on the desktop because **nobody has written them**, and the code says so in as many words. Writing
them is work; the capability flags would flip. By contrast `revealInFolder: false` on the web,
`alwaysOnTop: false` on the web and `launchArguments: false` on the web are **not** work items — they
are what a browser is.

---

## 3. Probing: the difference that changes the product

A browser cannot read a media file's codecs, bitrates or embedded subtitle tracks. **There is no
API for it.** `probeFromBrowser` returns duration and dimensions and marks the result `partial: true`.

That single fact is why "Analyse in detail" is a desktop affordance rather than a button that does
nothing, and why the capability record has an `unknown` level rather than a `false` one. The web
player genuinely does not know whether it can play a file until it tries — which is exactly why
`supports(level)` is specified as "**unknown means try it**". Attempting and failing produces an
error the user can read; refusing produces a control that looks permanently broken.

The desktop runs ffprobe through the Rust bridge and gets the real answer: codecs, profiles, bit
rates, stream languages, chapters, embedded subtitle tracks.

---

## 4. Storage

Both platforms report `kind: "indexeddb"`, and both use `IndexedDbLibraryRepository`.

The `StorageContract` admits `"sqlite"` as a `StorageKind` — the shape of an adapter that keeps the
library in a file next to the media. **It does not exist**, and `packages/platform/src/desktop/`
says so in as many words: this is the one place where the honest thing is to report what is there
rather than what the contract allows for.

On the desktop, if `indexedDB` is absent the adapter falls back to `createMemoryPlatformAdapter()`'s
storage and reports `persistentStorage: false`. A desktop whose library vanishes when the window
closes is a bad outcome; a desktop that will not start is a worse one.

The web adapter mints **pseudo-paths** for directory handles, prefixed `WEB_ROOT_PREFIX = "/@luma-fsa"`.
A location under that prefix names a handle in that session's registry and **nothing else** — it is
never handed to the operating system, and it does not survive a reload. Handles do not survive a
reload either, which is why re-granting a folder is a normal part of the web flow rather than a bug
report.

---

## 5. Launching, single instance, and "open with"

### The desktop

`lib.rs`'s `setup` reads `std::env::args_os()`, skips the first entry, keeps the ones that are files,
and hands them to `open_paths` — which grants each file's parent directory as a root. The renderer
collects them once via `take_startup_media` (a **pull**, which clears).

After startup, files arrive over the `luma://opened` event. `DesktopLaunch.subscribe` is the
`LaunchContract` implementation. **URL arguments are not supported — paths only.**

### Single instance: not implemented

`singleInstance: false` on both platforms. A second launch opens a second window rather than routing
its file into the running one. The brief (§ 四十九) prefers the second behaviour, and the adapter
records the gap rather than hiding it: **§ 四十八's "open with" is satisfied without it**, because
`luma movie.mkv` does open and play the file. What is missing is the *routing* of a second launch
into an existing window.

This is the one place `tauri-plugin-single-instance` would be added, and it is listed in
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

### The web

A browser tab is not started by double-clicking a file, and there is no second instance to route to.
Both are `false` because they are not things a browser tab does.

---

## 6. `proxiedNetwork` is `false`, and that is load-bearing

Neither adapter proxies a fetch. The capability exists on the contract for one reason, stated in
`desktop/capabilities.ts`:

> The day a proxy exists — a localhost server for a codec the WebView cannot decode (§ 十四) — this
> must become `true` in the same commit, or the SSRF review will be done on the wrong side of the
> boundary.

**There is no localhost streaming server.** No HTTP server crate, no port, no token, no lifecycle.
Local media reaches the player through the custom `luma://` scheme instead, served in-process from a
registry, which means nothing binds a port and there is nothing for a hostile page on `127.0.0.1` to
reach.

The brief permits a localhost proxy when a fallback is needed. Luma does not have one, and the flag
that would have to change in the same commit that adds one is already there waiting.

---

## 7. The `luma://` scheme

```
luma://media/<id>          WebKitGTK, WKWebView
http://luma.localhost/media/<id>   WebView2
```

The `localhost` host segment is stripped rather than required, because the three webviews disagree
about whether to send it. Registered with
`register_asynchronous_uri_scheme_protocol` **before** the app is built.

`media_id_from_uri` accepts exactly the segments `["media", id]` and nothing else.
`is_well_formed_id` requires: starts with `m`, then ASCII lowercase hex, length 2–64
(`MAX_ID_CHARS`). **Percent-encoding is never decoded** — a request containing `%` is not an id with
an encoding, it is someone trying `%2e%2e%2f` and hoping the handler decodes before it validates.
Not decoding removes the question.

The id resolves through `AppState::resolve_media`, and the registry is the only thing that can turn
it back into a path. The renderer never holds one.

| Response | When                                                                            |
| -------- | ------------------------------------------------------------------------------- |
| `200`    | The whole file.                                                                  |
| `206`    | A range request, with `Content-Range`.                                            |
| `416`    | A range past the end, with `Content-Range: bytes */<total>`.                      |
| `404`    | An unknown id, or a file that cannot be read.                                     |
| `500`    | A short read — the file shrank mid-response — rather than a truncated `206`.      |

Only `bytes=` ranges are parsed; a multi-range request is deliberately treated as `Whole`.
`MAX_RESPONSE_BYTES = 8 MiB` caps a single response, because Tauri's protocol API takes a
materialised body — answering a 40 GB file with one would allocate 40 GB.

Every response carries `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. Content
types come from a **closed table**; everything not in it is `application/octet-stream`. That matters
more than it looks: `luma://` is an origin the app's own scripts run in, so a `.html` file renamed to
`.mkv` is one content-sniffing decision away from execution.

---

## 8. Drag and drop

The `DragDropContract` has one method — `subscribe(handler)` — and both adapters implement it.

**Web.** `WebDragDropAdapter` attaches DOM listeners. `dragover` calls `preventDefault()`, and that
call is load-bearing: without it the browser navigates to the dropped file. The adapter reads the
bytes, bounds them, and classifies each object.

**Desktop.** `DesktopDragDropAdapter` — Tauri intercepts the OS drag, so `target` is always
`"window"` and there is no `"player"` case to handle. A read has a 30-second cap
(`READ_TIMEOUT_MS`), because a drop promise that never settles holds a `DataTransfer` alive.

Both produce the same `DropPayload`:

```ts
{ target, media: PickedFile[], subtitles: PickedSubtitle[],
  playlists: PickedPlaylist[], rejected: RejectedDrop[], text?: string }
```

`DROP_REJECTION_REASONS = ["unsupported-type", "oversize", "blocked-scheme", "unreadable"]`.

**The platform classifies; the app decides.** The platform reads the bytes and reports what each
object *is*. What should happen next depends on state the platform must not hold — is something
playing, is there a queue, is a second subtitle slot free — so that decision lives in the app
(`apps/web/src/lib/use-drops.ts`, a pure function over a payload). The brief's own example is the
rule: dropping a `.srt` onto a playing video adds it as a subtitle rather than replacing the video.

---

## 9. The desktop application

Two source files. `apps/desktop/src/main.tsx` is the whole of it:

```ts
const platform = await createDesktopPlatformAdapter();
mount(createSession({ platform, resolveLocalSource: createLocalSourceResolver() }));
```

No `try`/`catch` — if the shell cannot start, there is no app.

`createLocalSourceResolver()` is the one seam that is not on `PlatformAdapter`, because it belongs
to `player-core`: the engine asks "what URL should I load for this local file?" and the desktop
answers with `luma://media/<id>`. It handles `kind === "file"` only. A `FileHandleSource` is
**declined** — `undefined` — never converted, because there is no path to register; and declining is
a supported answer in the `LocalSourceResolver` contract, not a failure.

The media URL is **deliberately not cached**. `MediaRegistry::clear` runs when playback ends, so a
remembered `luma://media/<id>` would resolve to nothing on the next queue entry. Re-asking
re-registers and returns the same id.

---

## 10. The web application

- **Manifest.** `name "Luma"`, `display "standalone"`, `theme_color` and `background_color` read
  from the design tokens, three icons of which one is `maskable`.
  [`tests/architecture/web-manifest.test.ts`](../tests/architecture/web-manifest.test.ts) pins the
  colours against `@luma/tokens`, checks every named icon exists at its declared pixel size, and
  fails if a `public/` PNG is left unreferenced.
- **Pre-paint theme.** An inline script reads `localStorage["luma.theme"]` and writes
  `data-theme` before the first paint. `tests/architecture/theme-boot.test.ts` asserts the script is
  the *same* script in every entry point, so a fix applied to one and not the other fails the build.
- **No service worker.** The PWA is installable and **not** offline-capable. This is recorded rather
  than approximated, and `e2e/web-app.spec.ts` asserts the absence so the documentation and the
  build cannot drift apart.

---

## 11. Platform verification status

| Platform                | Status                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| Linux x86_64 (Arch)     | ✅ verified — the whole suite, the web build in Chromium, and `cargo build` / `cargo test`     |
| Windows                 | ⚠️ **NOT VERIFIED** — no machine. `cfg`-gated code paths and the WebView2 URI shape are unexercised. |
| macOS                   | ⚠️ **NOT VERIFIED** — no machine. The WKWebView URI shape and `minimumSystemVersion 10.15` are unexercised. |
| Firefox                 | ⚠️ **NOT VERIFIED** — not installed.                                                           |
| WebKit / Safari         | ⚠️ **NOT VERIFIED** — not installed.                                                           |
| The Tauri **bundle**    | ⚠️ **NOT VERIFIED** — the frontend builds and the Rust workspace compiles; no installer has been produced or run. |

§ 81 requires that a platform the development machine cannot test be recorded as **NOT VERIFIED**
rather than approximated. This table is that record, and it is repeated in
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) and `PROJECT_STATUS.md`.
