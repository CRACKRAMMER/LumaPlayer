> [English](DEVELOPMENT.md) | 简体中文

# Luma — 开发

> 工具链、它逼出来的那些决定，以及在这个仓库里怎么干活。

---

## 1. 跑起来

```bash
pnpm install

pnpm dev              # web app            → http://localhost:5173
pnpm dev:showcase     # component workbench → http://localhost:5175
pnpm desktop:dev      # the Tauri window   → http://localhost:5174
```

`dev` 之前**没有构建步骤**。各 package 通过自己的 `exports` 映射直接导出 TypeScript 源码，Vite 直接对它做转译，所以修改 `packages/ui/src/button/button.tsx` 会立刻反映到正在运行的应用里，中间没有任何编译环节。`pnpm build` 是为了产出生产包，不属于日常开发内循环。

### 环境要求

| 工具           | 版本                      | 用途                                    |
| -------------- | ------------------------- | --------------------------------------- |
| Node           | 22.13+ / 24 / 26+（已验证 26.8.2）     | 所有操作                                |
| pnpm           | 12.31.0                    | 工作区                                  |
| Rust           | ≥ 1.96（已验证 1.96.0）   | `pnpm desktop:*`、`cargo test`          |
| ffmpeg         | ≥ 9（已验证 9.0.1）       | `pnpm fixtures`；桌面端媒体工具链       |
| webkit2gtk-4.1 | 2.52.6                    | Linux 上的桌面端构建                    |

`packageManager` 在 `package.json` 里锁死，所以 pnpm 版本不匹配时它会直接拒绝运行，而不是悄悄产出一份略有差异的 lockfile。

> **如果 pnpm 不在你的 `PATH` 里：** 这台机器把它放在 `~/.local/bin/pnpm`，并写进了 `~/.zshrc`。
> 非交互式 shell 不会读取那个文件，所以脚本需要在任何 `pnpm` 或 `npx` 调用之前先执行
> `export PATH="$HOME/.local/bin:$PATH"`。

### 验证关卡

```bash
pnpm verify     # lint && typecheck && styles:check && test
```

每次提交前都跑一遍。如果这个项目有 CI，CI 跑的就是它。

---

## 2. 工具链，以及它逼出来的决定

版本只存在于一个地方：[`pnpm-workspace.yaml`](../pnpm-workspace.yaml) 里的 `catalog:` 块。各 package 只写 `"catalog:"`，从不写版本范围，因此升版本只需要改一处。

| 工具           | 版本    | 说明                                                                    |
| -------------- | ------- | ----------------------------------------------------------------------- |
| TypeScript     | 7.0.2   | **Go 原生移植版** —— 见下文。                                            |
| Vite           | 8.3.0   | 基于 Rolldown。                                                          |
| Vitest         | 5.0.0   | 6 个 project；见[测试](TESTING.zh-CN.md)。                               |
| React          | 19.3.0  |                                                                          |
| ESLint         | 10.10.0 | flat config。                                                            |
| Tailwind       | 4.3.3   | 既是 Vite 插件，也是一个可执行文件形式的编译器。                          |
| Playwright     | 1.63.0  | Chromium 1243。                                                          |
| Rust / Cargo   | 1.96.0  | Edition 2021。                                                           |

### TypeScript 7 是一个 Go 二进制，而这有后果

TypeScript 7.0.2 是原生移植版。它**不暴露任何 compiler API**，这意味着：

1. **装不了 `typescript-eslint`。** 它要驱动那套 API，而且它的 peer range（`<6.1.0`）本来就把这个编译器排除在外。于是 ESLint 只能改用 `@babel/eslint-parser`，并配置成 `babelrc: false`、`configFile: false` 加显式的 `parserOpts.plugins` —— 只有这一种组合会跳过 `@babel/core`，直接调用 `@babel/parser`。
2. **类型正确性归 `tsc` 管，语法与边界归 ESLint 管。** 规则集由语法规则、React 规则和架构导入边界组成。类型感知的 lint 规则一条也不存在，而且也不可能存在。
3. **边界规则依赖解析器正常工作。** 一份悄悄不再解析 TypeScript 的配置不会报出任何违规，看上去一片绿。这就是为什么 [`tests/architecture/boundaries.test.ts`](../tests/architecture/boundaries.test.ts) 首先要断言这份配置确实能解析 `.ts` 和 `.tsx` —— 也是它存在的全部理由。

### Tailwind v4 从工作目录开始扫描

Tailwind 靠扫描构建时的工作目录来发现类名，并且**忽略 `node_modules`** —— 而每个 workspace package 恰好只能通过 `node_modules` 被访问到。所以，凡是自带组件的 package，都要声明自己的源码目录：

