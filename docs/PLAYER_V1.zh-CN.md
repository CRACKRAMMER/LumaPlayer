# Luma 播放器 v0.2.0

## 播放与布局

播放音频和视频时共用一个会话与队列。打开媒体、切换条目和恢复历史由同一套引擎选择逻辑处理。音乐界面展示封面，视频直接占用画面区域，字幕叠在画面上。切换布局保持媒体节点和播放进度。

- 宽屏可拖动分隔条，媒体区宽度为 50% 至 85%，默认 72%。双击分隔条恢复默认值。侧栏可切换队列、歌词和章节。
- 手机竖屏将标题、进度条和常用操作放在画面下方。短屏可滚动到下方控制项。横屏将操作栏叠在画面上。
- 网页和桌面端提供页内全屏与系统全屏。Android 使用播放器全屏布局并请求隐藏系统栏，按系统返回键退出。较老的 WebView 可能保留系统栏。
- 可在设置中调整主题、播放引擎和隐私选项。当前版本提供响应式布局和可调分栏，尚无任意布局编辑器。

## 播放内核与控制条

`@luma/player-core` 管理会话和队列。浏览器按媒体类型选择独立的 `audio` 或 `video` 元素，HLS 和 DASH 在需要时加载对应模块。Linux 的 libmpv 和 OpenGL 渲染就绪后可走原生路径。设置中的 WebView 格式探测、原生引擎状态、ffprobe 和 ffmpeg 是不同的检查。

`@luma/media-ui` 提供 `PlayerLayout`、时间轴和播放按钮。组件通过控制器获取状态，文件访问、原生桥接和路由由外层负责。手机布局在 `apps/web/src/components/portrait-controls.tsx` 组合这些控件。需要 PrismDesign 专业组件时，使用[正式版 GitHub 1.1.0 归档](../vendor/README.md)，执行 `pnpm verify:prism` 离线核验。

`node scripts/build-browser-core.mjs` 可生成供集成测试使用的本地包。入口 `createBrowserPlayback("audio" | "video")` 提供媒体节点、控制器、打开和销毁操作，仅覆盖浏览器直接播放的 URL 和 Blob。

## 平台入口

Android 通过系统文件选择器获取本地文件。桌面版使用受授权文件注册表、按需读取的媒体流和系统文件管理器。KDE 的标题栏由 KWin 绘制，文件对话框由 XDG Desktop Portal 分发，配置方式见[平台说明](PLATFORM.zh-CN.md)。

参阅[打包文档](PACKAGING.zh-CN.md)、[授权和隐私](SECURITY.zh-CN.md)与[已知限制](KNOWN_LIMITATIONS.zh-CN.md)。
