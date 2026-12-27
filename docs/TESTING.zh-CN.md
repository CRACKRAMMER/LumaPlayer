> [English](TESTING.md) | 简体中文

# Luma — 测试

## 快速检查

在仓库根目录执行以下命令。脚本会生成本地媒体样本。生成的媒体、截图、追踪文件和报告均被 Git 忽略。

```sh
pnpm install --frozen-lockfile
pnpm fixtures
pnpm verify
pnpm build
pnpm desktop:build
pnpm verify:desktop
pnpm exec playwright install chromium webkit
pnpm exec playwright test --project=chromium --project=webkit
cargo test --manifest-path src-tauri/Cargo.toml --workspace --locked
```

## Vitest

`vitest.config.ts` 定义六个项目。通过 `pnpm exec vitest run --project apps` 等命令选择其一。项目层次如下。

| 项目 | 范围 |
| --- | --- |
| core | 媒体模型、队列、引擎、字幕、媒体库和共享工具 |
| architecture | 实际 ESLint 配置、导入边界、Tauri 设置、图标和启动主题 |
| platform | 适配器、文件授权、句柄存储和桌面桥接 |
| ui | React 通用组件、媒体控件、键盘和浮层 |
| apps | 应用外壳、导航、本地文件恢复、播放和全屏 |
| integration | 跨模块行为和主题初始化 |

### Setup 文件

`scripts/test-setup.ts`——四个 jsdom 项目共用：

| Polyfill                                 | 原因                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `@testing-library/jest-dom/vitest`       | 提供 matcher，并在 `afterEach` 里做 `cleanup()` 与 `vi.restoreAllMocks()`。 |
| `window.matchMedia`                      | 主题与「减少动态效果」都要读它。                                        |
| `ResizeObserver`、`IntersectionObserver` | Radix 和 `VirtualList` 在挂载时就会构造它们。                           |
| `setPointerCapture` 及其同类             | 滑杆和分隔条上的拖拽交互。                                              |
| `scrollIntoView`                         | 命令面板和菜单。                                                        |
| `HTMLMediaElement.play/pause/load`       | **桩（stub）。** 它们会 resolve，jsdom 里不发生任何解码。                |
| `URL.createObjectURL`                    | 返回 `blob:luma-test/<n>`；`revokeObjectURL` 是 no-op。                 |

文件开头的注释把话说得很明白：*「这里打的每一个桩都做了标记，好让测试永远不会把一个桩误当成一条
关于真实播放的通过断言。」* 真实播放的断言留在 Playwright 里，那里有真正的引擎。

`scripts/platform-test-setup.ts` 只有一行——`import "fake-indexeddb/auto"`——而它不是 mock。它是一份
真正的 IndexedDB：相同的事务模型，相同的「微任务队列在事务中途排空就自动提交」，相同的结构化克隆
规则。这一点很要紧，因为写这个仓储最难的地方在于**事务里的一个 `await` 会终结这个事务**，而一个
悄悄容忍这种写法的测试替身，恰好会让这个仓储绝不能有的那个 bug 通过评审。

---

## 3. 架构测试套件

四个文件，守的是别的任何东西都守不住的保证。

### `boundaries.test.ts`——56 个测试，跑的是真实配置

它 import 的是**真实的** `eslint.config.js`，对合成的代码片段（从不写盘）跑 `ESLint.lintText`，
然后逐条断言每一次拒绝：

| 分组                        | 拒绝                                                                                                                                                                              | 仍然允许                                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `@luma/ui` 的可复用性       | `@tauri-apps/*`、`@luma/media-core`、`@luma/player-core`、`@luma/media-ui`、`@luma/platform`、`@luma/library-core`、`@luma/subtitles`、`@luma/web`、`@luma/desktop`、`zustand`、`hls.js`、`dashjs` | `react`、`react-dom`、`@luma/tokens`                                               |
| `@luma/media-ui`            | `@tauri-apps/*`、`@luma/platform`、`@luma/library-core`、`react-router-dom`、`@tanstack/react-router`、`@luma/web`                                                                  | `react`、`@luma/ui`、`@luma/tokens`、`@luma/media-core`、`@luma/player-core`        |
| 无头核心包                  | `react`、`@luma/ui`、`@luma/media-ui`、`@luma/platform`、`@tauri-apps/*`、`zustand`                                                                                                | `@luma/shared`、`@luma/media-core`                                                 |
| 每一个 package              | `@luma/web`、`@luma/desktop`、`@luma/showcase`、`../../../apps/*`                                                                                                                    | —                                                                                 |

其中两条断言的存在，是因为**真的出过事**：

