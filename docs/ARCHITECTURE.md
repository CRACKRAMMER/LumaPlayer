> English | [简体中文](ARCHITECTURE.zh-CN.md)

# Luma — Architecture

> The layers, the dependency rules, and why each boundary is where it is.

---

## 1. The shape

```
                            ┌──────────────────────────────────────┐
                            │              apps/                   │
                            │   web   ·   desktop   ·   showcase   │
                            └──────────────────────────────────────┘
                                          │
              ┌───────────────────────────┼───────────────────────────┐
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │  @luma/       │          │  @luma/        │          │  @luma/        │
      │  media-ui     │          │  player-core   │          │  library-core  │
      └───────────────┘          └────────────────┘          └────────────────┘
              │                           │                           │
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │   @luma/ui    │          │ @luma/         │          │  @luma/        │
      │               │          │ media-core     │          │  platform      │
      └───────────────┘          └────────────────┘          └────────────────┘
              │                           │                           │
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │ @luma/tokens  │          │  @luma/shared  │          │    src-tauri   │
      └───────────────┘          └────────────────┘          │    (Rust)      │
                                                             └────────────────┘
```

Read it as **four independent spines** that meet only in an application:

- **Design spine** — `tokens → ui → media-ui → apps`
- **Playback spine** — `shared/media-core → player-core → platform adapters → apps`
- **Library spine** — `library-core → platform storage adapters → apps`
- **Text spine** — `@luma/subtitles` stands alone; it is imported by `media-ui` and by apps, and
  imports nothing but `shared`.

The point of four spines rather than one stack is that **none of them can reach the others**. A
change to the design system cannot break playback; a change to the media domain cannot break the
library; and neither can reach a platform SDK.

---

## 2. Dependency Rules

**A lower layer may never import a higher one.** This is not a convention — it is
`no-restricted-imports` in [`eslint.config.js`](../eslint.config.js), and `pnpm lint` fails when it
is violated.

| File set                                        | May **not** import                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Every** package (9)                           | `@luma/web`, `@luma/desktop`, `@luma/showcase` — and the relative spelling `../../../apps/*` — no package reaches into an application. |
| `player-core`, `media-core`, `subtitles`, `library-core` | `react`, `react-dom`, `react/*`, `@luma/ui`, `@luma/media-ui`, `@luma/platform`, `@tauri-apps/*`, `zustand`, `hls.js`, `dashjs` |
| `media-ui`                                      | `@tauri-apps/*`, `@luma/platform`, `@luma/library-core`, `react-router*`, `@tanstack/react-router`                                |
| `ui`                                            | `@luma/media-ui`, `@luma/player-core`, `@luma/media-core`, `@luma/platform`, `@luma/library-core`, `@luma/subtitles`, `@tauri-apps/*`, `zustand`, `hls.js`, `dashjs` |

The brief is strictest about `@luma/ui`, and the rule is the strictest one: a design system that
knows what a video is, is not a design system. `@luma/ui` may import `react`, `react-dom`,
`@luma/tokens` and its own primitives. Nothing else.

### Why these are written as unions, not as additions

```js
{
  files: ["packages/ui/src/**/*.{ts,tsx}"],
  rules: {
    "no-restricted-imports": ["error", { patterns: [NO_MEDIA_IMPORTS, NO_APP_IMPORTS] }],
  },
}
```

In ESLint's flat config, two matching objects that both set `no-restricted-imports` do **not**
merge: the later definition **replaces** the earlier one outright. So each block is a
self-contained union, and `NO_APP_IMPORTS` is restated in every one of them rather than being
declared once in a general block.

**A generic block placed after a specific one silently deletes the boundary.**
[`tests/architecture/boundaries.test.ts`](../tests/architecture/boundaries.test.ts) exists because
of this: it runs the *real* config over synthetic snippets and asserts each refusal — and asserts
**first** that the config parses TypeScript and TSX at all, because both historical silent failures
made every rule below it vacuous.

---

## 3. Why the boundaries are where they are

### `@luma/ui` does not know about media

