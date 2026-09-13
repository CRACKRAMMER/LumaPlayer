> English | [简体中文](TESTING.zh-CN.md)

# Luma — Testing

> Six Vitest projects, an architecture suite that runs the real lint config, 17 Playwright tests
> against a real browser, and 173 Rust tests that need no GUI.

---

## 1. The six layers

```
  unit            packages/*/src/**/*.test.ts              no DOM, no browser, fast
  component       packages/*/src/**/*.test.tsx             jsdom, real React, no layout
  architecture    tests/architecture/**                     the real ESLint config, over snippets
  integration     tests/integration/**                     two real pieces, wired together
  e2e             e2e/**                                   Chromium, real media, real layout
  rust            src-tauri/**                             the security boundary, no GUI needed
```

Each layer answers a question the one below it cannot. That is the rule for whether a test belongs
in a given layer: **if jsdom could answer it, it does not belong in Playwright**, and if a unit test
could answer it, it does not belong in jsdom.

---

## 2. The Vitest projects

`vitest.config.ts` defines six projects. **145 files, 3 209 tests, all passing**, in about 13
seconds.

| Project        | Environment | Files | Tests | What it covers                                                                    |
| -------------- | ----------- | ----- | ----- | ---------------------------------------------------------------------------------- |
| `core`         | `node`      | 55    | 1 897 | `shared`, `tokens`, `media-core`, `player-core`, `subtitles`, `library-core`         |
| `architecture` | `node`      | 4     | 81    | The dependency boundaries, the Tauri config, the web manifest, the theme boot script |
| `platform`     | `jsdom`     | 31    | 473   | `@luma/platform` — the contracts and all three adapters                              |
| `ui`           | `jsdom`     | 50    | 695   | `@luma/ui` and `@luma/media-ui`                                                      |
| `apps`         | `jsdom`     | 4     | 56    | `apps/*/src` — the showcase sections and the pages behind the web app                |
| `integration`  | `jsdom`     | 1     | 7     | Cross-package wiring that no single package owns                                     |

`core` is the largest by a wide margin, and that is the architecture paying off: the state machine,
the parsers, the sanitiser, the repository and the token schema are all testable in Node with no DOM,
because none of them may import React.

```bash
pnpm test                       # everything
pnpm vitest run --project ui    # one project, in a quarter of a second
pnpm test:coverage              # the same run with v8 coverage
```

**There are no coverage thresholds.** `--coverage` is a tool for looking, not a gate that can be
satisfied by a number.

### Setup files

`scripts/test-setup.ts` — shared by the four jsdom projects:

| Polyfill                              | Because                                                              |
| ------------------------------------- | --------------------------------------------------------------------- |
| `@testing-library/jest-dom/vitest`    | Matchers, plus `cleanup()` and `vi.restoreAllMocks()` in `afterEach`.  |
| `window.matchMedia`                   | The theme and reduced motion both read it.                            |
| `ResizeObserver`, `IntersectionObserver` | Radix and `VirtualList` construct them on mount.                   |
| `setPointerCapture` and friends       | Drag interactions in sliders and splitters.                            |
| `scrollIntoView`                      | The command palette and the menus.                                     |
| `HTMLMediaElement.play/pause/load`    | **Stubs.** They resolve. No decoding happens in jsdom.                 |
| `URL.createObjectURL`                 | Returns `blob:luma-test/<n>`; `revokeObjectURL` is a no-op.             |

The header says it plainly: *"Anything stubbed here is marked so tests never mistake a stub for a
passing assertion about real playback."* Real playback is asserted in Playwright, where a real engine
exists.

`scripts/platform-test-setup.ts` is one line — `import "fake-indexeddb/auto"` — and it is not a mock.
It is a real IndexedDB with the same transaction model, the same auto-commit when the microtask queue
drains mid-transaction, and the same structured-clone rules. That matters because the hardest thing
about writing this repository is that **an `await` inside a transaction ends it**, and a test double
that quietly permitted that would let exactly the bug the repository must not have pass review.

---

## 3. The architecture suite

Four files, and they are the ones that guard the guarantees nothing else can.

### `boundaries.test.ts` — 56 tests, running the real config

It imports the **real** `eslint.config.js`, runs `ESLint.lintText` over synthetic snippets (never
written to disk), and asserts each refusal:

| Group                        | Refuses                                                                                                     | Still allows                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `@luma/ui` reusability       | `@tauri-apps/*`, `@luma/media-core`, `@luma/player-core`, `@luma/media-ui`, `@luma/platform`, `@luma/library-core`, `@luma/subtitles`, `@luma/web`, `@luma/desktop`, `zustand`, `hls.js`, `dashjs` | `react`, `react-dom`, `@luma/tokens`                   |
| `@luma/media-ui`             | `@tauri-apps/*`, `@luma/platform`, `@luma/library-core`, `react-router-dom`, `@tanstack/react-router`, `@luma/web` | `react`, `@luma/ui`, `@luma/tokens`, `@luma/media-core`, `@luma/player-core` |
| Headless cores               | `react`, `@luma/ui`, `@luma/media-ui`, `@luma/platform`, `@tauri-apps/*`, `zustand`                            | `@luma/shared`, `@luma/media-core`                     |
| Every package                | `@luma/web`, `@luma/desktop`, `@luma/showcase`, `../../../apps/*`                                              | —                                                       |