- **`the config parses the files it is pointed at` 排在最前面**，检查 `.ts` 和 `.tsx` 片段都能不带语法
  错误地解析。历史上那两次静默失效，都让下面每一条规则变成了空转——一个解析不了自己所检查的文件的
  配置，报不出任何违规；而一个只断言「拒绝」的套件，会在边界已经消失的时候照样通过。
- **`refuses React subpath imports, which a bare-name group would miss`**——`react/jsx-runtime` 不会被一条
  写成 `"react"` 的分组项拦住。

### `tauri-config.test.ts`

dev URL 的端口与 `apps/desktop/vite.config.ts` 钉住的端口一致；`strictPort` 是开着的；前端 dist 路径
正确；before 命令点名了正确的 pnpm filter。还有：

> **`allows the media scheme its own handler serves`**——CSP 的 `media-src` 必须包含 `luma:`，与
> `protocol.rs` 所提供的一致。一份漏掉应用自家媒体协议的 CSP，做出来的播放器在开发时能播，在
> release 构建里只剩一块黑矩形。

### `web-manifest.test.ts`

manifest 的 `theme_color` 和 `background_color` 是从 `@luma/tokens` 读出来的，而不是硬编码的。manifest
点名的每个图标，都按它声明的像素尺寸真实存在。可遮罩（maskable）图标存在。192 和 512 都声明了。
manifest 和 Apple touch icon 都从 `index.html` 里链了出来。**`public/` 里不留任何没人引用的 PNG。**

### `theme-boot.test.ts`

预绘制（pre-paint）主题脚本在每个入口里都是**同一个**脚本——所以在某个应用上修了、另一个没跟上，
构建就会失败。

---

## 4. 集成测试

`tests/integration/theme-boot.test.ts`，7 个测试，而它的名字就是它的全部范围：它把 `index.html` 里
那段真实的 inline 启动脚本跑在真实的 storage 上，断言一个往返——*从应用写入的那个 key 里，写出应用
读取的那个属性*；什么都没存时什么都不设置；存了一个不是主题模式的值时忽略它；storage 被拦住时也能
活下来。

它算集成测试而不是单元测试，是因为这两半活在两个不同的文件里，说着两种不同意图的语言：一个是 HTML
文件里的字符串，一个是 TypeScript package 里的 `THEME_STORAGE_KEY`。两个 package 各自的测试套件都
检查不了它们是否一致。

---

## 5. 浏览器验收

Playwright 在 4173 和 4174 端口运行生产构建的预览。Chromium 执行 `e2e/01` 至 `09` 的完整用例，包括对话框、布局、全屏、迷你播放器、真实媒体、错误恢复、国际化、无障碍、组件展示、持久化和上下文菜单。WebKit 运行首组启动和布局检查。执行 `pnpm test:e2e` 仅运行 Chromium。

### 为什么这些不放在 jsdom 里

其中三条主张是*测量*，而 jsdom 把每个盒子都报成零：

- **媒体库网格是虚拟化的**，而虚拟化是盒子的函数。在 jsdom 里网格是 0×0，窗口毫无意义；在浏览器里
  它有真实高度，所以测试量到的窗口就是用户拿到的那一个。
- **字幕浮层用 `cqh` 相对播放器自身的容器给文字定尺寸。** 容器查询单位在一个没有布局引擎的文档里
  没有意义。
- **token 是从真实计算样式里读出来的。** 一个定义了却从未被应用的 custom property，在浏览器里解析为
  空气——而这正是 `scripts/check-styles.mjs` 在更下面一层要抓的失效。

### fixture 是生成出来的

`scripts/generate-fixtures.mjs` 用 `testsrc2` 和 `sine` 配合 `-bitexact` 与 `-threads 1` 构建它们，
所以在任何装了同一个 ffmpeg 的机器上出来的都是同样的字节。三个媒体文件：

| 文件              | 编码格式                    | 它为什么存在                                                  |
| ----------------- | --------------------------- | ------------------------------------------------------------- |
| `direct-play.mp4` | H.264 baseline + AAC，6 秒  | 每个浏览器都能播。是「播放能用」的基线。                       |
| `alternate.webm`  | VP9 + Opus，4 秒            | **第二个**队列条目。靠时长区分。                               |
| `undecodable.mkv` | MPEG-2 视频 + MP2，2 秒     | 没有浏览器解得开。错误路径，真刀真枪地测。                     |

外加 `subtitles/sample.vtt`、`srt` 和 `styled.ass`、一个 `playlist.m3u`、一个 `notes.txt`，以及
`manifest.json`——后者点名每个文件、它的预期时长，以及它渲染时**必须**出现和**绝不能**出现在屏幕上的
那些字符串。

