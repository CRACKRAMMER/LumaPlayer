> [English](KNOWN_LIMITATIONS.md) | 简体中文

# Luma —— 已知限制

> 哪些没做，哪些没验证过，哪些是故意不做的。
>
> § 111：*“不要为了‘完成’而掩盖问题。”* 本文档就是守住这条规则的地方。这里每一条都是查出来的，不是猜出来的，而且每一条都写明了它是怎么被查出来的。

---

## 怎么读这份文档

四类条目，区别本身就是重点：

| 类别                        | 含义                                                                             |
| --------------------------- | -------------------------------------------------------------------------------- |
| **NOT VERIFIED**（未验证）  | 代码可能是对的。**但没人在那个平台上跑过。** § 81 要求把这种情况明说，而不是含糊带过。 |
| **已实现但没接线**          | 代码存在，有测试，但没有任何东西调用它。                                          |
| **未实现**                  | 这个功能不存在。                                                                  |
| **故意不做**                | 不是缺陷。考虑过，决定不做，并且有理由。                                          |

---

## 1. NOT VERIFIED

本仓库的一切都在 **Arch Linux x86_64** 上验证过。其它平台一律没跑过。

| # | 事项                              | 为什么没验证                                                                     |
| - | --------------------------------- | -------------------------------------------------------------------------------- |
| 1.1 | **Windows**                     | 没有机器。盘符规则、`\\server\share`、Windows 的尾随空格剥离、`%ProgramFiles%` 下的 ffmpeg 查找，以及 WebView2 的 `http://luma.localhost/` URI 形态，全都写好了，但一条都没执行过。 |
| 1.2 | **macOS**                       | 没有机器。WKWebView 的 URI 形态和 `minimumSystemVersion 10.15` 只是声明了，没测过。 |
| 1.3 | **Firefox**                     | 没有安装。                                                                       |
| 1.4 | **WebKit / Safari**             | 没有安装。HLS 引擎的原生兜底分支**专门**为 iOS Safari 的原生 HLS 播放而存在，一次都没跑过。 |
| 1.5 | **Tauri 安装包**                | 前端能构建，Rust workspace 能编译。**但没有产出过、也没有运行过任何安装包**，在任何平台上。 |
| 1.6 | **桌面端的 OS 拖拽**            | jsdom 没有能携带真实文件的 `DataTransfer`，Tauri 也从不把它投递给 WebView。测试是绿的，只说明分类和读取是对的，不说明把文件拖到窗口上真的能用。 |
| 1.7 | **`alwaysOnTop`，以及真实 `luma://opened` 事件的投递** | jsdom 里没有 Tauri 运行时。适配器*问*得是对的；但没有任何东西确认过外壳*答*得出来。 |
| 1.8 | **拒绝信息的传输格式**          | 断言是拿手写的字面量做的，而不是拿 Rust 的序列化器做的。如果 `MediaError::kind` 改了重命名规则，TypeScript 测试照样会通过。`REFUSAL_KINDS` 是两边共同依据的清单；**能堵上这个缺口的，是一个断言同样这九个字符串的 Rust 测试。** |
| 1.9 | **Canvas 污染与跨源捕获**       | 按设计只能在运行时检测。提前检查会拒掉本来能成功的捕获，而且照样漏掉真正会出问题的那种情况，所以静态上没有任何东西可验证。 |
| 1.10 | **只靠 `grep` 验证、且仅对 Linux 成立的结论** | 每一条关于 `webkit2gtk-4.1` 行为的结论，都只是 Linux 上的结论。 |

要堵上 1.1–1.5，需要机器或者 CI runner。而**这里根本没有 CI** —— 没有 `.github/`，也没有 workflow 文件。

---

## 2. 已实现但没接线（含近期已关闭缺口）

此前有若干核心模块已完成并有测试，但尚未被任何应用页面渲染或调用。在现代化工作台重构中，这些主干缺口大多已完成接线；此处一并列出关闭状态与仅剩的未接线项：

### 2.1 播放计划器与媒体检查器 —— **已关闭**

`packages/media-core/src/playback-plan.ts` 里的 `planPlayback` 与 `explainUnsupported` 现已通过 `apps/web/src/lib/playback-plan-runner.ts`（`inspectAndPlan`）接入 `PlayerScreen` 与 `MediaInspectorDrawer`，可直接查看容器/编解码兼容性、播放策略（Direct / Remux / Transcode）以及无法直接播放时的清晰解释。