Two assertions exist because of **things that actually went wrong**:

- **`the config parses the files it is pointed at` runs first**, checking that a `.ts` and a `.tsx`
  snippet parse without a syntax error. Both historical silent failures made every rule below it
  vacuous — a config that cannot parse the file it is linting reports no violations, and a suite that
  only asserted refusals would pass while the boundary was gone.
- **`refuses React subpath imports, which a bare-name group would miss`** — `react/jsx-runtime` is
  not caught by a group entry of `"react"`.

### `tauri-config.test.ts`

The dev URL's port matches what `apps/desktop/vite.config.ts` pins; `strictPort` is on; the frontend
dist path is right; the before-commands name the right pnpm filter. And:

> **`allows the media scheme its own handler serves`** — the CSP's `media-src` must include `luma:`,
> matching what `protocol.rs` serves. A CSP that omits the scheme the app serves its own media from
> produces a player that works in dev and shows a black rectangle in a release build.

### `web-manifest.test.ts`

The manifest's `theme_color` and `background_color` are read from `@luma/tokens` rather than
hard-coded. Every icon the manifest names exists at its declared pixel size. A maskable icon exists.
Both 192 and 512 are declared. The manifest and the Apple touch icon are linked from `index.html`.
**No orphan PNG is left in `public/`.**

### `theme-boot.test.ts`

The pre-paint theme script is the **same** script in every entry point — so a fix applied to one app
and not the other fails the build.

---

## 4. Integration

`tests/integration/theme-boot.test.ts`, 7 tests, and the name is the whole scope: it runs the actual
inline boot script from `index.html` against a real storage and asserts the round trip — *writes the
attribute the app reads, from the key the app writes*; sets nothing when nothing is stored; ignores a
stored value that is not a mode; survives storage being blocked.

It is integration rather than unit because the two halves live in different files in different
languages of intent: a string in an HTML file, and a `THEME_STORAGE_KEY` in a TypeScript package.
Nothing in either package's own suite can check that they agree.

---

## 5. End to end

`pnpm test:e2e` — Playwright 1.63, one Chromium project, 17 tests in about 24 seconds.

```bash
pnpm fixtures     # first: the media is generated, not committed
pnpm test:e2e
```

| File                  | Tests | What only a browser can answer                                                        |
| --------------------- | ----- | -------------------------------------------------------------------------------------- |
| `web-app.spec.ts`     | 4     | Boots with **nothing** on the console; the theme survives a reload; the manifest and every icon it names are served; there is no service worker. |
| `playback.spec.ts`    | 7     | Real H.264 playback; seeking; a styled ASS subtitle on screen with its tags absent; an undecodable codec with **no** retry button; a multi-file drop that plays the right one first. |
| `showcase.spec.ts`    | 6     | The grid is a grid; the list is a list; the subtitle overlay sizes against the player's box in two layers; the tokens reach computed styles. |

### Why these are not jsdom tests

Three of the claims are *measurements*, and jsdom reports every box as zero:

- **The library grid is virtualised**, and virtualisation is a function of the box. In jsdom the
  grid is 0×0 and the window is meaningless; in a browser it has a real height, so the window the
  test measures is the one a user gets.
- **The subtitle overlay sizes its text in `cqh`** against the player's own container. A container
  query unit has no meaning in a document with no layout engine.
- **The tokens are read off real computed styles.** A custom property that is defined but never
  applied resolves to nothing in a browser — which is precisely the failure
  `scripts/check-styles.mjs` exists to catch one layer down.

### The fixtures are generated

`scripts/generate-fixtures.mjs` builds them from `testsrc2` and `sine` with `-bitexact` and
`-threads 1`, so the same bytes come out on any machine with the same ffmpeg. Three media files:

| File               | Codec                        | Why it exists                                                |
| ------------------ | ---------------------------- | -------------------------------------------------------------- |
| `direct-play.mp4`  | H.264 baseline + AAC, 6 s    | Every browser plays it. The baseline for "playback works".      |
| `alternate.webm`   | VP9 + Opus, 4 s              | The **second** queue entry. Distinguished by its duration.      |
| `undecodable.mkv`  | MPEG-2 video + MP2, 2 s      | No browser can decode it. The error path, tested for real.      |

Plus `subtitles/sample.vtt`, `srt` and `styled.ass`, a `playlist.m3u`, a `notes.txt`, and
`manifest.json` — which names each file, its expected duration, and the strings that **must** and
**must not** appear on screen when it renders.

The `styled.ass` assertions are the sanitiser's work, checked on screen: the styled words are
present and `{`, `\i1` and `\c&H0000FF&` are absent, and the `Comment:` line never appears at all.

### Two harness accommodations, both deliberate

