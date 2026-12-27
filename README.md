English | [简体中文](README.zh-CN.md)

# Luma

[Download Luma](https://github.com/CRACKRAMMER/LumaPlayer/releases/latest) · [Packaging](docs/PACKAGING.md) · [Platform support](docs/PLATFORM.md)

Luma is a local audio and video player with a media library. The Web/PWA and Tauri 2 apps for Android, Windows, macOS and Linux share a queue and controls. View the queue beside the player on a wide screen. On a phone in portrait mode, video takes the place of album art. Linux also supports native playback through libmpv.

Local playback requires no account. Luma has no telemetry and does not upload local media. Opening a remote URL or stream contacts the relevant media servers.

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

**v0.2.0** · [Known limitations](docs/KNOWN_LIMITATIONS.md) · [Continuous integration](https://github.com/CRACKRAMMER/LumaPlayer/actions)

| Platform | Package | Validation scope |
| --- | --- | --- |
| Linux | x86_64 AppImage | Arch Linux, KDE Wayland, native playback and desktop integration |
| Android | Signed ARM64 and x86_64 APK | x86_64 emulator. ARM64 device testing pending |
| Windows | x64 installer | Build and package inspection. Installation and playback pending |
| macOS | Apple Silicon DMG | Build and package inspection. Installation and playback pending |
| Web | Browser and PWA | Automated Chromium and WebKit checks. Safari testing pending |

The player uses `@luma/media-ui`. For optional PrismDesign controls, use the [verified GitHub 1.1.0 archive](vendor/README.md).

---

## Quickstart

**Requirements**

| Tool      | Version                | Needed for                          |
| --------- | ---------------------- | ----------------------------------- |
| Node      | 22.13+ / 24 / 26+ (26.15.1 verified) | everything                          |
| pnpm      | 12.31.0                 | the workspace                       |
| Rust      | 1.96.0 (1.96.0 verified)| native builds             |
| ffmpeg    | 9 (9.0.1 verified)   | test fixtures; desktop media tooling |
| webkit2gtk-4.1 | 2.52.6            | the desktop build on Linux          |

```bash
pnpm install --frozen-lockfile

pnpm dev              # the web app          → http://localhost:5173
pnpm dev:showcase     # the component workbench → http://localhost:5175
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
| `pnpm dev:showcase`   | Component workbench, port 5175.                                      |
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

## Privacy and security

Desktop access comes from a system picker, a drop or launch arguments. Manage saved access separately from playback history. When saving access is disabled, new grants last for the current session. Remove personal paths and URLs with credentials before sharing diagnostics. See the [security notes](docs/SECURITY.md).

## License

The application source uses the [MIT license](LICENSE). Bundled components retain their [own licenses](docs/THIRD_PARTY.md).
