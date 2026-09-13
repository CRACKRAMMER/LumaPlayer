[English](README.md) | 简体中文

# Luma

一个本地音视频播放器和媒体库：**在浏览器里是可安装的 PWA**，**在桌面端是 Tauri 2 应用**。两者共用同一套代码，平台之间的差异交给适配器处理，而不是假装差异不存在。

Luma 播放的是你本来就有的东西。没有账号，没有上传，没有遥测，也没有任何一个会带上文件名的网络请求。

```
apps/web  ──┐
            ├──▶  apps/shared UI ──▶  @luma/media-ui ──▶ @luma/ui ──▶ @luma/tokens
apps/desktop┘
            └──▶  @luma/player-core ──▶ @luma/media-core
                  @luma/library-core ──┘
                          ▲
                  @luma/platform  （唯一知道自己是哪个构建产物的一层）
```

---

## 状态

截至 2026-09-12，如实记录。持续更新的进度见 [`PROJECT_STATUS.zh-CN.md`](PROJECT_STATUS.zh-CN.md)，汇总清单见 [`docs/KNOWN_LIMITATIONS.zh-CN.md`](docs/KNOWN_LIMITATIONS.zh-CN.md)。

|                        | 状态                                                                        |
| ---------------------- | --------------------------------------------------------------------------- |
| `pnpm verify`          | ✅ lint、typecheck、styles，**145 文件 / 3 209 测试**                        |
| `pnpm test:e2e`        | ✅ 真实 Chromium 中 **17 个测试**，包含真实的 H.264 播放                     |
| `cargo test --workspace` | ✅ **173 个测试**，不依赖 Tauri，无需 GUI 即可运行                         |
| Web 构建               | ✅ 生产构建由 Playwright 起服务并驱动                                        |
| 桌面构建               | ✅ 前端可构建、Rust workspace 可编译；**安装包 NOT VERIFIED**                |
| Windows / macOS        | ⚠️ **NOT VERIFIED** —— 没有可测试的机器                                      |
| Firefox / WebKit       | ⚠️ **NOT VERIFIED** —— 只装了 Chromium                                       |

在 Arch Linux x86_64 上完成验证。本仓库不做任何它无法实际验证的平台声明。

---

## 快速开始

**环境要求**

| 工具           | 版本                    | 用途                                 |
| -------------- | ----------------------- | ------------------------------------ |
| Node           | ≥ 22（已验证 26.8.2）   | 全部                                 |
| pnpm           | 12.4.1                  | 工作区                               |
| Rust           | ≥ 1.93（已验证 1.93.1） | 仅桌面构建                           |
| ffmpeg         | ≥ 9（已验证 9.0.1）     | 测试夹具；桌面端媒体工具             |
| webkit2gtk-4.1 | 2.52.6                  | Linux 上的桌面构建                   |

```bash
pnpm install

pnpm dev              # 运行 Web 应用            → http://localhost:5173
pnpm dev:showcase     # 运行组件 Showcase        → http://localhost:5174
pnpm desktop:dev      # 运行 Tauri 应用（会打开一个窗口）
```

`dev` 之前没有构建步骤：各 package 直接导出 TypeScript 源码，Vite 直接转译。`pnpm build` 是给生产打包用的，不在日常开发循环里。

### 验证

```bash
pnpm verify           # lint + typecheck + styles:check + test
pnpm test:e2e         # Playwright —— 需要先执行 `pnpm fixtures`（见下）
```

E2E 的测试夹具是生成出来的，不进版本库——它们是真实的媒体文件，而一个带 6 秒视频的仓库，就是一个带着谁也无法 review 的二进制文件的仓库：

```bash
pnpm fixtures         # 用确定性的 ffmpeg 调用生成到 ./fixtures
pnpm test:e2e
```

`scripts/generate-fixtures.mjs` 用 `testsrc2` 和 `sine`，配合 `-bitexact` 与单线程生成这些文件，因此任何装有同一版本 ffmpeg 的机器产出的字节都一致。其中包含：每个浏览器都能播的 H.264 MP4；在队列里紧随其后的 VP9 WebM；**任何**浏览器都解不了的 MPEG-2 MKV；一个 WebVTT 文件、一个 SRT 文件、一个带真实样式标签和 Comment 行的 ASS 文件、一个 M3U 播放列表，以及一个 `.txt`。`fixtures/manifest.json` 会逐个标注它们，并写明渲染时**必须出现**和**必须不出现**的字符串。

---

## 项目构成

### 应用

| 路径            | 说明                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------- |
| `apps/web`      | PWA。可安装、可换主题、没有 service worker（见已知限制）。                                     |
| `apps/desktop`  | 同一个 `App` 组件套在 Tauri 适配器上。原生对话框、`luma://` 媒体、ffprobe。                    |
| `apps/showcase` | 组件 Showcase。不是宣传页——设计系统在这里开发，也在这里受压测试。                              |

### 包

