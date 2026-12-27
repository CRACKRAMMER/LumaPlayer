English | [简体中文](PACKAGING.zh-CN.md)

# Building and releasing Luma

Choose a package from [GitHub Releases](https://github.com/CRACKRAMMER/LumaPlayer/releases/latest). The release contains a signed Android APK for ARM64 and x86_64, a Linux x86_64 AppImage, a Windows x64 NSIS installer, an Apple Silicon DMG and `SHA256SUMS`. The Windows and macOS builds lack publisher signatures. The macOS build is not notarized.

## Prerequisites and checks

From the repository root, use Node 24, the pinned pnpm version, Rust from `rust-toolchain.toml`, FFmpeg and the Tauri dependencies for the target OS. The CI recipe is in [pre-release.yml](../.github/workflows/pre-release.yml). Linux tests that exercise native decoding use libmpv. The optional PrismDesign media package is pinned to the [official GitHub 1.1.0 archive](../vendor/README.md).

```sh
pnpm install --frozen-lockfile
pnpm fixtures
pnpm verify
pnpm build
pnpm desktop:build
pnpm verify:desktop
pnpm exec playwright install chromium webkit
pnpm exec playwright test --project=chromium --project=webkit
cargo fmt --all --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --workspace --locked
```

The static web app is in `apps/web/dist`. Serve it over HTTPS or localhost. The Tauri bundle embeds `apps/desktop/dist`. To regenerate all icons from the waveform master, run `pnpm icons` before building.

## Platform builds

| Target | Command on its build host |
| --- | --- |
| Linux x86_64 | `pnpm desktop:package:linux --ci --bundles appimage -- --locked` |
| Windows x64 | `pnpm tauri build --ci --bundles nsis -- --locked` |
| macOS ARM64 | `pnpm tauri build --ci --bundles dmg -- --locked` |
| Android | `pnpm tauri android build --ci --apk --target aarch64 x86_64` |

Linux builds require WebKitGTK 4.1, GStreamer development files, playback plugins, an audio output and libmpv.so.2 for native playback. Use the package list in CI. The wrapper stages plugins, a scanner, libmpv and license files, and copies a fresh AppImage to `releases/`. The Ubuntu 24.04 build includes the required JACK, PipeWire, ALSA and libusb client libraries. Native playback prefers host PipeWire, ALSA and JACK clients to match local plugins and configuration. The bundled clients provide a fallback. Audio services and graphics drivers come from the host. Build on the oldest supported base because bundled libraries can require a newer glibc. Run `chmod +x Luma_*.AppImage` and launch the file. With FUSE unavailable, pass `--appimage-extract-and-run`.

Android uses JDK 21, SDK 36, NDK 29 and the `aarch64-linux-android` and `x86_64-linux-android` Rust targets. Install them with `rustup target add aarch64-linux-android x86_64-linux-android`. The release signer expects a local, ignored `keystore/` containing the PKCS#12 key for alias `luma`, a password file and the DER public certificate. Follow the [maintainer checklist](../releases/README.md). Run `bash scripts/sign-android.sh` after the universal build. It checks the package ID, version, ABIs, alignment, signature and certificate fingerprint. Forks should use their own signing identity. Never commit credentials or attach an unsigned or debug APK.

## Publishing

1. Keep versions aligned across package manifests, Cargo, Tauri and the lockfile. Start from a clean reviewed revision. Inspect staged files, history and generated artifacts for credentials, personal paths and private logs.
2. Confirm all checks passed for the release commit. CI has read-only repository access and uploads desktop artifacts. Android signing stays on the release machine.
3. Stage only the four named distribution files and their SHA-256 manifest. Check icons, architecture, native libraries, Android certificate and the [third-party notices](THIRD_PARTY.md). Compare the draft asset digests with the files before publishing.
4. Point the tag and release at the reviewed commit. Verify the public release page and download digests. Keep diagnosis and reproduction limitations in the notes.

From a folder containing the downloads and manifest run `sha256sum -c SHA256SUMS`, or `shasum -a 256 -c SHA256SUMS` on macOS. On Windows compare `Get-FileHash -Algorithm SHA256 .\\Luma_*_x64-setup.exe` with its entry in the manifest.
