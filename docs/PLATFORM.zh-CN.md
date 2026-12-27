[English](PLATFORM.md) | 简体中文

# 平台支持

界面通过 `@luma/platform` 的 `PlatformAdapter` 访问运行环境。浏览器、Android、桌面和测试适配器分别报告可用能力。操作也可能因权限或设备变化失败，界面需保留错误和恢复入口。

| 平台 | 播放与集成 |
| --- | --- |
| 浏览器 / PWA | 用户选择的文件、Blob 地址、IndexedDB 和可选的文件句柄。按需使用浏览器原生播放、HLS 或 DASH 模块。 |
| Android | Tauri 2 加载 Web 适配器。系统选择器提供文件。应用源的主框架可请求修改系统栏外观和全屏状态。播放依赖 Android System WebView。 |
| Linux | libmpv 和 OpenGL 渲染就绪时，桌面适配器优先采用原生播放。可在设置中切换到 WebKitGTK 和 GStreamer 的 WebView 播放。 |
| Windows | Tauri 桌面集成、WebView2 和 Windows 媒体解码器。 |
| macOS | Tauri 桌面集成、WKWebView 和 macOS 媒体解码器。 |

## 如何读诊断结果

WebView 格式列表来自媒体元素对 MIME 和编码组合的判断。不确定的项目需要实际试播。即使 WebView 缺少某个解码器，Linux 上也有可能用 libmpv 播放。检测到解码能力无法确认某个文件正在使用硬件解码。

ffprobe 用于读取文件信息。ffmpeg 可生成波形或转码。即使两个工具都可用，WebView 仍取决于自己的解码器。媒体会话、画中画、文件句柄和存储取决于运行环境和权限。桌面端支持启动参数和窗口置顶，暂未接入单实例转发、系统通知和通用网络代理。

## 本地文件

桌面端通过系统选择器、启动参数和拖放登记原生文件授权。只有已授权文件夹可以扫描。单文件授权额外允许读取同一目录的外挂字幕。WebView 通过带认证的回环 HTTP 分段读取，或使用 `luma:` 协议。媒体库记录本身不授予文件访问权限。移动硬盘离线时，可接回同一个卷，或重新选择原文件夹。

浏览器可能要求重新确认句柄授权。临时 File 或 Blob 在应用重启后不能直接恢复。分享媒体库或诊断报告前请阅读[安全与隐私](SECURITY.zh-CN.md)。

## KDE Plasma

桌面主窗口请求最大化，Wayland 窗口装饰交给 KWin。文件、文件夹、字幕和保存对话框通过 XDG Desktop Portal 打开。请安装 `xdg-desktop-portal` 和 `xdg-desktop-portal-kde`，并确认 Plasma 会话将 FileChooser 分配给 KDE 后端。若仍出现 GTK 选择器，优先核对门户后端配置。在文件夹中显示会调用 `org.freedesktop.FileManager1.ShowItems`。

Wayland 下的便携 AppImage 在用户数据目录维护图标和隐藏的 `app.luma.player.desktop` 条目，沿用旧版固定到任务栏的 ID。Tauri 应用标识为 `app.luma.desktop`。详见[打包说明](PACKAGING.zh-CN.md)和[已知限制](KNOWN_LIMITATIONS.zh-CN.md)。
