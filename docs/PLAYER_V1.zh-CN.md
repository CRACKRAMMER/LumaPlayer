# Luma 播放器首版重构

## 产品与布局

Luma 共用一个播放会话和队列，按媒体类型切换音频或视频元素。播放视频时，中间区域显示视频和字幕。播放音乐时，这里显示封面或占位图。切换布局时保留当前播放元素和进度。

目前提供沉浸布局和影院布局。沉浸布局在宽屏使用双栏，在手机竖屏把画面、信息、控制、歌词依次排列；影院布局给视频更大的空间。用户可保存布局、媒体栏宽度（40%–75%）和侧栏显隐。未加载歌词时侧栏显示队列。现有明暗主题继续生效。

`@luma/media-ui` 的 `PlayerLayout` 只定义 `media`、`metadata`、`transport`、`secondary` 插槽和布局契约；播放状态、文件权限和路由仍在应用及平台层。主播放器和迷你播放器通过控制器适配层复用 Prism Design 的播放控件。

## 播放内核与控制条

应用按 MIME、文件名选择独立的 audio 或 video 节点，未知格式先走 video。手动打开、队列前进、自动下一项和历史恢复共用加载前的引擎选择。旧引擎销毁后再启用下一节点。当前布局和媒体库切换只移动正在使用的节点。

通用控制条和迷你播放条使用 [PrismDesign v1.1.0 正式归档](https://github.com/CRACKRAMMER/PrismDesign/releases/tag/v1.1.0) 中的媒体包。仓库保留[原始包及校验说明](../vendor/README.md)，执行 `pnpm verify:prism` 可离线校验。布局、键盘命令、歌词、双字幕、截图和流媒体策略由应用保留。

执行 `pnpm exec node scripts/build-browser-core.mjs` 可以生成私有的 `dist/luma-player-browser-0.1.0.tgz`，包括 ESM、声明文件和来源清单。入口 `createBrowserPlayback("audio" | "video")` 返回 surface、controller、open 和 destroy。它仅覆盖浏览器直接播放的 URL 与 Blob。调用方负责销毁，界面只订阅状态。公开分发前还要复核许可材料与版本策略。

## 平台入口

| 平台            | 首版入口                                                                            | 本次验证                                                      |
| --------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Web/PWA         | Web 平台适配器；本地 File/Blob 和浏览器支持的网络流                                 | 类型、构建与 Chromium 回归                                    |
| Linux           | Tauri 原生路径注册、`luma://` 媒体协议、可用时调用 ffmpeg/ffprobe                   | AppImage 实测 MP3、WebM、MP4 播放及 KDE 文件选择器          |
| Windows / macOS | 与 Linux 共用 Tauri 桌面适配器                                                      | 尚无对应系统的运行验证                                        |
| Android         | Tauri 壳中使用 Web 文件句柄与 File/Blob 适配器，避开 Android `content://` 与桌面路径规则的冲突 | ARM64 与 x86_64 调试 APK 构建；x86_64 模拟器系统选片、播放与重播 |

Android 当前支持用户手动选择的本地音视频和 WebView 可解码的格式。文件夹导入取决于系统 WebView 是否提供目录选择器。Android 当前没有原生 FFmpeg 转码或后台播放服务，应用退到后台后可能暂停播放。Android 文档 URI 的持久授权与原生流桥接是后续工作，不能把桌面路径注册直接套到 URI 上。

桌面窗口默认最大化，仍可通过系统标题栏还原。Linux 在 KDE Wayland 会清除 Tauri 当前版本添加的 GTK 客户端标题栏，由 KWin 绘制用户配置的窗口装饰；其他桌面环境继续使用各自默认行为。

模拟器上已验证应用启动、样式加载和系统文件选择器打开。模拟器在选择测试视频之前退出，因此 Android 本地文件播放仍待实机或稳定模拟器验证。

## Linux 播放与文件选择

Linux 文件、文件夹、字幕和保存对话框使用 XDG Desktop Portal。Plasma 需要运行 `xdg-desktop-portal` 和 `xdg-desktop-portal-kde`，由桌面配置选择文件选择器。标题栏由 KWin 管理，两者相互独立。

AppImage 随包提供 GStreamer 播放插件与扫描器。请用 `pnpm desktop:package:linux --bundles appimage` 构建。脚本通过 `pkg-config` 查找 GStreamer 插件目录。Arch Linux 构建机需安装 `gstreamer`、`gst-plugins-base`、`gst-plugins-good`、`gst-plugins-bad`、`gst-libav` 和可用的音频输出插件。deb 和 rpm 运行时仍依赖系统插件。

设置中的播放兼容性来自 WebView 的 `canPlayType`。只有明确返回 `probably` 才标为支持直放，`maybe` 或检测异常标为需试播。系统安装的 ffprobe 用于读取媒体信息，ffmpeg 用于缩略图、波形、转封装和转码。它们和 WebView 的解码能力分别检测。

## 构建

从仓库根目录运行 `pnpm install`。桌面前端用 `pnpm desktop:build`，原生桌面包用 `pnpm desktop:package`；在 Linux 上用 `pnpm desktop:package:linux`，跳过本机打包工具过旧的 `strip` 步骤，生成 deb、rpm 和 AppImage。Android 首次执行 `pnpm android:init` 生成工程，然后用 `pnpm android:dev` 运行、`pnpm android:build` 生成 APK。Android 需要 Android SDK/NDK、Rust Android targets 和与当前 Gradle 兼容的 JDK；本机用 JDK 21 构建。

首版支持目标不等同于四个平台均已通过实机验收。发布前仍需分别在 Windows、macOS、Linux 和 Android 真机上验证打开文件、播放、字幕、休眠恢复和安装包。
