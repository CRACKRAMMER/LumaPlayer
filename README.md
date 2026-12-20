English | [简体中文](README.zh-CN.md)

# Luma

Audio and video use separate playback elements with one queue. The shared controls use a local PrismDesign archive. See the [integration notes](docs/PLAYER_V1.zh-CN.md).

A local audio/video player and media library. The Web/PWA and Tauri 2 apps for Android, Windows,
macOS, and Linux share one player and UI. Android opens File/Blob media in the WebView; desktop uses
the native path registry and media tools. See the [v1 refactor notes](docs/PLAYER_V1.zh-CN.md) for
the verified scope.

Luma plays what you already have. There is no account, no upload, no telemetry, and no request that
carries a filename anywhere.

```
apps/web  ──┐
            ├──▶  apps/shared UI ──▶  @luma/media-ui ──▶ @luma/ui ──▶ @luma/tokens
apps/desktop┘
            └──▶  @luma/player-core ──▶ @luma/media-core
                  @luma/library-core ──┘
                          ▲
                  @luma/platform  (the only layer that knows which build it is)
```

---

## Status

Local release candidate, 2026-12-20. See [known limitations](docs/KNOWN_LIMITATIONS.md).

| Check | Scope |
| --- | --- |
| `pnpm verify` | GitHub archive verification, ESLint, type checking, styles and unit tests |
| `pnpm test:e2e` | Chromium playback, file handles, portrait layout, subtitles, queues and playback tools |
| `cargo test --workspace --locked` | Rust workspace tests from `src-tauri` |
| Linux | Arch Linux x86_64, KDE Wayland, AppImage |
| Android | [Locally signed universal APK](releases/README.md) for ARM64 and x86_64. ARM64 hardware testing is pending |
| Windows and macOS | Build jobs configured. Installation and playback still require validation |
| Firefox and Safari | Firefox 153 passed a portrait navigation and WebM smoke test. Safari is unverified |

---

## Quickstart

**Requirements**

| Tool      | Version                | Needed for                          |
| --------- | ---------------------- | ----------------------------------- |
| Node      | ≥ 22 (26.8.2 verified) | everything                          |
| pnpm      | 12.4.1                 | the workspace                       |
| Rust      | ≥ 1.93 (1.93.1 verified)| the desktop build only             |
| ffmpeg    | ≥ 9 (9.0.1 verified)   | test fixtures; desktop media tooling |
| webkit2gtk-4.1 | 2.52.6            | the desktop build on Linux          |

```bash
pnpm install

pnpm dev              # the web app          → http://localhost:5173
pnpm dev:showcase     # the component workbench → http://localhost:5174
pnpm desktop:dev      # the Tauri app (opens a window)
```

There is no build step before `dev`: the packages export TypeScript source and Vite transpiles it
directly. `pnpm build` exists for a production bundle, not for the inner loop.

### Verify

```bash
pnpm verify           # verify:prism + lint + typecheck + styles:check + test
pnpm test:e2e         # Playwright — needs `pnpm fixtures` first (see below)
```

The E2E fixtures are generated rather than committed — they are real media, and a repository that
carries a 6-second video is a repository that carries a binary nobody can review:

```bash
pnpm fixtures         # writes ./fixtures from deterministic ffmpeg invocations
pnpm test:e2e
```

`scripts/generate-fixtures.mjs` builds three files from `testsrc2` and `sine` with `-bitexact` and
a single thread, so the same bytes come out on any machine that has the same ffmpeg. An H.264 MP4
that every browser plays, a VP9 WebM that follows it in a queue, an MPEG-2 MKV that **no** browser
can decode, a WebVTT file, an SRT file, an ASS file with real styling tags and a comment line, an
M3U playlist, and a `.txt`. `fixtures/manifest.json` names each one and says which strings must and
must not appear on screen when it is rendered.

---

## What is in the box

### Applications

| Path             | What it is                                                                              |
| ---------------- | --------------------------------------------------------------------------------------- |
| `apps/web`       | The PWA. Installable, themable, no service worker (see limitations).                     |
| `apps/desktop`   | The same `App` component over a Tauri adapter. Native dialogs, `luma://` media, ffprobe. |
| `apps/showcase`  | The component workbench. Not a marketing site — where the design system is developed and stressed. |

### Packages

| Package               | What it is                                                                                              | React? |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ------ |
| `@luma/shared`        | Zero-dependency primitives: `Result`, guards, ids, clock, logger, ring buffer, error envelope.            | no     |
| `@luma/tokens`        | 31 design tokens, the CSS generated from them, and the light/dark/system runtime.                         | no     |
| `@luma/ui`            | The design system: 29 accessible, themeable components. **Knows nothing about Luma.**                     | yes    |
| `@luma/media-core`    | The media domain: sources, tracks, metadata, containers, codecs, capability descriptors, M3U, errors.     | no     |
| `@luma/player-core`   | Headless playback: state machine, engine interface, web/HLS/DASH engines, controller, queue, events.      | no     |
| `@luma/subtitles`     | A standalone subtitle engine: SRT, WebVTT, ASS/SSA, LRC, cue timeline, delay, dual-subtitle composition.  | no     |
| `@luma/library-core`  | The library domain: repositories, items, folders, progress, history, playlists, scanning, jobs, cache.    | no     |
| `@luma/media-ui`      | Media-aware components: player surface, controls, timeline, subtitle overlay, library grid, music mode.   | yes    |
| `@luma/platform`      | The adapters. **The only layer that knows whether Luma is in a browser or inside Tauri.**                 | no     |