### 2.2 Rust `media_tools` 命令 —— **主体已关闭**

`probe`、`start_remux`、`start_transcode` 与 `generate_thumbnail` 现已通过 `MediaToolsContract`（`packages/platform/src/contracts/media-tools.ts`）和 `packages/platform/src/desktop/media-tools.ts` 暴露并被 `inspectAndPlan`、`MediaInspectorDrawer` 与 `useThumbnails` 调用。

*剩余缺口：* Rust 里的 `generate_waveform` 仍暂无前端波形可视化调用方。

### 2.3 音频、音乐模式、队列、章节与流菜单 —— **已关闭**

`AudioPlayerBar`、`NowPlaying`、`AlbumArt`、`QueueView`（通过 `QueueDrawer`）、`MiniPlayerBar`、`ChapterMenu`、`QualityMenu`、`AudioTrackMenu`、`PlaybackRateMenu`、`ShortcutsDialog` 与 `CommandPalette` 现已接入 `apps/web`（及复用 `@luma/web` 的 `apps/desktop`），并依据 `isAudioOnlyContainer` 自动或手动切换 `Video` / `Music` 视图。

### 2.4 `apps/web` 挂载 `ToastProvider` —— **已关闭**

`ToastProvider` 现已挂载于 `apps/web/src/app.tsx` 根部，配合 `role="status"` / `DropNotices` 为拖放、导入导出、转码与截图操作提供提示。

### 2.5 `isAllowedMediaUrl` 仍无直接内部调用方

定义在 `packages/media-core/src/source.ts` 里并已导出，但仓库内没有直接调用方。`OpenUrlDialog` 在提交时校验 `http:`/`https:` scheme，且 `urlSource()` 在构造时同样会校校验不允许的 scheme；`isAllowedMediaUrl` 保留为纯断言函数供外部/领域层复用。

---

## 3. 未实现与平台边界限制

| # | 事项                                             | 状态                                                                                          |
| - | ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 3.1 | **没有 service worker**                        | PWA 可以安装，但**不**具备离线能力。这一点由 `e2e/web-app.spec.ts` 断言，所以这个“没有”是被记录下来的，而不是被发现出来的。 |
| 3.2 | **没有单实例路由**                             | `singleInstance: false`。第二次启动会开第二个窗口，而不是把它的文件送进正在运行的那个实例。§ 四十九 倾向的是另一种行为。§ 四十八 的 “open with” 仍然可用 —— `luma movie.mkv` 能播。 |
| 3.3 | **没有桌面通知**                               | `notifications: false`。是活没干，不是平台限制。                                              |
| 3.4 | **Web 媒体会话已接线；独立 Rust 原生集成未实现** | `WebMediaControls`（`packages/platform/src/web/system.ts`）会检测 `navigator.mediaSession`，并在浏览器/WebView 支持时绑定系统媒体键、元数据与进度状态；暂未单独通过 Rust 实现原生操作系统 MPRIS/SMTC 桥接。 |
| 3.5 | **没有 SQLite 存储**                           | `StorageKind` 允许 `"sqlite"`。但它并不存在。两个平台都用 IndexedDB，桌面端适配器如实说明这一点，而不是假装。 |
| 3.6 | **没有更新器、签名和公证**                     | 故意不做假 —— 见 § 5.3。                                                                      |
| 3.7 | **没有 CI**                                    | 没有 `.github/`，没有 workflow。`pnpm verify` 靠手工跑。                                      |
| 3.8 | **没有 `fileAssociations`**                    | 故意的 —— 见 § 4.2。                                                                          |
| 3.9 | **Web 端句柄没有媒体库文件夹持久化**           | File System Access 的句柄活不过一次刷新。重新授权一个文件夹是 Web 流程中的正常环节。          |
| 3.10 | **没有视觉回归测试**                          | 任务书的 § 109 提到视觉测试；一个都没有。`e2e/showcase.spec.ts` 断言的是布局*关系*（网格的第二张卡片在第一张右边），而不是像素快照，两者能抓到的问题不是同一类。 |
| 3.11 | **浏览器端本地路径 M3U 与 FFmpeg 限制**        | 在纯浏览器环境（非 Tauri 桌面端）下，没有后端 FFmpeg 可供执行封装转换/转码与缩略图提取（会显示 `RequiresDesktop` 说明）；同时浏览器的 M3U 导入无法静默读取本地磁盘绝对路径（支持远程 `http(s)` URL 与已加载的媒体库条目匹配）。 |
| 3.12 | **位图字幕（PGS / VobSub）**                   | 容器探测可以识别位图字幕流元数据，但暂不支持前端位图字幕渲染或 OCR（SRT/VTT/ASS/SSA/TTML 文本字幕已支持安全解析与双语渲染）。 |

