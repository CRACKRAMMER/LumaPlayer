> [English](PACKAGING.md) | 简体中文

# Luma — 打包

> 构建并交付这两个产物，以及一份关于“产出了什么、没产出什么”的如实交代。

---

## 1. 交付内容

| 产物               | 构建方式                                  | 输出                               | 状态                          |
| ------------------ | ----------------------------------------- | ---------------------------------- | ----------------------------- |
| **Web / PWA**      | `pnpm build:web`                          | `apps/web/dist`                    | ✅ 已构建并对外服务           |
| **组件工作台**     | `pnpm build:showcase`                     | `apps/showcase/dist`               | ✅ 已构建                     |
| **桌面端前端**     | `pnpm desktop:build`                      | `apps/desktop/dist`                | ✅ 已构建                     |
| **桌面端打包产物** | `pnpm --filter @luma/desktop tauri:build` | `src-tauri/target/release/bundle/` | ⚠️ **NOT VERIFIED**（未验证） |

工作台不是产品；它之所以被构建，只是因为 E2E 测试套件要把它跑起来。

---

## 2. Web 构建

```bash
pnpm build:web
# → apps/web/dist
```

一个静态目录。任何能提供文件服务的托管方都可以——没有服务端组件，没有 API，没有数据库，也没有任何需要配置的东西。`pnpm --filter @luma/web preview` 会在本地 4173 端口把它跑起来，E2E 测试套件就是这么做的。

**对托管方的要求：**

| 要求                                        | 原因                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 通过 **HTTPS**（或 localhost）提供服务      | File System Access API（`showDirectoryPicker`）要求安全上下文。少了它，媒体库就无法添加文件夹。 |
| 为 `.webmanifest` 返回正确的 `Content-Type` | 有些托管方会把它当作 `text/plain` 返回，浏览器会拒绝。                                          |
| 为不使用 `blob:` 的路径提供 `Range` 支持    | 只有在你自行托管媒体时才有意义，而 Luma 不托管媒体。                                            |

### 构建内容

- **PWA manifest**——`name "Luma"`、`display "standalone"`、`start_url "/"`、`scope "/"`、
  `orientation "any"`、`categories ["video","music","entertainment"]`，以及从设计令牌读出的颜色
  （`theme_color` 与 `background_color` 同为 `#09090b`）。
- **三个图标**——`/icon-192.png`（192，`any`）、`/icon-512.png`（512，`any`）和
  `/maskable-512.png`（512，**`maskable`**）。另有 `/apple-touch-icon.png`，由 HTML 引入。
  执行 `pnpm icons` 从 `src-tauri/icons/luma.svg` 生成 Web、Android 和桌面应用图标。
- **一段内联的预绘制主题脚本**，位于 `index.html`，它读取 `localStorage["luma.theme"]`，
  并在首次绘制之前写入 `data-theme`。
- **Sourcemap**（`sourcemap: true`），目标为 `es2022`。

### 不在构建中的内容

**没有 service worker。** 应用可以安装，但**不具备离线能力**。这是一条记录在案的已知限制，而不是疏忽：
`e2e/web-app.spec.ts` 断言注册的 service worker 数量为零，所以哪天有人加上一个，测试就会失败，
这份文档也会随之更新。

---

## 3. 桌面端构建

```bash
pnpm desktop:build                                       # 仅前端
pnpm --filter @luma/desktop tauri:build                  # 先前端，再打包
```

`tauri build` 自己就会执行 `beforeBuildCommand`，所以第二种形式就是完整流程。

### 配置

`src-tauri/tauri.conf.json`：

| 键                           | 值                                  |
| ---------------------------- | ----------------------------------- |
| `productName`                | `Luma`                              |
| `identifier`                 | `app.luma.desktop`                  |
| `frontendDist`               | `../apps/desktop/dist`              |
| `devUrl`                     | `http://localhost:5174`             |
| `beforeDevCommand`           | `pnpm --filter @luma/desktop dev`   |
| `beforeBuildCommand`         | `pnpm --filter @luma/desktop build` |
| `withGlobalTauri`            | `false`                             |
| `bundle.targets`             | `"all"`                             |
| `bundle.category`            | `Entertainment`                     |
| `macOS.minimumSystemVersion` | `10.15`                             |
| `windows.allowDowngrades`    | `false`                             |