```css
@source "./";
@source not "./**/*.test.{ts,tsx}";
```

没有这两行，组件照样编译、照样发布、照样渲染，但落到页面上是**没有样式的**，而且构建成功、日志里一个字都没有。`scripts/check-styles.mjs` 用真正的编译器编译真正的样式表，专门探测的正是这种情况。

### 安装脚本默认被拒绝

`pnpm-workspace.yaml` 里设置了 `allowBuilds: { "@parcel/watcher": false }`。它是 Tailwind 可选的本地文件监听器，没有它 Tailwind 会退回到轮询 —— 而本仓库从不轮询，因为 `pnpm styles:check` 只编译一次就退出。

---

## 3. 仓库约定

### 格式化

Prettier，JS 和 TS 中**使用双引号**。`pnpm format` 负责写入，`pnpm format:check` 是验收关卡。这件事没什么可讨论的：跑一下格式化工具。

### 日志

`no-console` 放行 `console.warn` 和 `console.error`，除此之外什么都不放。想看点东西，就用应用本身；想上报点东西，就用 `@luma/shared` 的 logger。

### Lint

`eslint .`，输出是干净的 —— 没有 error，也没有 warning。脚本并没有传 `--max-warnings=0`，所以单凭一条 warning 不会让命令失败；但标准依然是零，当前的工作树也达到了这个标准。**不要加 eslint-disable。** 如果某条规则不对，该改的是规则本身，并写明理由；如果确实需要 `@ts-expect-error`，理由要写在同一行上。

### 提交

Conventional commits：`feat`、`fix`、`perf`、`refactor`、`test`、`docs`、`chore`、`build`、`ci`。

写着 `update stuff`、`fix things` 或 `final` 的提交不予接受，为整个 milestone 塞一个巨型提交同样不行。一个提交应当能独立地被 review —— 如果提交信息里得用两次 “and”，那它多半应该拆成 2 个提交。

提交信息结尾加上：

```
Co-Authored-By: Claude Code <noreply@anthropic.com>
```

### 代码

需求书定下、本仓库照做的规则：

- **不滥用 `any`。** 用 `unknown` 加一层守卫；那些 strict 开关打开是有原因的。
- **不要巨型组件、巨型 store、巨型 Rust command 模块或巨型 switch。** 一个文件如果自己需要目录，那它就该拆。
- **不要复制粘贴。** 两处长得像的调用点是一个信号，不是一种模式。
- **不要 magic number。** 每个需要读者去查的常量都要有名字，并配上注释说明*为什么是这个值* —— 见[安全](SECURITY.zh-CN.md)里的各项上限表。
- **不要空 `catch`。** 捕获到的错误要么被处理，要么被重新抛出，要么被转成一个值。
- **不要用 `TODO` 假装实现**，也不要用占位 UI 冒充已完成。
- **不要随手 disable lint，不要 `ts-ignore`。**

严格性在这里不是装饰：`noUncheckedIndexedAccess` 是那些解析器只能写成现在这样的原因，`verbatimModuleSyntax` 是每个纯类型导入都写成 `import type` 的原因。

---

## 4. 在工作区里干活

### 添加依赖

先把版本加进 `pnpm-workspace.yaml` 的 `catalog:` 块，然后在需要它的 package 里写成 `"catalog:"` 引用。**永远不要在 package 里硬编码版本范围。**

在真正添加某个依赖之前，先确认哪个 package 有资格拥有它。`@luma/ui` 不能有 `zustand`，headless 核心不能有 `react`。lint 会告诉你，但事先知道能省一个来回。

### 添加 package