---

## 4. 故意不做

不是缺陷。每一条都考虑过、决定不做，而且代码里就是这么写的。

### 4.1 没有 localhost 流媒体服务器

§ 十四 允许做一个。自定义的 `luma://` scheme 用严格更小的暴露面达成了同样的目的：没有任何东西绑定端口，所以 `127.0.0.1` 上的恶意页面没有东西可够到。两个平台上 `proxiedNetwork` 都是 `false`，并附有一条注释，要求它必须在引入代理的那次提交里一起翻转。

### 4.2 没有文件关联，也不改默认播放器

§ 47 禁止在安装时未经同意更改默认播放器。没有 `fileAssociations` 条目，也没有任何安装步骤去碰文件类型注册。要不要注册 Luma 是用户自己的决定，在用户自己的操作系统里做。

### 4.3 TypeScript 路径守卫里不做符号链接解析

`library-core` 里的规范化是词法层面的，而一个会解析链接的平台层会产出跟媒体库不一致的身份标识。真正的检查由 Rust 做，因为 Rust 才是边界。

### 4.4 没有遥测

§ 87 只允许把它做成 opt-in。一个都没实现，所以也没有东西可以 opt in。更新器会是 Luma 第一个关于自身的网络请求，而 § 5.3 认为那属于要好好设计的东西，而不是顺手夹带进来的东西。

### 4.5 没有覆盖率阈值

`pnpm test:coverage` 是有的；但没有验证关卡。覆盖率数字可以在什么都没测到点子上时刷出来，而这个仓库更想要 3 209 个按“能证明什么”挑出来的测试。

### 4.6 流媒体库从不被 import

`hls.js` 和 `dash.js` 是**注入**到各自引擎里的，根 ESLint 配置封掉了 import。这就是它们最终成为独立 chunk 的原因，也是一个用户播放 MP4 时两个都不会下载的原因。

---

## 5. 代码里记录下来的正确性缺口

都很小、很具体，而且每一条都是源码里的一条注释，而不是以后才发现的事故。

### 5.1 `MediaErrorKind` 里没有“这个操作不适用”这一类

`packages/media-core/src/errors.ts` 有 11 种类别，没有一种表示*“你问了一个关于媒体的合法问题，但那个媒体回答不了”*。引擎改用 `MediaError("unknown", …)` 外加一条具体消息来报告。这能用；只是不精确，而一个按 kind 分支的调用方会被误导。

### 5.2 加载完成之后，没有任何东西能改变时长

状态机里没有事件能在加载完成后更新时长。一条变得可 seek 的直播流，其状态里仍然保留着 `LIVE_DURATION`（`Number.POSITIVE_INFINITY`），而 `seek()` 却是能用的。所以对于一条已经变成有限时长的流，播放器没法提供进度条。

### 5.3 扩展编码解码的洞

`decodeSubtitleBytes` 依次尝试显式编码、BOM、UTF-8，然后是 latin1。一个 GBK、Big5、Shift-JIS、EUC-KR 或西里尔文代码页的 `.srt`，**会解码成看起来像样的乱码**，而不是失败 —— latin1 永远不会产出 U+FFFD，于是重试“成功”了，只是文本是错的。这一点在 `format.ts` 顶部有记录。要检测它需要字符集探测器；要拒绝它则会破坏兜底分支存在的意义 —— 那些 latin1 文件。

### 5.4 流截断是按设计静默设限的

一个声明了多于 `MAX_STREAMS = 256` 条流的文件会被截断，并带一条指明数量的警告，而不是被拒绝。这是故意的 —— 一个带 300 条字幕轨的文件属于古怪，不属于恶意 —— 但这也意味着“所有流”这句话后面跟着一个星号。

### 5.5 TypeScript 安全守卫不是边界

`packages/platform/src/security/` 跟它保护的代码跑在同一个 JavaScript 上下文里。任何能在那里执行的东西都能把它们删掉。它们存在的意义是让用户早点拿到一条像样的报错；Rust 会重新检查它接到的每一条路径。`limits.rs` 用测试把两个共享常量钉在 TypeScript 声明上，这样数字不会漂移，但*逻辑*并不共享，也不可能共享。