It has 29 components: buttons, fields, toggles, overlays, layout, feedback. None of them takes a
`MediaSource`, a cue, or a track. It is a design system that a React project which has never heard
of Luma can install and use — see
[DESIGN_SYSTEM.md § 8](DESIGN_SYSTEM.md#8-using-lumaui-in-a-project-that-has-never-heard-of-luma).

### `@luma/media-ui` does not know about platforms

It renders a player surface, controls, a timeline, a subtitle overlay and a library grid. It does
**not** know whether the bytes came from a `blob:`, a `luma://` id, or an `https://` URL — it takes a
`<video>` element or a ref, and the app decides what goes in it. It cannot import `@tauri-apps/*` or
`@luma/platform`, so "the desktop build needs a slightly different player" is not a mistake it can
make.

### `@luma/player-core` does not know about React

The state machine is a reducer over plain data. The controller is a class with a `subscribe`. Both
are testable in Node with no DOM, which is why 1 978 of the repository's tests — the `core` and
`architecture` Vitest projects, the only two configured with `environment: "node"` — run without a
jsdom in sight. UI and playback are decoupled at the *type* level, not by convention.

### `@luma/platform` is the only layer that knows which build it is in

One interface, three implementations. Everything platform-shaped — storage, dialogs, drag and drop,
media tools, window chrome, launch arguments — arrives through it, and an application injects it.
A core package that reached for `@luma/platform` directly would make the adapter pointless, which is
why `@luma/platform` is on the headless packages' forbidden list too.

### `src-tauri` is behind an opaque-id boundary

The renderer never holds a local path. Rust holds a registry that maps a canonical path inside a
user-granted root to a random opaque id, and serves the bytes over a custom `luma://` scheme. The
renderer asks for a *media id*; it cannot express "the file next to that one" because there is no
path in the request to modify. See [SECURITY.md](SECURITY.md) and [MEDIA_PIPELINE.md § 9](MEDIA_PIPELINE.md#9-ffmpeg--desktop-only).

---

## 4. The package inventory

| Package               | Depends on                                                    | Job                                                                                    |
| --------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@luma/shared`        | nothing                                                       | `Result`, guards, ids, clock, logger, ring buffer, structured error envelope.            |
| `@luma/tokens`        | nothing                                                       | 31 tokens, the CSS generated from them, the theme runtime.                              |
| `@luma/ui`            | `tokens`, React, Radix                                       | The design system.                                                                      |
| `@luma/media-core`    | `shared`                                                      | The media domain: sources, tracks, containers, codecs, capabilities, M3U, metrics.       |
| `@luma/player-core`   | `shared`, `media-core`                                        | The state machine, the engine interface, the three engines, the controller.              |
| `@luma/subtitles`     | `shared`                                                      | Four parsers, the sanitiser, the cue timeline, dual-subtitle composition.                |
| `@luma/library-core`  | `shared`, `media-core`                                        | Repositories, items, folders, progress, history, playlists, scanning, jobs, cache.       |
| `@luma/media-ui`      | `ui`, `tokens`, `media-core`, `player-core`, `subtitles`, React | Player surface, controls, timeline, subtitle overlay, library grid, music mode.         |
| `@luma/platform`      | `shared`, `media-core`, `library-core`                        | The six contracts and their web, desktop and memory implementations.                     |

`@luma/shared` imports nothing. That is what lets `player-core` and `library-core` be used in a
worker, in Node, and in a test without a DOM.

### The four standalone packages

`@luma/ui`, `@luma/player-core`, `@luma/subtitles` and `@luma/library-core` are each usable by a
project that has never heard of Luma. That is a requirement of the brief, and each is structured for
it:

- `@luma/ui` — no media, no platform, no global state. Subpath exports so a consumer pays for what
  it uses.
- `@luma/player-core` — no React, no bundler-visible streaming dependency (hls.js and dash.js are
  **injected**), no platform SDK.
- `@luma/subtitles` — parses text. It does not know what a video is.
- `@luma/library-core` — no storage engine of its own; the repository is an interface.

---

## 5. The composition root

An application builds one object and passes it down:

```ts
// apps/web/src/lib/session.ts
export interface LumaSession {
  readonly platform: PlatformAdapter;
  readonly library: LibraryService;
  readonly scanner: LibraryScanner;
  readonly scanStatus: …;
  readonly player: PlayerFrame;
  dispose(): Promise<void>;
}
```

```tsx
// apps/web/src/main.tsx
mount(createSession({ platform: createWebPlatformAdapter() }));

// apps/desktop/src/main.tsx — the entire difference
const platform = await createDesktopPlatformAdapter();
mount(createSession({ platform, resolveLocalSource: createLocalSourceResolver() }));
```

`apps/desktop` has **two source files**. It imports `@luma/web`'s `App`, `mount`, `createSession`,
its screens and its stylesheets; the only thing it supplies is a platform adapter and a local-source
resolver. The whole desktop build is a different answer to two questions.

`App` takes the session as a **prop** rather than importing one, and that is the mechanism: nothing
below the shell can tell which adapter it got. If the shell imported its own session, the two builds
would need two shells, and the second one is where they start to disagree.

---

## 6. Cross-cutting decisions

| Decision                                                                  | Why                                                                                                                                                  |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **pnpm workspaces, no Turborepo**                                          | The workspace graph already orders builds topologically. A second tool would add a cache and a config file to buy nothing.                              |
| **One version catalog** (`pnpm-workspace.yaml`, `catalog:`)                | A version bump happens in exactly one place. Packages write `"catalog:"`, never a range.                                                                |
| **Packages export TypeScript source** via `exports`                        | Vite and Vitest consume it directly, so there is **no per-package build step in the dev loop**. `tsc` is typecheck-only. `publishConfig` rewrites the entries to `dist/` for the day they are published. |
| **Streaming libraries are injected, never imported**                       | `createHlsEngine({ hls: Hls })`. A headless package that imported `hls.js` would drag a bundler-visible dependency into every consumer — and the lint blocks the import so the injection cannot quietly become one. |
| **The engine's report is authoritative for what the element owns**         | Volume, mute, rate and the primary subtitle slot live in the `<video>`. Fighting the element produces a UI that disagrees with the picture.            |
| **"One command, one event"**                                               | A forwarded engine report is emitted only when it differs. A stream where one user action produces two events cannot be built on.                       |
| **`SupportLevel` is three-valued**                                         | `supported` / `unsupported` / `unknown`. "Unknown" is a real answer and is never collapsed to `false`.                                                 |
| **`supports(level)` is "unknown means try it"**                            | Attempting and failing produces an error the user can read; refusing produces a control that looks permanently broken.                                  |
| **One stylesheet per app**                                                 | `apps/*/src/styles.css` imports `@luma/media-ui/styles.css`, which imports `@luma/ui/styles.css`. Two stylesheets in one app would make the cascade depend on which import the bundler reached first. |
| **The Rust workspace is separate from the pnpm workspace**                 | `src-tauri/Cargo.toml` is the Cargo root. `cargo test --workspace` runs from there.                                                                     |

---

## 7. The Rust side

```
src-tauri/
  Cargo.toml                  workspace root + the `luma-desktop` app package
  crates/luma-media/          argv · tool · limits · path · url · redact · error
  crates/luma-stream/         registry · range
  src/main.rs                 two lines
  src/lib.rs                  wiring: plugins, scheme, setup, invoke_handler (195 lines)
  src/protocol.rs             the `luma://` handler (518 lines)
  src/commands/               mod · library · media · documents · system — 23 commands
  src/state.rs                the media registry, the job table, the session directory
  src/tool_run.rs             process execution, cancellation, deadlines
```

**The security-critical logic lives in crates that do not depend on Tauri.** `cargo test -p
luma-media` needs no system libraries. Behind a `tauri` dependency these guards could only be tested
on a machine that can link a GUI — so, in practice, never in CI. That is why `argv.rs` (1 131 lines
of argument construction and input guards) is in a library crate rather than in the shell.

`#![forbid(unsafe_code)]` and `#![warn(missing_docs)]` are set in `lib.rs`.

### The command boundary

Every command takes a typed request struct. **A path is only ever acted on if it is inside a
directory the user selected in a native dialog** — roots are granted only by
`library::pick_and_grant_folder`, whose picker runs in Rust, and `is_within_granted_root`
canonicalises so a symlink out of the tree fails the check rather than only a `..`.

There is deliberately **no generic `run(command, args)`** on the TypeScript side. `MediaToolsContract`
exposes named operations with structured parameters, and the argv is built in Rust from typed fields.
There is no function anywhere in the boundary that accepts a command as text.

---

## 8. Where to read next

| Question                                              | Document                                     |
| ----------------------------------------------------- | -------------------------------------------- |
| How do tokens become utilities?                        | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)         |
| How does a file become a picture?                      | [MEDIA_PIPELINE.md](MEDIA_PIPELINE.md)       |
| What does the desktop do that the browser cannot?      | [PLATFORM.md](PLATFORM.md)                   |
| What is defended, and what is not?                     | [SECURITY.md](SECURITY.md)                   |
| How is any of this tested?                             | [TESTING.md](TESTING.md)                     |
| What is missing?                                       | [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) |
