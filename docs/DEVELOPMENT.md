> English | [简体中文](DEVELOPMENT.zh-CN.md)

# Luma — Development

> The toolchain, the decisions it forced, and how to work in this repository.

---

## 1. Getting running

```bash
pnpm install

pnpm dev              # web app            → http://localhost:5173
pnpm dev:showcase     # component workbench → http://localhost:5175
pnpm desktop:dev      # the Tauri window   → http://localhost:5174
```

There is **no build step before `dev`**. The packages export TypeScript source through their
`exports` maps and Vite transpiles it directly, so editing `packages/ui/src/button/button.tsx` is
live in the running app with no intermediate compile. `pnpm build` exists for a production bundle,
not for the inner loop.

### Requirements

| Tool           | Version                   | Needed for                             |
| -------------- | ------------------------- | --------------------------------------- |
| Node           | 22.13+ / 24 / 26+ (26.8.2 verified)    | everything                              |
| pnpm           | 12.31.0                    | the workspace                           |
| Rust           | ≥ 1.96 (1.96.0 verified)  | `pnpm desktop:*`, `cargo test`          |
| ffmpeg         | ≥ 9 (9.0.1 verified)      | `pnpm fixtures`; desktop media tooling  |
| webkit2gtk-4.1 | 2.52.6                    | the desktop build on Linux              |

`packageManager` is pinned in `package.json`, so a mismatched pnpm refuses to run rather than
producing a subtly different lockfile.

> **If pnpm is not on your `PATH`:** this machine has it at `~/.local/bin/pnpm`, added to `~/.zshrc`.
> A non-interactive shell does not read that file, so a script needs
> `export PATH="$HOME/.local/bin:$PATH"` before any `pnpm` or `npx` call.

### The gate

```bash
pnpm verify     # lint && typecheck && styles:check && test
```

Run it before every commit. It is what CI would run if there were a CI.

---

## 2. The toolchain, and what it forced

Versions live in exactly one place: the `catalog:` block in
[`pnpm-workspace.yaml`](../pnpm-workspace.yaml). Packages write `"catalog:"` and never a range, so a
bump happens once.

| Tool           | Version | Note                                                                      |
| -------------- | ------- | -------------------------------------------------------------------------- |
| TypeScript     | 7.0.2   | The **native Go port** — see below.                                         |
| Vite           | 8.3.0   | Rolldown-based.                                                             |
| Vitest         | 5.0.0   | Six projects; see [TESTING.md](TESTING.md).                                 |
| React          | 19.3.0  |                                                                             |
| ESLint         | 10.10.0 | Flat config.                                                                |
| Tailwind       | 4.3.3   | The compiler as a binary as well as a Vite plugin.                          |
| Playwright     | 1.63.0  | Chromium 1243.                                                            |
| Rust / Cargo   | 1.96.0  | Edition 2021.                                                               |

### TypeScript 7 is a Go binary, and that has consequences

TypeScript 7.0.2 is the native port. It exposes **no compiler API**, which means:

1. **`typescript-eslint` cannot be installed.** It drives that API, and its peer range (`<6.1.0`)
   excludes this compiler in any case. ESLint therefore runs `@babel/eslint-parser`, configured with
   `babelrc: false`, `configFile: false` and explicit `parserOpts.plugins` — the only combination
   that skips `@babel/core` and calls `@babel/parser` directly.
2. **`tsc` owns type correctness; ESLint owns syntax and boundaries.** The rule set is syntax rules,
   React rules, and architectural import boundaries. No type-aware lint rules exist, and none can.
3. **The boundary rules depend on the parser working.** A config that silently stops parsing
   TypeScript reports no violations and looks green. That is why
   [`tests/architecture/boundaries.test.ts`](../tests/architecture/boundaries.test.ts) asserts first
   that the config parses `.ts` and `.tsx` at all — and why it exists at all.

### Tailwind v4 scans from the working directory