`styled.ass` 的断言是净化器的活儿，在屏幕上验收：带样式的词都在，而 `{`、`\i1` 和 `\c&H0000FF&` 都不
在，`Comment:` 那一行则从头到尾不出现。

### 两处对测试脚手架的让步，都是刻意的

- **`--autoplay-policy=no-user-gesture-required`。** 真实的拖放就是用户激活；而 `page.evaluate`
  里 `dispatchEvent` 出来的事件不算。这是对脚手架的让步，不是产品改动，`playwright.config.ts` 的
  注释里写明了这一点。
- **`workers: 1`、`fullyParallel: false`。** 两个 `webServer` 是共享的。并行 worker 会为它们争抢。

`trace: "retain-on-failure"` 和 `screenshot: "only-on-failure"` 都开着，所以 CI 里挂掉时会留下能看的
东西。

`e2e/support/luma.ts` 装着共享的脚手架：`fixture()` 读 manifest，返回字节和一个 MIME 类型；
`dropFiles()` 在页面里构造一个**真实的** `DataTransfer` 并派发真实的 `DragEvent`；`watchConsole()`
收集 console 错误和页面错误。最后这个就是 favicon 缺失能被抓到的原因——启动用例断言控制台零错误，
而对 `/favicon.ico` 的 404 就是一条。

---

## 6. Rust 与原生验收

工作区包括 `luma-media`、`luma-stream`、`luma-mpv` 和 `luma-desktop`。Linux 本地测试缺少 libmpv 或直接播放样本时可跳过原生解码。Linux CI 会生成样本，并将 `LUMA_TEST_APPDIR` 指向解包后的 AppImage 再测一次。这一步会检查运行时依赖和系统 PipeWire 客户端的优先级，缺少随包的库或回退到系统 libmpv 都会失败。CI 在 Linux 同时运行格式检查和 Clippy。

发行前还要用实际安装包检查 KDE 文件选择、窗口和任务栏图标，验证 Android 升级安装、本地视频、旋转、全屏、返回和原签名。各平台实测范围见[已知限制](KNOWN_LIMITATIONS.zh-CN.md)。

## 7. 设计系统自己的检查

`pnpm styles:check` 不是一个测试套件；它是一个验证步骤，而且它在 `pnpm verify` 里。

它从一个临时目录里，用**真实的** Tailwind 编译器编译**真实的**样式表，编译对象是一份探针文档，
里面每个桥接过的 token 各有一个工具类。然后它断言：

- 每个预期的工具类都存在，**并且指向它自己的 token**——**22 个 token 共 60 个工具类**
- 没有自引用（`--color-x: var(--color-x)`），也就是「挡在那个一词之差的回归和某个非常令人困惑的
  下午之间的唯一一样东西」
- 桥接拼写为 `@theme reference inline`
- 恰好一个 `@import "tailwindcss"` 和一个 `@import "@luma/tokens/css"`
- token 确实进到了输出里
- **设计系统是被递归扫描的**——两个探针，来自 `components/button/button.tsx` 和
  `components/feedback/toast.tsx`（往下两层），只有当 `@source "./"` 活下来时它们才会出现

最后一条是*独立于*第一条失败的，而这份独立正是「扫描会递归」的证据，而不只是「扫描碰巧发生了」。

---

## 8. 刻意不覆盖的部分

| 事项                                                                     | 原因，以及它记录在哪里                                                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 用鼠标拖动把手                                                            | jsdom 没有布局；合成的拖拽断言的是事件处理器，不是拖拽本身。                                                                        |
| `<img>` 加载封面图失败时的 `onError`                                      | jsdom 里没有一张图片可以失败。                                                                                                      |
| 桌面窗口的 `alwaysOnTop`，以及真实 `luma://opened` 事件的投递              | jsdom 里没有 Tauri 运行时。这里全绿说明适配器**请求**得对，不代表外壳会应答。                                                       |
| 桌面端操作系统层面的那次拖拽                                               | Tauri 从不把 `DataTransfer` 交给 WebView。全绿说明分类和读取是对的，不代表把文件拖到窗口上能用。                                    |
| 拒绝信息的线上格式与 Rust 序列化器之间的一致性                             | 断言是对着手写的字面量做的；见 [安全说明](SECURITY.zh-CN.md)。                                                     |
| Canvas 污染与跨域截帧                                                     | 只有运行时才检测得出来——预先检查只会多出一种出错的方式，却抓不到真正的情形。                                                       |