### 5.6 Rust 与 TypeScript 两边的限制仍然可能漂移

`limits.rs` 通过测试钉住了 `SNIFF_BYTES` 和 `MAX_SUBTITLE_BYTES`。其它的 —— `MAX_PLAYLIST_BYTES`、`MAX_PROBE_BYTES` 以及那些超时 —— 都是手工镜像的。漂移的表现形式是“界面让我选了，后端却拒了”。

---

## 6. 文档漂移

写的时候是对的、现在已经不对了的注释。记下来是因为读者会碰到它们，而且不应该相信它们。

| 位置                                             | Says                                                    | Actually                                              |
| ------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------ |
| `packages/platform/src/adapter.ts`（文件头）      | `src/desktop/` does not exist; the Rust commands do not exist yet（`src/desktop/` 不存在；Rust 命令还没写） | 两者都存在。                                           |
| `src-tauri/crates/luma-media/src/url.rs`（文件头） | Refers to a loopback registry in `stream.rs`（提到 `stream.rs` 里有一个回环地址注册表） | 没有 `stream.rs`，也没有回环监听器。真正的机制是 `src-tauri/src/protocol.rs` 跑在 `crates/luma-stream/src/registry.rs` 之上。 |
| `PROJECT_STATUS.md`（2026-09-12 之前的版本）     | The Tauri shell crate, `tauri.conf.json` and the capability file are "not written yet"（Tauri shell crate、`tauri.conf.json` 和 capability 文件“尚未编写”） | 三者都已存在。                                         |
| `packages/player-core/src/controller/resume.ts`（第 19–21 行） | "`@luma/library-core` has a repository that satisfies it, and `@luma/platform` has adapters that do too"（“`@luma/library-core` 有一个满足它的 repository，`@luma/platform` 也有满足它的适配器”） | 前半句含糊，后半句是错的。真正实现 `ProgressStore` 的是 `apps/web/src/lib/progress-store.ts` —— 一个**应用层**适配器，架在 `LibraryService` 之上，在 `session.ts` 里注入。那个 repository 和平台适配器都没有在结构上满足这个接口。**功能是好的，续播也确实会持久化**；错的只是那句话。 |

这些是过时的注释，不是过时的代码。把它们列出来而不是悄悄改掉，是为了让“文档错了”和“代码错了”之间的区别保持可见。

`resume.ts` 那一行放在这里，是因为它是有用的那类例子：注释点名的结构并不存在，而*真正*存在的东西就在应用里隔一个目录的地方。一个信了这条注释的读者会去 `library-core` 里找，然后找到一个形状不同的类型。

---

## 7. 测试套件自身的验证缺口

| # | 缺口                                                                 |
| - | -------------------------------------------------------------------- |
| 7.1 | 没有测试用真实鼠标拖动滑块手柄。jsdom 没有布局；合成拖拽断言的是处理函数，不是拖动本身。 |
| 7.2 | 封面图的 `<img>` `onError` 没测 —— jsdom 里没有图片可供加载失败。       |
| 7.3 | 没有视觉回归测试（§ 3.10）。                                          |
| 7.4 | Playwright 矩阵里没有 Firefox 和 WebKit（§ 1.3、§ 1.4）。只有一个 Chromium project。 |

---

## 8. 这份清单不是什么

它不是路线图，上面没有任何一条有排期。它回答的是*“如果我去看，会发现什么？”* —— 这正是 § 111 要问的问题，也是这个文件存在的全部理由。

在其余仍然成立的条目中，有三条最值得用户在跨环境使用时留意：

1. **§ 1.1–1.5，Linux 之外一律没跑过** —— 包括各平台的 Tauri 安装包。
2. **§ 3.11，浏览器端本地路径 M3U 与 FFmpeg 限制** —— 独立 Web 端没有桌面端的 FFmpeg 后端，无法在浏览器内直接执行封装转换/转码与缩略图提取（将展示播放计划与 `RequiresDesktop` 说明）；同时浏览器的 M3U 导入无法静默读取任意本地磁盘路径。
3. **§ 3.12，位图字幕（PGS / VobSub）** —— 容器探测可识别位图字幕流，但前端尚不支持位图渲染或 OCR（此外 § 2.2 中的 Rust `generate_waveform` 亦暂未接入前端调用）。
