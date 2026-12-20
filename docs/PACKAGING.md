> English | [简体中文](PACKAGING.zh-CN.md)

# Luma — Packaging

> Building and shipping the two artifacts, and an honest account of what has and has not been
> produced.

---

## 1. What ships

| Artifact           | Built by                              | Output                       | State                       |
| ------------------ | ------------------------------------- | ---------------------------- | --------------------------- |
| **Web / PWA**      | `pnpm build:web`                      | `apps/web/dist`              | ✅ built and served          |
| **Component workbench** | `pnpm build:showcase`            | `apps/showcase/dist`         | ✅ built                     |
| **Desktop frontend** | `pnpm desktop:build`                | `apps/desktop/dist`          | ✅ built                     |
| **Desktop bundle** | `pnpm --filter @luma/desktop tauri:build` | `src-tauri/target/release/bundle/` | ⚠️ **NOT VERIFIED** |

The workbench is not a product; it is built because it is served by the E2E suite.

---

## 2. The web build

```bash
pnpm build:web
# → apps/web/dist
```

A static directory. Any host that serves files will do — there is no server component, no API, no
database, and nothing to configure. `pnpm --filter @luma/web preview` runs it locally on port 4173,
which is what the E2E suite does.

**Requirements for a host:**

| Requirement                        | Why                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| Serve over **HTTPS** (or localhost) | The File System Access API (`showDirectoryPicker`) requires a secure context. Without it, the library cannot add a folder. |
| Correct `Content-Type` for `.webmanifest` | Some hosts serve it as `text/plain`, and the browser refuses it.            |
| `Range` support for `blob:`-less paths | Only relevant if you host media, which Luma does not.                         |

### What is in the build

- **The PWA manifest** — `name "Luma"`, `display "standalone"`, `start_url "/"`, `scope "/"`,
  `orientation "any"`, `categories ["video","music","entertainment"]`, and colours read from the
  design tokens (`#09090b` for both `theme_color` and `background_color`).
- **Three icons** — `/icon-192.png` (192, `any`), `/icon-512.png` (512, `any`), and
  `/maskable-512.png` (512, **`maskable`**). Plus `/apple-touch-icon.png`, linked from the HTML.
  Run `pnpm icons` to regenerate the web and native icons from `src-tauri/icons/luma.svg`.
- **An inline pre-paint theme script** in `index.html`, which reads `localStorage["luma.theme"]` and
  writes `data-theme` before the first paint.
- **Sourcemaps** (`sourcemap: true`), targeting `es2022`.

### What is not in the build

**No service worker.** The app is installable and **not** offline-capable. This is a recorded
limitation and not an oversight: `e2e/web-app.spec.ts` asserts that zero service workers are
registered, so the day one is added, the test fails and this document gets updated with it.

---

## 3. The desktop build

```bash
pnpm desktop:build                                       # the frontend only
pnpm --filter @luma/desktop tauri:build                  # the frontend, then the bundle
```

`tauri build` runs the `beforeBuildCommand` itself, so the second form is the whole thing.

### Configuration

`src-tauri/tauri.conf.json`:

| Key                  | Value                                     |
| -------------------- | ----------------------------------------- |
| `productName`        | `Luma`                                     |
| `identifier`         | `app.luma.desktop`                         |
| `frontendDist`       | `../apps/desktop/dist`                     |
| `devUrl`             | `http://localhost:5174`                    |
| `beforeDevCommand`   | `pnpm --filter @luma/desktop dev`          |
| `beforeBuildCommand` | `pnpm --filter @luma/desktop build`        |
| `withGlobalTauri`    | `false`                                    |
| `bundle.targets`     | `"all"`                                    |
| `bundle.category`    | `Entertainment`                            |
| `macOS.minimumSystemVersion` | `10.15`                            |
| `windows.allowDowngrades` | `false`                               |

The window is labelled `main`, titled `Luma`, 1280×800, minimum 960×600, resizable, centred, with
`dragDropEnabled: true` — which is what makes the § 三十七 drop path reach the app at all.

The port `5174` is pinned in **both** `tauri.conf.json` and `apps/desktop/vite.config.ts` (with
`strictPort: true`), and `tests/architecture/tauri-config.test.ts` asserts they agree. Without
`strictPort`, Vite would take the next free port when 5174 was busy and Tauri would open a window
onto a blank page while the frontend ran perfectly happily elsewhere.

### The capability file

`src-tauri/capabilities/default.json` grants `windows: ["main"]` and exactly two permissions:
`core:default` and `core:window:allow-set-always-on-top`.

**Luma's own commands need no ACL entry**, and both plugins are called from Rust rather than from
JavaScript — so their JS APIs are unreachable from the renderer. The permission surface is as small
as it can be while the window still works.

