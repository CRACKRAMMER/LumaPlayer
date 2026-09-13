> [English](ARCHITECTURE.md) | 简体中文

# Luma — 架构

> 分层、依赖规则，以及每条边界为什么划在现在的位置。

---

## 1. 全貌

```
                            ┌──────────────────────────────────────┐
                            │              apps/                   │
                            │   web   ·   desktop   ·   showcase   │
                            └──────────────────────────────────────┘
                                          │
              ┌───────────────────────────┼───────────────────────────┐
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │  @luma/       │          │  @luma/        │          │  @luma/        │
      │  media-ui     │          │  player-core   │          │  library-core  │
      └───────────────┘          └────────────────┘          └────────────────┘
              │                           │                           │
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │   @luma/ui    │          │ @luma/         │          │  @luma/        │
      │               │          │ media-core     │          │  platform      │
      └───────────────┘          └────────────────┘          └────────────────┘
              │                           │                           │
              ▼                           ▼                           ▼
      ┌───────────────┐          ┌────────────────┐          ┌────────────────┐
      │ @luma/tokens  │          │  @luma/shared  │          │    src-tauri   │
      └───────────────┘          └────────────────┘          │    (Rust)      │
                                                             └────────────────┘
```

请把它读成**四条彼此独立的主干**，它们只在应用层相遇：

- **设计主干** —— `tokens → ui → media-ui → apps`
- **播放主干** —— `shared/media-core → player-core → 平台适配器 → apps`
- **媒体库主干** —— `library-core → 平台存储适配器 → apps`
- **文本主干** —— `@luma/subtitles` 自成一条：它被 `media-ui` 和应用导入，自己却只导入 `shared`。

之所以要四条主干，而不是一条叠起来的依赖链，关键在于：**任何一条都够不到另外两条**。改动设计系统弄不坏播放；改动媒体领域弄不坏媒体库；而这两条都够不到平台 SDK。

---

## 2. 依赖规则

**低层永远不能导入高层。** 这不是约定俗成，而是 [`eslint.config.js`](../eslint.config.js) 里的 `no-restricted-imports`；一旦违反，`pnpm lint` 就会失败。

| 文件集合 | **不得**导入 |
| --- | --- |
| **每一个** package（9 个） | `@luma/web`、`@luma/desktop`、`@luma/showcase`，以及相对路径写法 `../../../apps/*` —— 任何 package 都不许伸手进应用。 |
| `player-core`、`media-core`、`subtitles`、`library-core` | `react`、`react-dom`、`react/*`、`@luma/ui`、`@luma/media-ui`、`@luma/platform`、`@tauri-apps/*`、`zustand`、`hls.js`、`dashjs` |
| `media-ui` | `@tauri-apps/*`、`@luma/platform`、`@luma/library-core`、`react-router*`、`@tanstack/react-router` |
| `ui` | `@luma/media-ui`、`@luma/player-core`、`@luma/media-core`、`@luma/platform`、`@luma/library-core`、`@luma/subtitles`、`@tauri-apps/*`、`zustand`、`hls.js`、`dashjs` |

需求文档对 `@luma/ui` 的要求最严，落到规则上也是最严的一条：一个知道视频为何物的设计系统，就不是设计系统了。`@luma/ui` 可以导入 `react`、`react-dom`、`@luma/tokens` 以及它自己的基础组件，别的一概不行。

### 为什么这些规则写成并集，而不是层层追加

```js
{
  files: ["packages/ui/src/**/*.{ts,tsx}"],
  rules: {
    "no-restricted-imports": ["error", { patterns: [NO_MEDIA_IMPORTS, NO_APP_IMPORTS] }],
  },
}
```

在 ESLint 的扁平配置（flat config）里，两个同时命中、又都设置了 `no-restricted-imports` 的对象**不会**合并：后一个定义会直接**替换**掉前一个。所以每个配置块都是一份自包含的并集，`NO_APP_IMPORTS` 在每一个配置块里都重写一遍，而不是在某个通用配置块里声明一次。

**把通用配置块放在具体配置块之后，会悄无声息地抹掉边界。** [`tests/architecture/boundaries.test.ts`](../tests/architecture/boundaries.test.ts) 就是为此而存在：它拿**真实的**配置去跑合成的代码片段，逐条断言每一次拒绝；而且**首先**断言这份配置能解析 TypeScript 和 TSX —— 因为历史上那两次静默失效，都让排在它们下面的每一条规则形同虚设。

---

## 3. 边界为什么划在这里

### `@luma/ui` 不知道媒体的存在

