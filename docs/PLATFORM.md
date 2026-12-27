English | [简体中文](PLATFORM.zh-CN.md)

# Platform support

The UI consumes `PlatformAdapter` from `@luma/platform`. The browser, Android host, desktop host and test doubles expose different capabilities. Applications should use the reported capabilities and handle an operation failing even after a positive check.

| Runtime | Media and integration |
| --- | --- |
| Browser / PWA | User-selected files, Blob URLs, IndexedDB and optional file handles. Browser playback, native HLS or lazy HLS/DASH modules depend on the browser. |
| Android | Tauri 2 hosts the web adapter. A system picker supplies files. A main-frame bridge on the application origin updates bar appearance and immersive mode. Android uses the installed System WebView. |
| Linux | The desktop adapter prefers libmpv when available and its OpenGL surface is ready. WebKitGTK/GStreamer handles WebView playback. Select WebView playback in Settings to compare. |
| Windows | Tauri desktop integration with WebView2 and Windows media codecs. |
| macOS | Tauri desktop integration with WKWebView and macOS media codecs. |

## Diagnostics

The WebView capability list describes what the HTML media element reports for MIME and codec combinations. An uncertain result needs a playback test. A missing WebView decoder does not rule out playback through libmpv. A successful probe is not proof of hardware decoding. The installed ffprobe inspects files and ffmpeg supports jobs such as waveform generation or transcoding. Neither tool adds a WebView codec.

Media Session, picture-in-picture, file handles and storage depend on runtime support and permissions. The desktop host supports launch arguments and always-on-top. It does not implement a single-instance broker, system notifications or a general network proxy.

## Local sources

Desktop pickers, launch arguments and file drops feed a native registry. Authorized folders can be scanned. Opening an individual file authorizes that file and allows adjacent sidecar subtitles. The desktop WebView reads registered bytes using authenticated loopback HTTP with byte ranges or the `luma:` protocol. A saved library record by itself grants no access. If removable media goes offline, reconnect the same volume or select the correct folder again.

Browser handles are subject to browser permission prompts. A File or Blob alone cannot reopen the original file after a restart. See [security and privacy](SECURITY.md) before sharing a media library or a diagnostic report.

## KDE Plasma

The main desktop window requests maximization. Under Wayland window decorations come from KWin. File, directory, subtitle and save dialogs go through XDG Desktop Portal. Install the KDE portal backend and ensure the Plasma session routes FileChooser to it. A GTK file dialog usually indicates the selected portal backend. File reveal uses `org.freedesktop.FileManager1.ShowItems`.

Portable Wayland launches maintain an icon and a hidden `app.luma.player.desktop` entry in the user data directory. This stable ID preserves existing launchers. It is distinct from the Tauri application identifier, `app.luma.desktop`. See [packaging](PACKAGING.md) and [known limits](KNOWN_LIMITATIONS.md).