### The CSP

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: luma:; media-src 'self' blob: data: luma:;
connect-src 'self' ipc: http://ipc.localhost luma: blob: data: https: http:;
font-src 'self' data:; worker-src 'self' blob:;
object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
```

`media-src` includes `luma:` because that is the scheme the app serves its own media from — a CSP
omitting it produces a player that works in dev and shows a black rectangle in a release build.
`tests/architecture/tauri-config.test.ts` asserts the two agree.

`object-src 'none'`, `base-uri 'self'`, `form-action 'none'` and `frame-ancestors 'none'` are there
because Luma needs none of them.

### Release profile

```toml
[profile.release]
opt-level = 3
lto = true
codegen-units = 1
panic = "abort"
strip = true
```

`panic = "abort"` is why every command returns a `Result` rather than unwinding. `crate-type =
["staticlib", "cdylib", "rlib"]` and `default-run = "luma-desktop"`.

The `custom-protocol` feature is enabled by `tauri build` and **never** by `tauri dev` — the comment
says so, because developing against the production protocol handler is how a dev-only bug becomes a
release-only bug.

### Bundle targets

`"all"` means every format the host platform supports:

| Platform | Formats                                              |
| -------- | ----------------------------------------------------- |
| Linux    | `.deb`, `.rpm`, `.AppImage`                            |
| Windows  | `.msi`, `.exe` (NSIS)                                  |
| macOS    | `.app`, `.dmg`                                         |

`linux.deb.depends` is empty — **not verified**, because no `.deb` has been built. `webkit2gtk-4.1`
is a real runtime dependency and the dependency list is the first thing to check if the bundle is
ever produced on a machine without it.

---

## 4. Signing, notarisation and updates — **not implemented**

> § 89 permits implementing the auto-update flow and its documentation, and **forbids faking
> production signing**. Nothing below is implemented, and nothing below pretends to be.

A repository-wide search for `sign`, `notariz`, `codesign`, `TAURI_SIGNING*`, `APPLE_*`,
`GITHUB_TOKEN` and `createUpdaterArtifacts` returns **nothing**. There is no `.github/` directory and
no CI workflow of any kind.

| Thing                          | State                                                                 |
| ------------------------------ | ----------------------------------------------------------------------- |
| Code signing (Windows)          | Not configured. `bundle.windows.certificateThumbprint` is absent.       |
| Signing / notarisation (macOS)  | Not configured. `signingIdentity` and `notarize` are absent.            |
| The Tauri updater plugin        | Not installed.                                                          |
| `bundle.publish`                | Absent.                                                                 |
| A release pipeline              | Does not exist.                                                         |

### What a real release would need

Recorded as a plan, so the shape of the work is visible and no one mistakes its absence for an
oversight.

1. **A signing certificate.** An EV or OV code-signing certificate for Windows; an Apple Developer
   ID with a Developer ID Application certificate for macOS. Both are purchases, both are tied to a
   legal identity, and neither can be produced by a build script.
2. **A signing key for the updater.** `tauri signer generate` produces a keypair. The public key goes
   into `tauri.conf.json`'s `plugins.updater.pubkey`; the private key goes into the CI secret store
   and **never** into the repository.
3. **`createUpdaterArtifacts: true`** on the bundle, plus an `endpoints` array pointing at wherever
   the update manifest is hosted.
4. **A CI pipeline** that runs `pnpm verify`, `cargo test --workspace` and `tauri build` on all three
   platforms in a matrix.
5. **A privacy note for the updater.** An update check is a network request that tells a server which
   version a user is running. § 87 requires it to be **opt-in**, and § 88 requires that it carry
   nothing else. An updater is the one feature that would introduce a request Luma does not
   currently make, and it must be designed as an exception rather than slipped in.

Until all five exist, the honest statement is the one at the top of this section: **there are no
signed builds, and there is no updater.**

---

## 5. Build performance and bundle size

### The web build

The production build is a plain Vite build with no special configuration. It is fast because the
packages ship TypeScript source: there is no per-package compile step feeding it.

### The chunk warning, in both builds

`pnpm build:web` and `pnpm desktop:build` each report three chunks over Vite's 500 kB warning
threshold:

```
dist/assets/index-*.js          517.96 kB │ gzip: 161.41 kB
dist/assets/hls-*.js            575.74 kB │ gzip: 179.38 kB
dist/assets/dash.all.min-*.js   822.59 kB │ gzip: 238.57 kB
```

**This is expected and deliberate.** `hls.js` and `dash.js` are injected into their engines rather
than imported by `player-core`, and the app imports them **dynamically** — so each is its own chunk,
fetched only when a source actually needs it. A user playing an MP4 downloads the 161 kB index chunk
and neither library.

The warning is left in place rather than silenced. A `chunkSizeWarningLimit` bump would hide the
number, and the number is the useful part: if a *fourth* chunk appears, or if one of these grows
without the others, that is information.

---

## 6. Verifying a build

```bash
pnpm build          # packages, web, showcase
pnpm desktop:build  # the desktop frontend
cd src-tauri && cargo build --release
```

| Claim                     | How it was checked                                                         |
| ------------------------- | --------------------------------------------------------------------------- |
| The web build works        | `pnpm test:e2e` serves `apps/web/dist` and drives it in Chromium — 4 of the suite's 17 tests. |
| The showcase build works   | The same suite serves it on 4174 and drives it.                             |
| The desktop frontend works | It builds; 2 164 modules, with hls and dash split into their own chunks.     |
| The Rust workspace compiles | `cargo build` — exit 0.                                                    |
| **The bundle works**       | **NOT VERIFIED.** No installer has been produced or run.                    |

---

## 7. Platform packaging status (§ 81)

| Platform   | Status                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------- |
| Linux      | The frontend and the Rust workspace build. **No bundle has been produced.** `webkit2gtk-4.1` is present.     |
| Windows    | ⚠️ **NOT VERIFIED.** No machine. The WebView2 URI shape, the `%ProgramFiles%` ffmpeg search and the Windows path rules are all unexercised. |
| macOS      | ⚠️ **NOT VERIFIED.** No machine. The WKWebView URI shape is unexercised; `minimumSystemVersion` is declared and untested. |
| Android | [Build and sign the universal release APK](../releases/README.md).                                    |

Nothing in this document should be read as a claim that Luma installs on any platform. It builds.
That is the claim, and it is the only one.