它有 29 个组件：按钮、表单字段、开关、浮层、布局、反馈。没有任何一个接受 `MediaSource`、cue 或 track。它是一个从未听说过 Luma 的 React 项目也能装上就用的设计系统 —— 参见 [设计系统 § 8](DESIGN_SYSTEM.zh-CN.md#8-在从未听说过-luma-的项目中使用-lumaui)。

### `@luma/media-ui` 不知道平台的存在

它负责渲染播放器界面、控制条、时间轴、字幕浮层和媒体库网格。它**不**关心这些字节来自 `blob:`、`luma://` id 还是 `https://` URL —— 它接收一个 `<video>` 元素或一个 ref，往里放什么由应用决定。它不能导入 `@tauri-apps/*` 或 `@luma/platform`，所以「桌面端需要另一个略有不同的播放器」这种错误，它根本没有机会犯。

### `@luma/player-core` 不知道 React 的存在

状态机是一个作用于普通数据的 reducer；控制器是一个带 `subscribe` 的类。两者都能在 Node 里测试，完全不需要 DOM —— 这正是仓库里那 1 978 个测试跑起来连 jsdom 的影子都见不到的原因（`core` 与 `architecture` 是仅有的两个配了 `environment: "node"` 的 Vitest 项目）。UI 与播放的解耦发生在**类型**层面，而不是靠约定。

### `@luma/platform` 是唯一知道自己身处哪个构建的层

一个接口，三套实现。所有带平台色彩的东西 —— 存储、对话框、拖放、媒体工具、窗口装饰、启动参数 —— 都经由它抵达，由应用把它注入。某个核心 package 如果直接伸手去拿 `@luma/platform`，适配器就失去了意义；正因如此，`@luma/platform` 同样列在无头 package 的禁止清单上。

### `src-tauri` 处在不透明 id 边界的另一侧

渲染层从不持有本地路径。Rust 侧维护一个注册表，把用户授权根目录内的规范路径映射成随机的不透明 id，再通过自定义的 `luma://` scheme 提供字节流。渲染层要的是一个**媒体 id**；它无法表达「旁边那个文件」，因为请求里根本没有路径可供修改。参见 [安全](SECURITY.zh-CN.md) 与 [媒体管线 § 9](MEDIA_PIPELINE.zh-CN.md#9-ffmpeg--仅桌面端)。

---

## 4. Package 清单

| Package | 依赖 | 职责 |
| --- | --- | --- |
| `@luma/shared` | 无 | `Result`、守卫、id、时钟、日志器、环形缓冲区、结构化错误信封。 |
| `@luma/tokens` | 无 | 31 个 token、由它们生成的 CSS、主题运行时。 |
| `@luma/ui` | `tokens`、React、Radix | 设计系统。 |
| `@luma/media-core` | `shared` | 媒体领域：媒体来源、轨道、容器、编码、媒体能力、M3U、指标。 |
| `@luma/player-core` | `shared`、`media-core` | 状态机、引擎接口、三个引擎、控制器。 |
| `@luma/subtitles` | `shared` | 四个解析器、净化器、cue 时间轴、双字幕合成。 |
| `@luma/library-core` | `shared`、`media-core` | 仓库、条目、文件夹、进度、历史、播放列表、扫描、后台任务、缓存。 |
| `@luma/media-ui` | `ui`、`tokens`、`media-core`、`player-core`、`subtitles`、React | 播放器界面、控制条、时间轴、字幕浮层、媒体库网格、音乐模式。 |
| `@luma/platform` | `shared`、`media-core`、`library-core` | 六份契约，以及它们的 web、desktop、memory 三套实现。 |

`@luma/shared` 不导入任何东西。`player-core` 和 `library-core` 之所以能跑在 worker 里、Node 里，以及没有 DOM 的测试里，靠的就是这一点。

### 四个独立 package

`@luma/ui`、`@luma/player-core`、`@luma/subtitles` 和 `@luma/library-core`，每一个都能被从未听说过 Luma 的项目直接使用。这是需求文档的要求，而它们各自的结构也正是为此设计的：

- `@luma/ui` —— 不碰媒体、不碰平台、没有全局状态。用子路径导出，让消费者只为用到的部分付费。
- `@luma/player-core` —— 不依赖 React，也不带任何对打包器可见的流媒体依赖（hls.js 和 dash.js 都是**注入**的），不依赖平台 SDK。
- `@luma/subtitles` —— 只解析文本，不知道视频为何物。
- `@luma/library-core` —— 自己没有存储引擎；仓库只是一个接口。

---

## 5. 组合根

应用构造一个对象，然后把它一路传下去：

```ts
// apps/web/src/lib/session.ts
export interface LumaSession {
  readonly platform: PlatformAdapter;
  readonly library: LibraryService;
  readonly scanner: LibraryScanner;
  readonly scanStatus: …;
  readonly player: PlayerFrame;
  dispose(): Promise<void>;
}
```

```tsx
// apps/web/src/main.tsx
mount(createSession({ platform: createWebPlatformAdapter() }));

// apps/desktop/src/main.tsx — the entire difference
const platform = await createDesktopPlatformAdapter();
mount(createSession({ platform, resolveLocalSource: createLocalSourceResolver() }));
```

`apps/desktop` 只有**两个源文件**。它导入 `@luma/web` 的 `App`、`mount`、`createSession`，以及它的各个页面和样式表；自己提供的只有一样东西：一个平台适配器和一个本地来源解析器。整个桌面构建不过是两个问题的不同答案。

`App` 把 session 当作 **prop** 接进来，而不是自己导入一个 —— 机制就在这里：外壳以下的任何东西都分辨不出自己拿到的是哪个适配器。如果外壳自己导入 session，两个构建就得要两个外壳，而分歧正是从第二个外壳开始的。

---

## 6. 横切决策

| 决策 | 原因 |
| --- | --- |
| **pnpm workspaces，不用 Turborepo** | 工作区依赖图本身就能给出拓扑排序的构建顺序。再加一个工具，只会多出一份缓存和一个配置文件，什么也换不来。 |
| **一份版本目录**（`pnpm-workspace.yaml`、`catalog:`） | 升版本只发生在一个地方。各 package 一律写 `"catalog:"`，绝不写版本区间。 |
| **package 通过 `exports` 直接导出 TypeScript 源码** | Vite 和 Vitest 直接消费源码，所以**开发流程里没有逐 package 的构建步骤**。`tsc` 只做类型检查。等到真要发布的那天，`publishConfig` 会把入口改写成 `dist/`。 |
| **流媒体库一律注入，绝不导入** | `createHlsEngine({ hls: Hls })`。无头 package 一旦导入 `hls.js`，就会把一个对打包器可见的依赖拖进每一个消费者 —— 而 lint 会拦下这个导入，让注入不会悄悄变回导入。 |
| **元素自身持有的状态，以引擎的上报为准** | 音量、静音、速率和主字幕槽位都活在 `<video>` 里。跟这个元素对着干，只会得到一个与画面不一致的 UI。 |
| **「一条命令，一个事件」** | 引擎上报只在内容发生变化时才转发。一次用户操作却产生两个事件的事件流，没法在它上面盖房子。 |
| **`SupportLevel` 是三值** | `supported` / `unsupported` / `unknown`。`unknown` 是一个真实的答案，绝不会被压成 `false`。 |
| **`supports(level)` 的语义是「unknown 就去试」** | 试着放一次、失败了，用户至少能读到一条错误；直接拒绝，只会得到一个看起来永远坏着的控件。 |
| **每个应用只有一份样式表** | `apps/*/src/styles.css` 导入 `@luma/media-ui/styles.css`，后者再导入 `@luma/ui/styles.css`。一个应用里放两份样式表，层叠结果就取决于打包器先走到哪个导入。 |
| **Rust 工作区与 pnpm 工作区彼此独立** | `src-tauri/Cargo.toml` 是 Cargo 的根。`cargo test --workspace` 从那里运行。 |

---

## 7. Rust 一侧

```
src-tauri/
  Cargo.toml                  workspace root + the `luma-desktop` app package
  crates/luma-media/          argv · tool · limits · path · url · redact · error
  crates/luma-stream/         registry · range
  src/main.rs                 two lines
  src/lib.rs                  wiring: plugins, scheme, setup, invoke_handler (195 lines)
  src/protocol.rs             the `luma://` handler (518 lines)
  src/commands/               mod · library · media · documents · system — 23 commands
  src/state.rs                the media registry, the job table, the session directory
  src/tool_run.rs             process execution, cancellation, deadlines
```

**与安全相关的关键逻辑，都放在不依赖 Tauri 的 crate 里。** `cargo test -p luma-media` 不需要任何系统库。若把这些守卫藏在一个 `tauri` 依赖后面，就只能在一台能链接 GUI 的机器上测试它们 —— 也就是说，实际上永远进不了 CI。正因如此，`argv.rs`（1 131 行参数构造与输入守卫）才会待在一个库 crate 里，而不是待在 shell 里。

`lib.rs` 里设置了 `#![forbid(unsafe_code)]` 和 `#![warn(missing_docs)]`。

### 命令边界

每个命令都接收一个带类型的请求结构体。**只有位于用户在原生对话框中选中的目录之内，路径才会被真正操作** —— 根目录只能由 `library::pick_and_grant_folder` 授予，它的选择器跑在 Rust 侧；而 `is_within_granted_root` 会做路径规范化，所以用符号链接跳出目录树同样过不了检查，而不只是 `..` 过不了。

TypeScript 侧刻意**没有通用的 `run(command, args)`**。`MediaToolsContract` 暴露的是带结构化参数的具名操作，argv 由 Rust 侧根据带类型的字段构造。整个边界上没有任何一个函数接受以文本形式给出的命令。

---

## 8. 接下来读什么

| 问题 | 文档 |
| --- | --- |
| token 是怎么变成工具类的？ | [设计系统](DESIGN_SYSTEM.zh-CN.md) |
| 一个文件是怎么变成画面的？ | [媒体管线](MEDIA_PIPELINE.zh-CN.md) |
| 桌面端能做哪些浏览器做不到的事？ | [平台](PLATFORM.zh-CN.md) |
| 哪些有防御，哪些没有？ | [安全](SECURITY.zh-CN.md) |
| 这一切是怎么测试的？ | [测试](TESTING.zh-CN.md) |
| 还缺什么？ | [已知限制](KNOWN_LIMITATIONS.zh-CN.md) |

