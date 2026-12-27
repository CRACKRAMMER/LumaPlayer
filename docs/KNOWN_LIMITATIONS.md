English | [简体中文](KNOWN_LIMITATIONS.zh-CN.md)

# Luma 0.2.0 compatibility notes

## Tested scope

- Browser coverage uses Chromium and Playwright WebKit. Safari and mobile system WebViews can differ from both runners.
- Linux playback and window integration were exercised on Arch Linux x86_64 under KDE Wayland. Other compositors, distributions, GPU drivers, fractional scaling combinations and hardware decoder paths need more coverage.
- Android tests use an x86_64 emulator. ARM64 hardware, low-memory devices, Bluetooth routing and vendor WebViews need device testing.
- Windows x64 and macOS Apple Silicon builds are checked in CI. Native installation and playback on those systems remain unverified. The Windows package is unsigned. The macOS package has no Developer ID signature or notarization.

## Playback and recovery

| Symptom | What to check |
| --- | --- |
| A codec is missing in Settings | Check which engine is active. Browser MIME results, native libmpv readiness and FFmpeg tooling are separate. Try the file before relying on the format list. |
| No native Linux playback | libmpv.so.2 and an OpenGL context are required. Try WebView playback and check graphics and GStreamer support. |
| A stream will not start | CORS, authentication, TLS, manifest redirects, a device's codecs or a server rejecting range requests can block playback. Luma has no general streaming proxy or DRM license service. Android release builds restrict cleartext HTTP. |
| A saved entry cannot be opened | Reconnect the volume or authorize the same folder again. Temporary Android files and browser Blob URLs may need to be selected again after restart. Sensitive links may be omitted from saved records. |
| No KDE file picker | Check XDG Desktop Portal routing in the current Plasma session. The window decoration and the file chooser have separate providers. |
| AppImage will not open | Mark it executable. If FUSE is unavailable try `--appimage-extract-and-run`. A compatible glibc, display, audio and graphics stack are still required. |

The Android app uses the system picker and WebView. It has no native libmpv, FFmpeg jobs or dedicated background playback service. The desktop app does not take over default file associations, enforce a single running instance or provide system notifications. Picture-in-picture and media keys require runtime support. Layouts are responsive with a resizable split and companion panel. A free-form layout editor is outside this version.

See [platform support](PLATFORM.md), [privacy](SECURITY.md) and [packaging](PACKAGING.md).