`@luma/ui`, `@luma/player-core`, `@luma/subtitles` and `@luma/library-core` are each usable on their
own, by a project that has never heard of Luma. That is enforced by the lint, not promised by the
docs — see below.

---

## The architecture, in one rule

**A lower layer may never import a higher one, and the lint refuses the build if it tries.**

```
tokens  ←  ui  ←  media-ui  ←  apps
media-core  ←  player-core  ←  platform adapters  ←  apps
media-core  ←  library-core  ←  platform storage adapters  ←  apps
```

Four consequences worth stating outright:

- **`@luma/ui` cannot see media, players, platforms or apps.** The brief is strictest about this
  one: a design system that knows what a video is, is not a design system.
- **`@luma/media-ui` cannot see Tauri, storage or routing.** It renders a player; it does not know
  where the bytes came from.
- **`@luma/player-core` cannot see React.** UI and playback are decoupled at the type level.
- **No package imports an app.**

These are `no-restricted-imports` blocks in [`eslint.config.js`](eslint.config.js), one self-contained
union per file set. They are a **build-time** guarantee: `pnpm lint` fails, not a reviewer.

---

## Scripts

| Script                | What it does                                                        |
| --------------------- | ------------------------------------------------------------------- |
| `pnpm dev`            | Web app, port 5173.                                                  |
| `pnpm dev:showcase`   | Component workbench, port 5174.                                      |
| `pnpm desktop:dev`    | `tauri dev` — the desktop window.                                    |
| `pnpm desktop:build`  | Builds the desktop frontend. Add `pnpm --filter @luma/desktop tauri:build` for a bundle. |
| `pnpm build`          | Packages, then web, then showcase.                                   |
| `pnpm verify`         | `verify:prism && lint && typecheck && styles:check && test`. The gate.               |
| `pnpm test`           | Vitest across six projects.                              |
| `pnpm test:e2e`       | Playwright against built apps in a real browser.                     |
| `pnpm fixtures`       | Generate the E2E media with ffmpeg.                                  |
| `pnpm styles:check`   | Compile the design system's stylesheet with the real Tailwind compiler. |
| `pnpm icons`          | Generate native and web icons from `src-tauri/icons/luma.svg`.                     |
| `pnpm format`         | Prettier.                                                            |
| `pnpm clean`          | Remove build output and caches.                                      |

---

## Documentation

| Document                                           | Read it for                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)     | The layers, the dependency rules, the package boundaries.                 |
| [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md)   | Tokens, themes, contrast, and how to use `@luma/ui` in your own project.  |
| [`docs/MEDIA_PIPELINE.md`](docs/MEDIA_PIPELINE.md) | Source → plan → engine → state, and the subtitle pipeline end to end.     |
| [`docs/PLATFORM.md`](docs/PLATFORM.md)             | What the browser can do, what only the desktop can, and why.              |
| [`docs/SECURITY.md`](docs/SECURITY.md)             | Every boundary, every limit, and what is *not* defended.                  |
| [`docs/TESTING.md`](docs/TESTING.md)               | The six Vitest projects, the architecture tests, and the E2E harness.     |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)       | The toolchain, and the decisions forced by TypeScript 7 being a Go binary.|
| [`docs/PACKAGING.md`](docs/PACKAGING.md)           | Building and shipping the web and desktop artifacts.                      |
| [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) | What is missing, what is unverified, and what was cut on purpose.  |

---

## Security posture, in brief

Luma opens files it did not create and documents it did not write. The full account is in
[`docs/SECURITY.md`](docs/SECURITY.md); the shape of it is:

- **The renderer never executes anything it composed.** There is no `exec`, no shell, and no
  string-interpolated command line anywhere in the desktop build. Media tools are invoked through a
  structured argument builder in Rust that takes a fixed argument list, and the arguments are never
  a string a caller can extend.
- **The renderer never holds a local path.** Local media is served over a custom `luma://` scheme by
  **opaque id**, so there is no traversal to guard against and no `file://` URL to leak.
- **Subtitles are parsed, never injected.** A `.ass` file is untrusted input; its tags become
  structured runs and are rendered as elements. No subtitle content reaches `innerHTML`.
- **Everything an attacker controls has a limit.** Subtitle size, playlist size, drop size, sniff
  length, fetch timeout — each is a named constant with a stated reason rather than a number that
  seemed large enough. (Redirect count is not one of them: Luma never performs the fetch, so that
  bound belongs to the browser or media element that does. `SECURITY.md` § 3 says so rather than
  implying otherwise.)
- **No telemetry, and no path ever leaves the machine.** Not in a request, not in a log line, not in
  a job-failure diagnostic.

---

## License

MIT.