| 包                   | 说明                                                                                       | React？ |
| -------------------- | ------------------------------------------------------------------------------------------ | ------- |
| `@luma/shared`       | 零依赖基础设施：`Result`、断言、id、时钟、日志、环形缓冲区、错误信封。                      | 否      |
| `@luma/tokens`       | 31 个设计令牌、由它们生成的 CSS，以及 light/dark/system 运行时。                            | 否      |
| `@luma/ui`           | 设计系统：29 个可访问、可换主题的组件。**完全不知道 Luma 的存在。**                          | 是      |
| `@luma/media-core`   | 媒体领域：来源、轨道、元数据、容器、编码、能力描述、M3U、错误。                             | 否      |
| `@luma/player-core`  | 无头播放：状态机、引擎接口、web/HLS/DASH 引擎、控制器、队列、事件。                          | 否      |
| `@luma/subtitles`    | 独立字幕引擎：SRT、WebVTT、ASS/SSA、LRC、cue 时间轴、延迟、双字幕合成。                      | 否      |
| `@luma/library-core` | 媒体库领域：仓库、条目、文件夹、续播进度、历史记录、播放列表、扫描、后台任务、缓存。         | 否      |
| `@luma/media-ui`     | 懂媒体的组件：播放器界面、控件、时间轴、字幕叠层、媒体库网格、音乐模式。                     | 是      |
| `@luma/platform`     | 适配器。**唯一知道 Luma 身处浏览器还是 Tauri 之中的一层。**                                  | 否      |

`@luma/ui`、`@luma/player-core`、`@luma/subtitles` 和 `@luma/library-core` 都可以被一个从未听说过 Luma 的项目单独使用。这一点由 lint 保证，而不是文档里的承诺——见下。

---

## 架构，一条规则

**低层永远不能 import 高层，一旦违反，lint 直接让构建失败。**

```
tokens  ←  ui  ←  media-ui  ←  apps
media-core  ←  player-core  ←  platform adapters  ←  apps
media-core  ←  library-core  ←  platform storage adapters  ←  apps
```

有四个结论值得直接讲明：

- **`@luma/ui` 看不到媒体、播放器、平台或应用。** 需求文档对这一条最严格：一个知道“视频”是什么的设计系统，就不是设计系统。
- **`@luma/media-ui` 看不到 Tauri、存储或路由。** 它负责渲染播放器，但不知道字节是从哪来的。
- **`@luma/player-core` 看不到 React。** UI 与播放在类型层面就解耦了。
- **任何 package 都不能 import 应用。**

这些是 [`eslint.config.js`](eslint.config.js) 里的 `no-restricted-imports` 规则块，每个文件集一个自包含的并集。它们是**构建期**保证：报错的是 `pnpm lint`，不是 review 的人。

---

## 脚本

| 脚本                  | 作用                                                                 |
| --------------------- | -------------------------------------------------------------------- |
| `pnpm dev`            | Web 应用，端口 5173。                                                |
| `pnpm dev:showcase`   | 组件 Showcase，端口 5174。                                           |
| `pnpm desktop:dev`    | `tauri dev` —— 桌面窗口。                                            |
| `pnpm desktop:build`  | 构建桌面端前端。加 `pnpm --filter @luma/desktop tauri:build` 出安装包。|
| `pnpm build`          | 依次构建各 package、web、showcase。                                  |
| `pnpm verify`         | `lint && typecheck && styles:check && test`。验证关卡。              |
| `pnpm test`           | Vitest —— 六个项目共 145 个文件。                                    |
| `pnpm test:e2e`       | Playwright，在真实浏览器里驱动已构建的应用。                          |
| `pnpm fixtures`       | 用 ffmpeg 生成 E2E 媒体素材。                                        |
| `pnpm styles:check`   | 用真实的 Tailwind 编译器编译设计系统的样式表。                        |
| `pnpm icons`          | 由设计令牌重新生成应用图标。                                          |
| `pnpm format`         | Prettier。                                                           |
| `pnpm clean`          | 清除构建产物与缓存。                                                  |

---

## 文档