Tailwind finds classes by scanning the build's working directory and **ignores `node_modules`** —
which is exactly how every workspace package is reached. So each package that owns components
declares its own source:

```css
@source "./";
@source not "./**/*.test.{ts,tsx}";
```

Without it, the components compile, ship, render, and arrive **unstyled**, with a green build and
nothing in the log. `scripts/check-styles.mjs` compiles the real stylesheet with the real compiler
and probes for exactly this.

### Install scripts are denied by default

`pnpm-workspace.yaml` sets `allowBuilds: { "@parcel/watcher": false }`. It is Tailwind's optional
native file watcher, and without it Tailwind falls back to polling — which this repository never
does, because `pnpm styles:check` compiles once and exits.

---

## 3. Repository conventions

### Formatting

Prettier, with **double quotes** in JS and TS. `pnpm format` writes; `pnpm format:check` is the gate.
There is no debate to have: run the formatter.

### Logging

`no-console` allows `console.warn` and `console.error` and nothing else. If you want to see
something, use the app; if you want to report something, use `@luma/shared`'s logger.

### Lint

`eslint .`, and the output is clean — no errors, no warnings. The script does not pass
`--max-warnings=0`, so a warning would not fail the run by itself; the bar is still zero, and the
tree currently meets it. **Do not add an eslint-disable.** If a rule is wrong, the rule is what
changes, with a reason; if a `@ts-expect-error` is genuinely needed, it carries the reason on the
same line.

### Commits

