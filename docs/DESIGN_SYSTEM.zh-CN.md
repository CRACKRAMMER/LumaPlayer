> [English](DESIGN_SYSTEM.md) | 简体中文

# Luma — 设计系统

> `@luma/tokens` 与 `@luma/ui`。设计系统对媒体、播放器、存储和平台一无所知，而这一点是构建期就能保证的，不是一句意图 —
> 见 [架构 § 2](ARCHITECTURE.zh-CN.md#2-依赖规则)，那条边界就白纸黑字写在那里。

---

## 1. 三个层次

一个颜色只写**一次**，其余一切全部从这一处派生。

```
packages/tokens/src/schema.ts        ← the single source of truth (31 tokens)
        │
        ├── renderTokenCss()  ────▶  packages/tokens/src/tokens.css   (generated, committed)
        │                                    │
        │                                    ▼
        │                            @import "@luma/tokens/css"
        │                                    │
        │                    packages/ui/src/styles.css
        │                    ├── @import "tailwindcss"
        │                    ├── @source "./"                    ← load-bearing
        │                    └── @theme reference inline { … }   ← the bridge, 22 entries
        │                                    │
        │                                    ▼
        │                    packages/media-ui/src/styles.css  → apps/*/src/styles.css
        │
        └── themeTokenValues(theme) ──▶  values as data, for tests, canvas and SSR
```

| 文件                             | 行数 | 职责                                                                        |
| ------------------------------- | ----- | -------------------------------------------------------------------------- |
| `packages/tokens/src/schema.ts` | 461   | `TOKENS` — 每一个值、它所属的分组、它的描述和它的取舍理由                    |
| `packages/tokens/src/css.ts`    | 183   | `renderTokenCss()` — 从 schema 渲染出样式表文本                              |
| `packages/tokens/src/tokens.css`| 114   | **由生成得到并提交入库。** 文件头写明了这一点；`css.test.ts` 会在它漂移时失败 |
| `packages/tokens/src/theme.ts`  | 220   | 各种模式、`applyTheme`、系统偏好的接入端口                                   |
| `packages/tokens/src/contrast.ts`| 155  | WCAG 数学计算 — 刻意**不**从 `index.ts` 导出                                 |

`tokens.css` 选择提交入库，而不是在构建时生成，是为了让使用者不必运行我们的代码就能读到它。重新生成的方式是：

```bash
LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens
```

`css.test.ts` 会把这个文件与 `renderTokenCss()` 的结果逐字比对，不一致就失败，所以那句“由生成得到”是被强制执行的，而不是被信任的。

---

## 2. token 集合

**31 个 token。** 其中 19 个是 `themed`（各带一份浅色值和一份深色值），12 个是 `static`（只有一个值，在浅色块里声明，其余继承）。分组顺序同时也是样式表的输出顺序。

### 表面 — 5

| Token                     | 职责                                                              |
| ------------------------- | ----------------------------------------------------------------- |
| `--color-background`      | 页面本身。层级最低的一层。                                          |
| `--color-surface`         | 静置在页面之上的一块面板。                                          |
| `--color-surface-elevated`| 静置在面板之上的一块面板 — 菜单、对话框、播放器控件层。              |
| `--color-surface-hover`   | 指针悬停处的填充。它被对比度测试封了顶 — 见 § 4。                    |
| `--color-overlay`         | 模态框背后的遮罩。                                                  |

### 文本 — 3

| Token                | 职责                                                                    |
| -------------------- | ----------------------------------------------------------------------- |
| `--color-text`       | 正文。                                                                    |
| `--color-text-muted` | 次级：说明文字、元数据、控件自身的标签。                                    |
| `--color-text-subtle`| 三级文字，也是禁用态标签的颜色。**尚能通过 4.5:1 的最后一级**。              |

### 状态 — 8

`--color-danger` / `--color-danger-foreground`、`--color-warning` / `--color-warning-foreground`、
`--color-success` / `--color-success-foreground`，以及它们所参照的那一对，
`--color-accent` / `--color-accent-foreground`。

每一种填充都配了一个**在该填充之上**仍然清晰可读的前景色。`--color-accent` 既要能当背景（主按钮），
又要能当前景（链接），所以对比度测试两种用法都测，而不是替它假定其中一种。

### 边框 — 3

| Token                  | 职责                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `--color-border`       | 装饰性分隔。WCAG 2.1 § 1.4.11 予以豁免 — 它并不是标示边界的唯一手段。                        |
| `--color-border-strong`| **本身就是控件标识**的那种边界。按 3:1 要求。                                               |
| `--color-focus-ring`   | 焦点环。它被画在什么之上，就要对什么满足 3:1。                                              |

### 播放器 — 4

`--player-overlay`、`--player-control-background`、`--player-control-foreground`、
`--player-control-active`。

叠在视频之上的控件层不能假定背景：它背后那一帧可能是一片过曝的白色雪原，也可能是一间漆黑的室内。
这四个 token 按点名的最坏情况来测 — 对白色满足 4.5:1 — 而不是对应用自身的表面来测。

### 圆角 — 3

| Token              | 值     | 职责                                                                     |
| ------------------ | ------ | ----------------------------------------------------------------------- |
| `--radius-control` | 8px    | 按钮、输入框，任何可点击的东西。                                           |
| `--radius-panel`   | 12px   | 面板和对话框 — 比控件大一级，面板才读起来像更大的那个物体。                 |
| `--radius-pill`    | 9999px | 完全圆角。不用 `50%`，因为它会把非正方形的盒子变成椭圆。                     |

### 控件 — 3

| Token                 | 值    | 职责                                                    |
| --------------------- | ----- | ------------------------------------------------------ |
| `--control-height-sm` | 28px  | 紧凑的行、工具栏。                                        |
| `--control-height-md` | 36px  | 默认值。                                                 |
| `--control-height-lg` | 44px  | WCAG 2.5.5 的触控最小尺寸，也是媒体控件的尺寸。             |

疏密靠**挑一个高度**来决定，绝不靠覆写组件的内边距。

### 动效 — 2

| Token            | 值    | 职责                                  |
| ---------------- | ----- | ------------------------------------ |
| `--motion-fast`  | 100ms | 悬停、聚焦、一个翻转的状态。            |
| `--motion-normal`| 200ms | 面板入场、布局落定。                     |

### **不存在**的东西

没有 `--space-*`、`--shadow-*`、`--z-*`、`--font-*`、`--tracking-*`、`--leading-*` 或
`--subtitle-*` 这类 token。间距、字体排印和层叠顺序直接用 Tailwind 的原始工具类。这是一个决定，
而不是一处遗漏：这些尺度在 Tailwind 自己的 theme 里已经是单一来源了，再声明一遍只会让同一个值有两个名字。
层级刻意**不**用阴影来表达 — 见 § 4。

---

## 3. 主题

三种模式，两个解析后的主题。

```ts
THEME_MODES    = ["light", "dark", "system"]
RESOLVED_THEMES= ["light", "dark"]
THEME_ATTRIBUTE= "data-theme"
THEME_STORAGE_KEY = "luma.theme"
```

`applyTheme(root, mode)` 写入的是**模式**，不是解析后的主题。`data-theme="system"` 是一个真实的属性值，
意思是“不覆写”，由样式表去解析它。如果改写解析后的值，应用就会对“系统在日落时切换主题”这件事失聪 —
因为那个决定早已做出并被冻结了。

`renderTokenCss()` 产出四个选择器块，它们全部来自同一份声明列表：

```css
:root, [data-theme="light"] { … }                                    /* light base */
[data-theme="dark"] { … }                                            /* explicit dark */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { … }                              /* system dark */
}
@media (prefers-reduced-motion: reduce) {
  :root, [data-theme="light"], [data-theme="dark"] { … }             /* motion collapse */
}
```

深色块里只放那 19 个 themed token；12 个 static token 在浅色块里声明一次，其余继承。
`color-scheme: light` / `dark` 一并输出 — 但它没有做成 token，因为消费它的是浏览器自己的部件
（滚动条、表单控件、画布底色），而不是我们的 CSS。

深色选择器匹配的是**任意元素**，而不只是 `:root`，所以可以把任意一棵子树强制成深色：

```html
<div data-theme="dark"><!-- a dark surface inside a light page --></div>
```

### 首次绘制前不闪烁

`index.html` 里的一段内联脚本会在首次绘制之前读取 `localStorage["luma.theme"]` 并写入属性。此后要改主题，
用运行时里的 `useTheme` — 它**不能**取代那段脚本，因为 React hook 在首次绘制之后才运行，从那里再改，
闪烁已经无法避免。`onResolve` 是给那些需要拿到解析结果、而不只是让 CSS 生效的消费者准备的：
`<meta name="theme-color">`、canvas 渲染，以及桌面窗口自身的标题栏。

对存储的访问包在 `try` 里：`localStorage` 被挡住时（Safari 无痕模式、被锁死的配置文件），
用户失去的应该只是“记住的主题”，而不是整个应用。

---

## 4. 对比度实测

`packages/tokens/src/contrast.ts` 实现 WCAG 的相对亮度和对比度计算；`contrast.test.ts` 会把 `TOKENS` 里
**每一个**对比度都算一遍，不达标就让构建失败。一个在截图里看着挺好、却过不了 AA 的颜色，会让 `pnpm test` 失败。

| 对象                                | 门槛  | 依据             |
| ----------------------------------- | ---- | --------------- |
| 正文文本                             | 4.5:1| WCAG 2.1 § 1.4.3|
| 状态填充                             | 4.5:1| WCAG 2.1 § 1.4.3|
| 用于标识控件的边界                    | 3:1  | WCAG 2.1 § 1.4.11|
| 焦点环                               | 3:1  | WCAG 2.1 § 1.4.11|
| `--player-*` 叠在白色画面上          | 4.5:1| § 4.3，点名了最坏情况 |

文本和填充各自都要对**每个主题的六种背景**做检查 — 三个层级，以及把悬停填充叠加到这三个层级上得到的
另外三种。叠加这件事很关键：`--color-surface-hover` 本身也被封了顶，因为更重的填充会花掉最暗那级文字
所需的余量。

状态填充要同时过两道线。上面那条 4.5:1 管的是**压**在填充之上的标签；填充本身还必须对**六种背景**中的每一种都达到 **3:1**（§ 1.4.11）—— 因为一个和身后底色同色的状态填充，什么也标示不出来。

这套层级是按留有余量来选的，不是卡着线选的：

| 主题 | `--color-text` | `--color-text-muted` | `--color-text-subtle` |
| ---- | -------------- | -------------------- | --------------------- |
| 浅色 | 16:1           | 7:1                  | 5.2:1                 |
| 深色 | 19:1           | 13.5:1               | 7.8:1                 |

任何一级都不低于 4.5:1。一路调暗到看不清，是这件事最常见的翻车方式。`--color-text-subtle` 的浅色值之所以
是定制的、而不是随手取一个现成的灰，原因正在于此：最顺理成章的那个候选值实测只有 4.4:1，是不及格的。

### 层级靠明度，不靠阴影

在两个主题里，层级都由表面阶梯来承担 — `background` → `surface` → `surface-elevated` — 不用边框，
也不用阴影。靠阴影搭出来的阶梯在深色模式里读作纵深感，在浅色模式里却读作脏；靠提亮则在两种模式下都读作纵深感。

---

## 5. 动效

在 `prefers-reduced-motion` 下，两个时长都收敛到 **1ms**，而不是 `0s`。长度为 0 的过渡永远不会触发
`transitionend`，而一个在等它的 toast 会永远留在屏幕上。

关键帧动画刻意**不**纳入 token 规则：转圈的东西得继续转。`animation` 归组件自己所有，也由组件自己关掉 —
`Progress` 和 `Skeleton` 上的 `motion-reduce:animate-none`，`StatusIndicator` 的扫描弧则直接停住。
`Toast` 自己管自己的倒计时，从不依赖过渡。

---

## 6. 组件契约

### 焦点

只用 `focus-visible`，从不用 `focus`。每次点击都亮一圈环，对鼠标用户什么信息都没传达。

```
outline-none focus-visible:ring-2 focus-visible:ring-focus-ring
             focus-visible:ring-offset-2 focus-visible:ring-offset-background
```

那个 offset 不是装饰：贴着强调色按钮画的环，和它要标识的东西是同一个颜色。这套写法用在 Button、Toggle、
Switch、Checkbox、Radio、Select、Tabs（trigger 和 panel）、TextField、SearchField、Slider 的滑块、
SplitPane 与 ResizablePanel 的分隔条，以及 Toast 的关闭按钮上。

### 禁用态

按钮、开关类控件、select 和 tabs 的 trigger 上用 `disabled:pointer-events-none disabled:opacity-50`；
输入类控件用 `disabled:cursor-not-allowed disabled:opacity-50`，这样光标本身还在说明原因。

### 无效态

只由 `aria-invalid` 驱动，不依赖其他任何东西，并且只有 `"true"` 会被上样式：

```
aria-invalid:border-danger aria-invalid:focus-visible:ring-danger
```

`"spelling"` 和 `"grammar"` 是同一个属性在表达完全不同的含义，用 `[aria-invalid]` 选择器会把拼写检查的
波浪线画成校验错误。

### 颜色是第二通道，永远不是第一通道

`StatusIndicator` 按耐久度从高到低的顺序把状态说了三遍：先是**形状** — 四个互不共享轮廓的剪影，它们在灰度、
色盲和强制颜色模式下都仍然成立 — 然后是状态**词**，最后才是作为确认的颜色。动效是第三个通道，去掉它没有任何代价。

### 组件里绝不出现裸值

一个组件只要伸手去拿裸值，这个值就没人测量了。受支持的做法是覆写语义 token：

```css
[data-theme="dark"] {
  --color-accent: #c084fc;
}
```

图标以 Lucide 的**组件**形式传入，而不是传一个元素，这样图标就会从容器继承尺寸和颜色。`IconButton` 强制要求
`aria-label` — 那是唯一给它命名的地方。

---

## 7. Tailwind 桥接是怎么工作的

`packages/ui/src/styles.css`：

```css
@import "tailwindcss";
@import "@luma/tokens/css";
@source "./";
@source not "./**/*.test.{ts,tsx}";

@theme reference inline {
  --color-background: var(--color-background);
  /* … 22 entries: every --color-* and every --radius-* */
}
```

- **`reference`** — 把名字注册进 Tailwind 的命名空间，但不输出任何东西。没有它，Tailwind 会把
  `--color-background: var(--color-background)` 输出进某个 layer，这就成了一个循环：它看起来是对的，
  直到 token 自己也搬进某个 layer，那时它就解析不出任何值了。
- **`inline`** — 让生成出来的工具类指向 `var(--color-*)`，而不是指向一份复制出来的字面量，
  这样一次主题切换才能抵达每一个工具类。
- **`@source "./"`** — Tailwind v4 靠扫描构建所在的工作目录来找类名，并且**忽略 `node_modules`**，
  而在这个 workspace 里，每一个 package 恰恰都是经由 `node_modules` 才能被找到的。缺少 `@source`，
  组件会照常编译、发布、渲染，然后以完全没有样式的样子出现：构建是绿的，日志是空的。

只有 `--color-*` 和 `--radius-*` 建了桥。`--player-*`、`--control-height-*` 和 `--motion-*` 刻意不建，
因为 Tailwind 没有对应的命名空间，而做别名会让一个 token 有两个名字。这些值用任意值语法取用：

```html
<div class="h-(--control-height-md) transition-colors duration-(--motion-fast)">
```

### 导入链

应用只导入 **`@luma/media-ui/styles.css`，别的都不导入**：

```
apps/web/src/styles.css
  └── @import "@luma/media-ui/styles.css"
        └── @import "@luma/ui/styles.css"
              ├── @import "tailwindcss"
              └── @import "@luma/tokens/css"
```

一个应用里有两条样式表，层叠结果就会取决于打包器碰巧先走到哪个 import。只留一个入口，就只有一种顺序。

---

## 8. 在从未听说过 Luma 的项目中使用 `@luma/ui`

需求在这一点上很严格，而且它是被强制执行的，不只是口头承诺：`@luma/ui` 不得导入 `@luma/media-ui`、
`@luma/player-core`、`@luma/media-core`、`@luma/platform`、`@luma/library-core`、`@luma/subtitles`、
`@tauri-apps/*`、`zustand`、`hls.js`、`dashjs` 或任何应用 — 一旦导入，`eslint.config.js` 会让 lint 失败。
它的组件只接收 props，不占有任何全局状态。

```bash
pnpm add @luma/ui @luma/tokens
```

```css
/* your app's stylesheet */
@import "@luma/ui/styles.css";
```

```tsx
import { Button } from "@luma/ui/button";
import { useTheme } from "@luma/ui/theme";

export function Toolbar() {
  return <Button variant="primary">Save</Button>;
}
```

应用代码里**从子路径导入**（`@luma/ui/button`）：那些才是受支持的入口，它们能避免打包器为了渲染一个组件
而拉进三十个组件。桶文件（`@luma/ui`）是给测试、Showcase 和不在乎这件事的消费者准备的。

### 这 29 个组件

| 类别       | 组件                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------- |
| **按钮**   | `Button`（primary / secondary / ghost / danger / link；sm / md / lg 以及 icon 尺寸）、`IconButton` |
| **输入**   | `TextField`、`SearchField`                                                                       |
| **开关**   | `Switch`、`Checkbox`（带 `"indeterminate"`）、`Radio` + `RadioGroup`、`Toggle`                     |
| **选择**   | `Select` + 7 个部件（一个 Radix listbox，外加一个与之同步的隐藏原生 `<select>`）                    |
| **滑块**   | `Slider`、`RangeSlider`                                                                          |
| **标签页** | `Tabs`、`TabsList`、`TabsTrigger`、`TabsContent`                                                  |
| **浮层**   | `Dialog`、`Drawer`、`BottomSheet`、`Tooltip`、`Popover`、`DropdownMenu`（+12 个部件）、`ContextMenu`（+12 个部件） |
| **布局**   | `ScrollArea`、`SplitPane`、`ResizablePanel`、`VirtualList`                                        |
| **反馈**   | `Progress`、`Skeleton`、`EmptyState`、`StatusIndicator`、`Toast` + `ToastProvider` / `useToast`    |
| **命令**   | `CommandPalette`（按设计不带全局 ⌘K 绑定 — 快捷键由应用自己决定）                                     |
| **Hooks**  | `useControllableState`、`useSyncedLayoutEffect`、`useTheme`                                       |

`Dialog`、`Drawer` 和 `BottomSheet` 是同一份实现、三种呈现。`DropdownMenu` 和 `ContextMenu`
共用同一套条目配方，区别只在于由什么把它们打开。

布局组件里的纯计算 — `buildLayout`、`anchorAt`、`splitFractionFromDrag` 以及七个虚拟化函数 —
**只从各自的模块导出**，绝不经过桶文件。它们不依赖 DOM 就能测，而一旦放进公开接口，就等于对它做出了承诺。

---

## 9. 新增一个 token

1. 在 `schema.ts` 的 `TOKENS` 里加上条目 — 值、`group`、`description`、`rationale`。
   理由不是装饰：它是下一个人在改动这个值之前会读到的东西。
2. 如果它是一个颜色或一个圆角，把它加进 `packages/ui/src/styles.css` 的
   `@theme reference inline`，这样它才会有对应的工具类。
3. 重新生成：`LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens`。
4. 如果它是 themed 的，`contrast.test.ts` 现在就会测量它。做好要挪动这个值的准备。
5. `pnpm styles:check` 现在会期待一个指向它的工具类。

`scripts/check-styles.mjs` 每次运行都会打印真实数字：它为每一个 `--color-*` 推出一个
`bg-`/`text-`/`border-` 工具类、为每一个 `--radius-*` 推出一个 `rounded-`，然后断言每一个都存在
**且指向它自己的 token**。它还会标出自引用、检查桥接的写法就是 `@theme reference inline`、
检查 `@import "tailwindcss"` 恰好只有一条，并从组件树深处取两个类名来探测，证明扫描确实递归下去了。

它会在一份探针文档上、用真正的 Tailwind 编译器编译真正的样式表，每个建了桥的 token 对应一个工具类，
编译过程发生在一个临时目录里。这层绕弯是有意为之：Tailwind v4 没有 `--content` 参数，一份扫描自己所在
目录的样式表会把注释和测试字面量里的类名也收进来，从而和一个永远不会失败的检查达成一致。

**测试读不到值的 token，就是测试绝不能悄悄跳过不测的 token。**

---

## 10. 验证

| 命令                | 它证明了什么                                                                |
| ------------------- | -------------------------------------------------------------------------- |
| `pnpm test`         | schema、生成出来的 CSS、主题运行时，以及每一个对比度比值。                     |
| `pnpm styles:check` | 桥接是真的：22 个 token 铺出 60 个工具类，由 Tailwind 编译。                   |
| `pnpm lint`         | `@luma/ui` 看不到媒体、播放器、平台，也看不到应用。                            |

`@luma/ui` 自己的测试就放在组件旁边，在 `ui` 这个 Vitest project 下四分之一秒跑完。Showcase
（`pnpm dev:showcase`）是用来检验**布局**类断言的地方 — 虚拟化、字幕叠层的容器查询尺寸、以及 token 是否
真的抵达了计算样式，这些都是 jsdom 回答不了的问题，`e2e/showcase.spec.ts` 则是在真实浏览器里对它们
做断言的地方。