窗口的 label 是 `main`，标题是 `Luma`，尺寸 1280×800，最小尺寸 960×600，可调整大小、居中，
并开启了 `dragDropEnabled: true`——正是它让 § 三十七 的拖放路径得以真正抵达应用。

端口 `5174` 在 `tauri.conf.json` 和 `apps/desktop/vite.config.ts` **两处**都写死了（并带
`strictPort: true`），`tests/architecture/tauri-config.test.ts` 断言二者一致。没有 `strictPort` 的话，
5174 被占用时 Vite 会改用下一个空闲端口，而 Tauri 会打开一个显示白页的窗口，与此同时前端在别处跑得好好的。

### capability 文件

`src-tauri/capabilities/default.json` 授予 `windows: ["main"]`，以及恰好两项权限：`core:default` 和
`core:window:allow-set-always-on-top`。

**Luma 自己的命令不需要任何 ACL 条目**，两个插件也都是从 Rust 侧而不是从 JavaScript 侧调用的——
所以它们的 JS API 在渲染进程里根本够不着。在窗口仍然能正常工作的前提下，权限面已经小到不能再小。

### CSP

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: luma:; media-src 'self' blob: data: luma:;
connect-src 'self' ipc: http://ipc.localhost luma: blob: data: https: http:;
font-src 'self' data:; worker-src 'self' blob:;
object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
```

`media-src` 里包含 `luma:`，因为应用正是用这个 scheme 提供自己的媒体——CSP 漏掉它，得到的会是一个
在开发环境中正常工作、到了发布构建里却只显示一块黑色矩形的播放器。
`tests/architecture/tauri-config.test.ts` 断言二者一致。

`object-src 'none'`、`base-uri 'self'`、`form-action 'none'` 和 `frame-ancestors 'none'` 之所以在那儿，
是因为 Luma 一个都不需要。

### 发布配置（profile）

```toml
[profile.release]
opt-level = 3
lto = true
codegen-units = 1
panic = "abort"
strip = true
```

`panic = "abort"` 正是每个命令都返回 `Result` 而不做栈展开的原因。另外还有
`crate-type = ["staticlib", "cdylib", "rlib"]` 和 `default-run = "luma-desktop"`。

`custom-protocol` feature 由 `tauri build` 启用，**绝不**由 `tauri dev` 启用——注释里写明了原因：
拿生产环境的协议处理器来做开发，正是把一个只在开发期出现的 bug 变成只在发布版出现的 bug 的途径。

### 打包产物目标

`"all"` 表示宿主平台支持的每一种格式：

| 平台    | 格式                        |
| ------- | --------------------------- |
| Linux   | `.deb`、`.rpm`、`.AppImage` |
| Windows | `.msi`、`.exe`（NSIS）      |
| macOS   | `.app`、`.dmg`              |

`linux.deb.depends` 是空的——**未验证**，因为还没有构建过任何 `.deb`。`webkit2gtk-4.1` 是真实的运行时
依赖；如果哪天在没有它的机器上产出打包产物，依赖列表就是第一件要检查的事。

---

## 4. 签名、公证与更新——**未实现**

> § 89 允许实现自动更新流程及其文档，并且**禁止伪造生产签名**。下面没有任何一项被实现，
> 也没有任何一项假装被实现。

在整个仓库里搜索 `sign`、`notariz`、`codesign`、`TAURI_SIGNING*`、`APPLE_*`、`GITHUB_TOKEN` 和
`createUpdaterArtifacts`，返回**空**。没有 `.github/` 目录，也没有任何形式的 CI 工作流。

| 事项                 | 状态                                                    |
| -------------------- | ------------------------------------------------------- |
| 代码签名（Windows）  | 未配置。`bundle.windows.certificateThumbprint` 不存在。 |
| 签名 / 公证（macOS） | 未配置。`signingIdentity` 和 `notarize` 不存在。        |
| Tauri 更新器插件     | 未安装。                                                |
| `bundle.publish`     | 不存在。                                                |
| 发布流水线           | 不存在。                                                |

### 一次真正的发布需要什么

把它记成一份计划，好让这项工作的轮廓看得见，也免得有人把它的缺席误当成疏忽。

1. **一份签名证书。** Windows 需要一张 EV 或 OV 代码签名证书；macOS 需要一个 Apple Developer ID，
   外加一张 Developer ID Application 证书。两者都要花钱买，都绑定到法律主体，也都不是构建脚本
   能凭空产出的。
2. **一把更新器签名密钥。** `tauri signer generate` 会生成一对密钥。公钥写进 `tauri.conf.json` 的
   `plugins.updater.pubkey`；私钥存进 CI 的密钥仓库，**绝不**进代码仓库。
3. **在打包产物上启用 `createUpdaterArtifacts: true`**，再加一个 `endpoints` 数组，指向更新 manifest
   托管在哪里。
4. **一条 CI 流水线**，以矩阵方式在三个平台上分别运行 `pnpm verify`、`cargo test --workspace` 和
   `tauri build`。
5. **一份面向更新器的隐私说明。** 一次更新检查就是一次网络请求，它等于告诉服务器某位用户正在运行哪个
   版本。§ 87 要求它必须是**由用户主动开启的**，§ 88 要求它不携带任何其它信息。更新器是唯一一个会给
   Luma 引入它目前并不发出的请求的功能，因此它必须被当作一个例外来设计，而不是被顺手塞进去。

在这五项全部存在之前，诚实的说法就是本节开头那一句：**没有任何签名构建，也没有更新器。**

---

## 5. 构建性能与打包体积

### Web 构建

生产构建就是一个不带任何特殊配置的普通 Vite 构建。它之所以快，是因为各个包直接以 TypeScript 源码形式
提供：没有任何逐包编译产物喂给它。

### 两种构建里的 chunk 警告

`pnpm build:web` 和 `pnpm desktop:build` 各自都会报告三个超过 Vite 500 kB 警告阈值的 chunk：

```
dist/assets/index-*.js          517.96 kB │ gzip: 161.41 kB
dist/assets/hls-*.js            575.74 kB │ gzip: 179.38 kB
dist/assets/dash.all.min-*.js   822.59 kB │ gzip: 238.57 kB
```

**这是预期之中的，也是刻意的。** `hls.js` 和 `dash.js` 是被注入到各自的引擎里，而不是由 `player-core`
import 进去的，并且应用是以**动态**方式引入它们的——所以各自成为独立的 chunk，只有当某个源确实需要时才
会被拉取。播放 MP4 的用户只会下载 161 kB 的 index chunk，两个库一个都不下载。

警告被留在原处，而不是被消音。调高 `chunkSizeWarningLimit` 只会把数字藏起来，而这个数字才是有用的那部分：
如果冒出了*第四个* chunk，或者其中一个涨了而其余几个没涨，那都是信息。

---

## 6. 验证一次构建

```bash
pnpm build          # packages、web、showcase
pnpm desktop:build  # 桌面端前端
cd src-tauri && cargo build --release
```

| 主张                  | 如何核对                                                                 |
| --------------------- | ------------------------------------------------------------------------ |
| Web 构建可用          | `pnpm test:e2e` 启动 `apps/web/dist` 并在 Chromium 中驱动它 —— 整套 17 项测试中有 4 项跑的是它。 |
| Showcase 构建可用     | 同一套测试在 4174 端口把它跑起来并驱动它。                               |
| 桌面端前端可用        | 它能构建；2 164 个模块，hls 和 dash 被拆进各自的 chunk。                 |
| Rust workspace 能编译 | `cargo build`——退出码 0。                                                |
| **打包产物可用**      | **NOT VERIFIED。** 尚未产出或运行过任何安装包。                          |

---

## 7. 平台打包状态（§ 81）

| 平台          | 状态                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Linux         | 前端和 Rust workspace 都能构建。**尚未产出任何打包产物。** `webkit2gtk-4.1` 已就位。                                          |
| Windows       | ⚠️ **NOT VERIFIED.** 没有机器。WebView2 的 URI 形态、`%ProgramFiles%` 下的 ffmpeg 搜索以及 Windows 路径规则全部未经实际运行。 |
| macOS         | ⚠️ **NOT VERIFIED.** 没有机器。WKWebView 的 URI 形态未经实际运行；`minimumSystemVersion` 已声明但未测试。                     |
| Android | [通用 APK 构建与发行签名](../releases/README.md)。                                                                       |

本文档里的任何内容都不应被读作“Luma 能在某个平台上安装”。它能构建。这就是本文的主张，也是唯一的主张。