1. 创建 `packages/<name>/package.json`，包含 `name`、`description`、指向 `./src/index.ts` 的 `exports` 映射、把这些条目改写到 `dist/` 的 `publishConfig`，以及 `build`/`typecheck` 脚本。
2. 添加它的 `tsconfig.json`，继承 `tsconfig.base.json`。
3. 把它的路径加进根 `tsconfig.json` 的 references。
4. **把它的边界规则加进 `eslint.config.js`** —— 写成自包含的并集，最具体的放最后。记住[架构 § 2](ARCHITECTURE.zh-CN.md#2-依赖规则)里的 flat config 规则：重复出现的 `no-restricted-imports` 键是**替换**而不是合并，所以一个排在具体块之后的通用块会悄悄删掉那条边界。
5. 在 `tests/architecture/boundaries.test.ts` 里加一个用例。

### 给 `@luma/ui` 添加组件

1. `src/components/<family>/<name>.tsx`，配一段头部注释说明它是什么、以及**为什么长成这个形状** —— 现有组件就是模板。
2. 从 `src/index.ts` 导出它，**并且**在 `exports` 映射里加一个 subpath。
3. 使用 token，绝不用原始值。如果需要某个尚不存在的值，先加一个 token（[设计系统 § 9](DESIGN_SYSTEM.zh-CN.md#9-新增一个-token)）。
4. 用 `focus-visible`，不要用 `focus`。错误状态用 `aria-invalid`，绝不用 data attribute。
5. 在它旁边放一个测试。能在 jsdom 里测的，就应该在 jsdom 里测。

### 添加 Tauri command

1. 在 `src-tauri/src/commands/` 里写带类型的请求 struct。
2. 在 `lib.rs` 里**唯一**的 `invoke_handler` 中注册它。
3. 校验每一个输入 —— 路径要对照已授权的根目录，URL 要过 `assert_fetchable_source`。
4. 任何可复用且与安全相关的逻辑，都放进 `crates/luma-media` 或 `crates/luma-stream`，在那里可以脱离 GUI 测试。
5. 写一个**名字本身就是保证**的测试，用一句话说清楚。

---

## 5. 脚本

| 脚本                     | 作用                                                                     |
| ------------------------ | ------------------------------------------------------------------------ |
| `pnpm verify`            | `lint && typecheck && styles:check && test`。验证关卡。                   |
| `pnpm lint` / `lint:fix` | 对整个仓库跑 ESLint。                                                     |
| `pnpm typecheck`         | 先 `tsc -p . --noEmit`，再跑每个工作区项目。                              |
| `pnpm test`              | 全部 6 个 Vitest project。跑单个用 `pnpm vitest run --project ui`。       |
| `pnpm test:coverage`     | 同一次运行加上 v8 coverage。没有阈值 —— 这是个用来看的工具。              |
| `pnpm test:e2e`          | Playwright。**必须先跑 `pnpm fixtures`。**                                |
| `pnpm fixtures`          | 用 ffmpeg 生成 E2E 媒体。不提交进仓库 —— 那是真实视频。                   |
| `pnpm styles:check`      | 用真正的 Tailwind 编译器编译设计系统的样式表。                            |
| `pnpm icons`             | 从 `src-tauri/icons/luma.svg` 生成各平台图标。                                             |
| `pnpm build`             | 先 package（按拓扑序），再 web，最后 showcase。                           |
| `pnpm desktop:build`     | 桌面端前端，输出到 `apps/desktop/dist`。要打安装包请用 `tauri build`。    |
| `pnpm clean`             | 删除构建产物和缓存。                                                      |

### 重新生成 token 样式表

`packages/tokens/src/tokens.css` 是生成出来的，**并且提交进仓库**：

```bash
LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens
```

如果你改了 `schema.ts` 却没有重新生成，`css.test.ts` 就会失败。这正是它的意义所在。

---

## 6. 调试

### 组件渲染出来没有样式

几乎总是 `@source`。检查 `packages/ui/src/styles.css` 里是否还有 `@source "./"`，然后跑 `pnpm styles:check` —— 它会指出缺失的是哪个 utility。

### 桌面窗口是空白的

先查端口。`apps/desktop/vite.config.ts` 固定使用 **5174** 并开启了 `strictPort: true`，而 `tauri.conf.json` 的 `devUrl` 必须与之匹配。`tests/architecture/tauri-config.test.ts` 会断言两者一致；否则真正的起因可能是另一个占着该端口的 Vite 实例，而它看上去会像是 Tauri 故障。

### `pnpm test:e2e` 报缺少 fixture

跑 `pnpm fixtures`。媒体是生成出来的，刻意不提交进仓库。

### Rust 测试编译不过

`cargo test --workspace` 必须在 **`src-tauri/`** 下运行 —— 那才是 Cargo workspace 的根目录。仓库根目录下没有 `Cargo.toml`，在那里运行会以 “could not find `Cargo.toml`” 失败。

### 加载时主题闪烁

`index.html` 里的内联脚本就是用来防止闪烁的，它在 React 之前执行。如果它失效了，`tests/architecture/theme-boot.test.ts` 本应捕获到 —— 它断言每个入口点里用的都是同一个脚本。

---

## 7. 阅读顺序

如果你刚接触这个仓库：先读 **[架构](ARCHITECTURE.zh-CN.md)** 了解整体形状，再读你即将改动的那部分所对应的文档，最后读代码。本仓库每个模块都有一段头部注释，解释它为什么长成现在这样，这些注释值得一读 —— 它们记录了一些否则会隐形的决策，而那些决策本来会被下一个人重新争论一遍。