Conventional commits: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`.

Commits that say `update stuff`, `fix things` or `final` are not accepted, and neither is one giant
commit for a whole milestone. A commit should be reviewable on its own — if the message needs the
word "and" twice, it is probably two commits.

End commit messages with:

```
Co-Authored-By: Claude Code <noreply@anthropic.com>
```

### Code

The rules the brief sets and this repository keeps:

- **No `any` abuse.** `unknown` plus a guard; the strict flags are on for a reason.
- **No giant components, stores, Rust command modules or switches.** If a file needs a table of
  contents, it needs splitting.
- **No copy-paste.** Two call sites that look alike are a signal, not a pattern.
- **No magic numbers.** Every constant that a reader would have to look up gets a name and a comment
  saying *why that value* — see the limits tables in [SECURITY.md](SECURITY.md).
- **No empty `catch`.** A caught error is handled, rethrown, or turned into a value.
- **No `TODO` pretending to be an implementation**, and no placeholder UI masquerading as done.
- **No casually disabled lint and no `ts-ignore`.**

Strictness is not decoration here: `noUncheckedIndexedAccess` is why the parsers are written as they
are, and `verbatimModuleSyntax` is why every type-only import says `import type`.

---

## 4. Working in the workspace

### Adding a dependency

Add the version to the `catalog:` block in `pnpm-workspace.yaml`, then reference it as `"catalog:"` in
the package that needs it. **Never hard-code a range in a package.**

Before adding a dependency at all, check which package may have it. `@luma/ui` cannot have `zustand`;
the headless cores cannot have `react`. The lint will tell you, but knowing first saves a round trip.

### Adding a package

1. Create `packages/<name>/package.json` with a `name`, a `description`, an `exports` map pointing at
   `./src/index.ts`, `publishConfig` rewriting those entries to `dist/`, and `build`/`typecheck`
   scripts.
2. Add its `tsconfig.json` extending `tsconfig.base.json`.
3. Add its path to the root `tsconfig.json`'s references.
4. **Add its boundary rules to `eslint.config.js`** — as a self-contained union, most-specific last.
   Remember the flat-config rule from [ARCHITECTURE.md § 2](ARCHITECTURE.md#2-dependency-rules): a
   repeated `no-restricted-imports` key **replaces** rather than merges, so a generic block placed
   after a specific one silently deletes the boundary.
5. Add a case to `tests/architecture/boundaries.test.ts`.

### Adding a component to `@luma/ui`

1. `src/components/<family>/<name>.tsx`, with a header comment saying what it is and **why it is
   shaped that way** — the existing components are the template.
2. Export it from `src/index.ts` **and** add a subpath to the `exports` map.
3. Use tokens, never raw values. If you need a value that does not exist, add a token first
   ([DESIGN_SYSTEM.md § 9](DESIGN_SYSTEM.md#9-adding-a-token)).
4. `focus-visible`, not `focus`. `aria-invalid` for errors, never a data attribute.
5. A test beside it. If it can be tested in jsdom, it should be.

### Adding a Tauri command

1. Typed request struct in `src-tauri/src/commands/`.
2. Register it in the **single** `invoke_handler` in `lib.rs`.
3. Validate every input — a path against the granted roots, a URL against `assert_fetchable_source`.
4. Put anything reusable and security-critical in `crates/luma-media` or `crates/luma-stream`, where
   it can be tested without a GUI.
5. A test whose **name is the guarantee**, in a sentence.

---

## 5. The scripts

| Script              | What it does                                                                  |
| ------------------- | ------------------------------------------------------------------------------ |
| `pnpm verify`       | `lint && typecheck && styles:check && test`. The gate.                          |
| `pnpm lint` / `lint:fix` | ESLint over everything.                                                    |
| `pnpm typecheck`    | `tsc -p . --noEmit` then every workspace project.                              |
| `pnpm test`         | All six Vitest projects. `pnpm vitest run --project ui` for one.                |
| `pnpm test:coverage`| The same run with v8 coverage. No thresholds — a tool for looking.              |
| `pnpm test:e2e`     | Playwright. **Needs `pnpm fixtures` first.**                                    |
| `pnpm fixtures`     | Generate the E2E media with ffmpeg. Not committed — it is real video.           |
| `pnpm styles:check` | Compile the design system's stylesheet with the real Tailwind compiler.         |
| `pnpm icons`        | Generate native and web icons from `src-tauri/icons/luma.svg`.                                |
| `pnpm build`        | Packages (topologically), then web, then showcase.                              |
| `pnpm desktop:build`| The desktop frontend, into `apps/desktop/dist`. `tauri build` for a bundle.     |
| `pnpm clean`        | Remove build output and caches.                                                 |

### Regenerating the token stylesheet

`packages/tokens/src/tokens.css` is generated **and committed**:

```bash
LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens
```

If you edit `schema.ts` and do not regenerate, `css.test.ts` fails. That is the point.

---

## 6. Debugging

### A component renders unstyled

Almost always `@source`. Check `packages/ui/src/styles.css` still has `@source "./"`, then run
`pnpm styles:check` — it names the missing utility.

### The desktop window is blank

Check the port. `apps/desktop/vite.config.ts` pins **5174** with `strictPort: true` and
`tauri.conf.json`'s `devUrl` must match. `tests/architecture/tauri-config.test.ts` asserts they
agree; a second Vite instance holding the port would otherwise be the cause and would look like a
Tauri failure.

### `pnpm test:e2e` fails with a missing fixture

Run `pnpm fixtures`. The media is generated rather than committed, deliberately.

### A Rust test will not compile

`cargo test --workspace` must be run from **`src-tauri/`** — that is the Cargo workspace root. There
is no `Cargo.toml` at the repository root, and running it there fails with "could not find
`Cargo.toml`".

### The theme flashes on load

The inline script in `index.html` is what prevents it, and it runs before React. If it stopped
working, `tests/architecture/theme-boot.test.ts` should have caught it — it asserts the script is the
same one in every entry point.

---

## 7. Reading order

If you are new to this repository: **[ARCHITECTURE.md](ARCHITECTURE.md)** first for the shape, then
the document for whatever you are about to touch, then the code. Every module in this repository has
a header comment that explains why it is shaped the way it is, and they are worth reading — they
record decisions that are otherwise invisible and would be re-litigated by the next person.