- **`--autoplay-policy=no-user-gesture-required`.** A real drop is user activation; a `dispatchEvent`
  from `page.evaluate` grants none. This is a harness accommodation and not a product change, and
  `playwright.config.ts` says so in a comment.
- **`workers: 1`, `fullyParallel: false`.** The two `webServer` entries are shared. Parallel workers
  would race for them.

`trace: "retain-on-failure"` and `screenshot: "only-on-failure"` are on, so a failure in CI leaves
something to look at.

`e2e/support/luma.ts` holds the shared harness: `fixture()` reads the manifest and returns bytes plus
a MIME type; `dropFiles()` builds a **real** `DataTransfer` inside the page and dispatches a real
`DragEvent`; `watchConsole()` collects console errors and page errors. The last one is why a missing
favicon was caught — the boot spec asserts zero console errors, and a 404 for `/favicon.ico` is one.

---

## 6. Rust

```bash
cd src-tauri && cargo test --workspace
```

**173 tests, 0 failed.** 66 in `luma-desktop`, 71 in `luma-media`, 36 in `luma-stream`.

The point of the split is that **`cargo test -p luma-media` needs no system libraries**. Behind a
`tauri` dependency these guards could only be tested on a machine that can link a GUI — so, in
practice, never in CI.

The Rust test **names are the security guarantees**, written as full sentences. From `protocol.rs`:

```
traversal_attempts_yield_nothing
percent_encoding_is_not_decoded
an_over_long_id_is_refused_without_being_hashed
nothing_executable_is_ever_a_content_type
a_range_past_the_end_is_refused_with_the_length
a_large_file_is_cut_to_one_response
```

From `argv.rs`:

```
no_request_would_let_ffmpeg_read_a_concat_list
a_shell_metacharacter_stays_inside_one_argument
a_path_that_would_be_read_as_an_option_is_refused
remote_access_widens_the_whitelist_without_adding_concat
```

Reading `cargo test -- --list` is the fastest way to see what the boundary actually promises.

`cargo clippy --workspace --all-targets` is clean.

---

## 7. The design system's own check

`pnpm styles:check` is not a test suite; it is a verification step, and it is in `pnpm verify`.

It compiles the **real** stylesheet with the **real** Tailwind compiler, from a temp directory, over a
probe document with one utility per bridged token. Then it asserts:

- every expected utility exists **and points at its own token** — **60 utilities across 22 tokens**
- no self-reference (`--color-x: var(--color-x)`), which is "the only thing standing between that
  one-word regression and a very confusing afternoon"
- the bridge is spelled `@theme reference inline`
- exactly one `@import "tailwindcss"` and one `@import "@luma/tokens/css"`
- tokens actually reached the output
- **the design system was scanned recursively** — two probes, from `components/button/button.tsx`
  and `components/feedback/toast.tsx` (two directories down), which only appear if `@source "./"`
  survives

The last one fails *independently* of the first, and that independence is what proves the scan
recurses rather than merely happens.

---

## 8. What is deliberately not covered

| Thing                                             | Why, and where it is recorded                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------ |
| Dragging a handle with a mouse                    | jsdom has no layout; a synthetic drag would assert the handler, not the drag. |
| An `<img>`'s `onError` for cover art              | There is no image to fail to load in jsdom.                              |
| The desktop window's `alwaysOnTop`, and delivery of a real `luma://opened` event | No Tauri runtime in jsdom. A green suite here says the adapter **asks** correctly, not that the shell answers. |
| The OS drag itself on the desktop                  | Tauri never delivers a `DataTransfer` to the WebView. A green run says the classification and the reads are right, not that dragging a file onto the window works. |
| The refusal wire format against Rust's serialiser  | Asserted against a hand-written literal; see [SECURITY.md § 10](SECURITY.md#10-what-is-not-defended). |
| Canvas taint and cross-origin capture             | Only detectable at runtime — a pre-check would add a way to be wrong without catching the real case. |
| Firefox, WebKit, Windows, macOS                    | **NOT VERIFIED.** Not installed, and not available.                      |

---

## 9. The completion definition (§ 109)

| Requirement          | Command              | State                                  |
| -------------------- | -------------------- | -------------------------------------- |
| Lint                 | `pnpm lint`          | ✅ clean                                |
| Typecheck            | `pnpm typecheck`     | ✅ clean — root plus 11 workspace projects |
| Unit tests           | `pnpm test`          | ✅ 145 files / 3 209 tests              |
| Component tests      | `pnpm vitest run --project ui` | ✅ 50 files / 695 tests       |
| E2E                  | `pnpm test:e2e`      | ✅ 17 tests                             |
| Production web build | `pnpm build`         | ✅                                      |
| Desktop build        | `pnpm desktop:build` + `cargo build` | ✅ frontend and Rust compile; **the bundle is NOT VERIFIED** |
| Clean git tree       | `git status`         | ✅                                      |

`pnpm verify` is `lint && typecheck && styles:check && test`, in that order. It is the Lint and
Typecheck rows above, then the stylesheet bridge of § 7 — which this table does not list — and then
`pnpm test`, which runs every Vitest project, so the Component tests row is covered inside it rather
than by a gate of its own.
