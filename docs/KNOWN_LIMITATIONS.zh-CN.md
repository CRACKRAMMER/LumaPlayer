[English](KNOWN_LIMITATIONS.md) | 简体中文

# Luma 0.2.0 兼容性说明

## 已验证范围

- 浏览器回归覆盖 Chromium 与 Playwright WebKit。Safari 和手机系统 WebView 的具体行为可能有差异。
- Linux 在 Arch Linux x86_64、KDE Wayland 上验证播放与桌面集成。其他合成器、发行版、显卡驱动、分数缩放组合和硬件解码路径仍需更多覆盖。
- Android 通过 x86_64 模拟器验证。ARM64 真机、低内存设备、蓝牙切换和厂商 WebView 仍需实机测试。
- Windows x64 和 macOS Apple Silicon 通过 CI 检查构建，未完成对应系统的安装与播放实测。Windows 无发行者签名，macOS 无 Developer ID 签名和公证。

## 常见情况

| 现象 | 可检查的内容 |
| --- | --- |
| 格式列表缺少某种编码 | 确认当前引擎。浏览器 MIME 探测、libmpv 就绪状态和 FFmpeg 工具分别检测，请结合文件实际播放判断。 |
| Linux 原生播放不可用 | 需要 libmpv.so.2 和可用的 OpenGL 上下文。可切换到 WebView，检查显卡和 GStreamer 支持。 |
| 网络流无法启动 | CORS、鉴权、TLS、重定向、设备解码器和服务器的分段请求支持均可能影响播放。无通用流媒体代理或 DRM 发证服务。Android 正式包限制明文 HTTP。 |
| 已保存的条目无法打开 | 接回原磁盘或重新授权同一目录。临时 Android 文件和浏览器 Blob 地址在重启后可能需要重新选择。含敏感参数的链接可能跳过保存。 |
| 文件选择器不是 KDE 样式 | 检查当前 Plasma 会话的 XDG Desktop Portal 后端。窗口装饰和文件选择器由不同组件提供。 |
| AppImage 无法启动 | 先赋予执行权限。若 FUSE 不可用，尝试 `--appimage-extract-and-run`。仍需兼容的 glibc、显示、音频和图形运行环境。 |

Android 采用系统选择器与 WebView，尚无原生 libmpv、FFmpeg 任务或独立后台播放服务。桌面端不会自动修改系统默认播放器，尚无单实例转发和系统通知。画中画和媒体按键取决于运行环境。现有布局支持响应式切换、分栏拖动与侧栏显隐，暂未提供自由布局编辑器。

详见[平台支持](PLATFORM.zh-CN.md)、[安全与隐私](SECURITY.zh-CN.md)和[打包说明](PACKAGING.zh-CN.md)。