| 文档                                                          | 适合读它来了解                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`docs/ARCHITECTURE.zh-CN.md`](docs/ARCHITECTURE.zh-CN.md)     | 分层、依赖规则、package 边界。                                      |
| [`docs/DESIGN_SYSTEM.zh-CN.md`](docs/DESIGN_SYSTEM.zh-CN.md)   | 设计令牌、主题、对比度，以及如何在你自己的项目里用 `@luma/ui`。      |
| [`docs/MEDIA_PIPELINE.zh-CN.md`](docs/MEDIA_PIPELINE.zh-CN.md) | 来源 → 播放计划 → 引擎 → 状态，以及端到端的字幕管线。               |
| [`docs/PLATFORM.zh-CN.md`](docs/PLATFORM.zh-CN.md)             | 浏览器能做什么、只有桌面端能做什么，以及为什么。                     |
| [`docs/SECURITY.zh-CN.md`](docs/SECURITY.zh-CN.md)             | 每一条边界、每一个上限，以及**没有**防御的部分。                     |
| [`docs/TESTING.zh-CN.md`](docs/TESTING.zh-CN.md)               | 六个 Vitest 项目、架构测试，以及 E2E 测试装置。                      |
| [`docs/DEVELOPMENT.zh-CN.md`](docs/DEVELOPMENT.zh-CN.md)       | 工具链，以及 TypeScript 7 是 Go 二进制这件事逼出来的决定。           |
| [`docs/PACKAGING.zh-CN.md`](docs/PACKAGING.zh-CN.md)           | Web 与桌面产物的构建与分发。                                        |
| [`docs/KNOWN_LIMITATIONS.zh-CN.md`](docs/KNOWN_LIMITATIONS.zh-CN.md) | 缺什么、什么没验证过、什么是故意不做的。                      |
| [`docs/FINAL_REPORT.zh-CN.md`](docs/FINAL_REPORT.zh-CN.md)     | 以上全部的浓缩版——架构、媒体支持、性能、测试、限制与后续工作。       |
| [`PROJECT_STATUS.zh-CN.md`](PROJECT_STATUS.zh-CN.md)           | 已完成、进行中、以及刻意不做的事。                                   |
| [`project.md`](project.md)                                     | **项目最初的中文需求文档**（历史文档，不是当前实现说明）。           |

### 中文术语约定

中文文档里，标识符——package 名、类型名、函数名、变量名、文件名、命令、配置项——一律保留英文原样；概念性词汇按下表统一。这套译名优先沿用 [`project.md`](project.md) 中已有的说法，而不是从英文回译。

| 英文                    | 中文               | 英文                     | 中文             |
| ----------------------- | ------------------ | ------------------------ | ---------------- |
| media library           | 媒体库             | playback state           | 播放状态         |
| media source            | 媒体来源           | state machine            | 状态机           |
| media pipeline          | 媒体管线           | playback plan            | 播放计划         |
| Direct Play             | 直接播放           | playback strategy        | 播放策略         |
| Remux                   | Remux（封装转换）  | Transcode                | 转码             |
| subtitle                | 字幕               | primary / secondary      | 主字幕 / 次字幕  |
| subtitle delay          | 字幕延迟           | dual subtitles           | 双字幕           |
| Audio Track             | 音轨               | chapter                  | 章节             |
| playlist                | 播放列表           | queue                    | 队列             |
| timeline                | 时间轴             | drag and drop            | 拖放             |
| Command Palette         | 命令面板           | media inspector          | 媒体检查器       |
| Design Tokens           | 设计令牌           | adapter                  | 适配器           |
| contract                | 契约               | dependency direction     | 依赖方向         |
| background job          | 后台任务           | scan                     | 扫描             |
| resume                  | 续播               | retry                    | 重试             |
| thumbnail               | 缩略图             | waveform                 | 波形图           |
| capability detection    | 媒体能力检测       | telemetry                | 遥测             |
| NOT VERIFIED            | NOT VERIFIED（未验证） | deliberately absent  | 故意不做         |
| built but not connected | 已实现但没接线     | Showcase                 | Showcase         |

`NOT VERIFIED` 保留英文字面，因为 [`project.md`](project.md) § 八十一 明确要求用这个标记记录未能验证的平台。

---

## 安全姿态，简述

Luma 会打开不是自己创建的文件、读取不是自己写的文档。完整说明见 [`docs/SECURITY.zh-CN.md`](docs/SECURITY.zh-CN.md)，要点如下：

- **渲染进程从不执行自己拼出来的东西。** 桌面端没有 `exec`、没有 shell、没有任何字符串插值的命令行。媒体工具通过 Rust 里的结构化参数构造器调用，参数是一份固定列表，调用方无法把它拼成字符串。
- **渲染进程从不持有本地路径。** 本地媒体通过自定义 `luma://` scheme 以**不透明 id** 提供，因此没有路径穿越可防，也没有 `file://` URL 会泄漏。
- **字幕只解析，不注入。** `.ass` 文件是不可信输入；它的标签会被解析成结构化片段，再渲染为元素。没有任何字幕内容会走到 `innerHTML`。
- **攻击者能控制的一切都有上限。** 字幕大小、播放列表大小、拖放大小、嗅探长度、请求超时——每一个都是有名字、有理由的常量，而不是一个“看起来够大”的数字。（重定向次数不在此列：fetch 从来不是 Luma 发起的，这条上限属于真正发起它的浏览器或媒体元素。[`docs/SECURITY.zh-CN.md`](docs/SECURITY.zh-CN.md) § 3 如实说明了这一点，而不是含糊带过。）
- **没有遥测，也没有任何路径离开本机。** 不在请求里，不在日志行里，也不在任务失败的诊断信息里。

---

## 许可证

MIT。
