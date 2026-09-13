> [English](PLATFORM.md) | 简体中文

# Luma —— 平台

> 浏览器能做什么、只有桌面端能做什么，以及为什么这种差异是平台本身的事实，而不是一个尚未编写的功能。

---

## 1. 一套接口，三种实现

```
                    ┌──────────────────────────────┐
                    │        PlatformAdapter       │
                    │  kind · capabilities         │
                    │  storage    dialogs          │
                    │  dragDrop   system           │
                    │  mediaTools scanning         │
                    │  diagnostics() dispose()     │
                    └──────────────────────────────┘
                          ▲            ▲            ▲
             createWebPlatform   createDesktop   createMemory
                Adapter()        PlatformAdapter  PlatformAdapter
                                  ()  (async)
```

`PlatformKind = "web" | "desktop" | "memory"`。一个应用只会组装其中之一并注入，组合根以下的任何代码都分辨不出用的是哪一种。

barrel 只导出**类型和纯守卫函数**，刻意不导出任何后端实现。一个为了某个类型才 import `@luma/platform` 的应用，不应该因此把浏览器的 IndexedDB 代码带进自己的 bundle。四个入口点是 `.`、`./web`、`./memory` 和 `./desktop`。

两个工厂函数有一处差异至关重要：Web 端是**同步**的，桌面端是**异步**的。原因在于桌面适配器有两个字段属于「这台机器的事实」，只有 Rust 才知道：ffprobe 有没有找到，以及这台机器是什么操作系统（`info`，它决定了 `~` 怎么展开、目录是否大小写不敏感）。

### 内存适配器

它不是 mock，也不是测试替身：这是一个真实、完整的适配器，只不过把存储放在内存里。`platform` 和 `integration` 两个测试项目跑的就是它；媒体库的行为之所以不需要浏览器就能测，也正是因为它。

---

## 2. 能力全景

`PlatformCapabilities` 是一张扁平的 `boolean` 记录表，其中的每个 `false` 都是有意为之。桌面端有三个字段取值为 `false`，而它们分别代表三件不同的事。

| 能力                  | Web                      | Desktop            | 原因                                                                                    |
| --------------------- | ------------------------ | ------------------ | --------------------------------------------------------------------------------------- |
| `directoryScanning`   | 有 `showDirectoryPicker` | **有**             | Web 端走 File System Access API；桌面端在 Rust 里遍历已授权的根目录。                     |
| `persistentStorage`   | 有 `indexedDB`           | **有**             | 两边用的都是 IndexedDB。见 § 4。                                                          |
| `nativeDialogs`       | 无                       | **有**             | Web 端只有 `<input type=file>` 和 `showOpenFilePicker`；桌面端用的是操作系统自己的对话框。 |
| `revealInFolder`      | **无**                   | **有**             | 浏览器标签页没有文件管理器。这不是「尚未实现」，而是另一个平台的能力。                     |
| `notifications`       | 有 `Notification`        | **无** ⚠️           | 属于「还没人写」，不是平台事实。见 § 5。                                                   |
| `mediaControls`       | 有 `navigator.mediaSession` | **无** ⚠️        | 还没人写。                                                                                |
| `alwaysOnTop`         | **无**                   | **有**             | 浏览器标签页无法把自己固定在其他窗口之上。                                                 |
| `launchArguments`     | **无**                   | **有**             | 浏览器标签页不是靠双击某个文件启动的。                                                     |
| `singleInstance`      | **无**                   | **无** ⚠️           | 值得实现，但目前没有实现。见 § 5。                                                         |
| `proxiedNetwork`      | **无**                   | **无**             | 两边都是，而且两边都正确。见 § 6。                                                         |
| `probeEngine`         | `"browser"`              | `"ffprobe"`        | 后果最重大的一处差异。见 § 3。                                                             |

带 ⚠️ 的三行值得与其余各行分开来看。`notifications` 和 `mediaControls` 在桌面端为 `false`，是因为**根本没人写它们**，代码里也是这么明说的。把它们写出来是要做的工作，做完之后能力标志就会翻转。与之相对，Web 端的 `revealInFolder: false`、`alwaysOnTop: false` 和 `launchArguments: false` **不是**待办事项——它们不是「还没做」，而是浏览器本来就不具备。前者是欠下的工作量，后者是平台给定的事实。

---

## 3. 探测：一个改变产品的差异

浏览器读不出媒体文件的编解码器、码率，也读不出内封字幕轨。**根本没有这样的 API。** `probeFromBrowser` 只返回时长与分辨率，并把结果标记为 `partial: true`。

正是这一点，让「详细分析」成为桌面端才有的能力，而不是一个按下去毫无反应的按钮；也让能力记录里出现了一个 `unknown` 等级，而不是干脆记成 `false`。Web 播放器在真正试过之前，确实不知道自己能不能播放某个文件——`supports(level)` 之所以被规定为「**unknown 就试一次**」，原因正在这里。试了失败，用户能读到一条错误；直接拒绝，界面上的控件看上去就是永久坏掉的。

桌面端通过 Rust 桥运行 ffprobe，拿到的是真实答案：编解码器、profile、码率、流语言、章节、内封字幕轨。

---

## 4. 存储

两个平台都报告 `kind: "indexeddb"`，也都使用 `IndexedDbLibraryRepository`。

`StorageContract` 允许 `"sqlite"` 作为一种 `StorageKind`——那描述的是一种把媒体库放在媒体旁边某个文件里的适配器形态。**它并不存在**，`packages/platform/src/desktop/` 里也明说了这一点：这里恰恰是应当如实汇报「实际有什么」、而不是「契约允许什么」的地方。

在桌面端，如果 `indexedDB` 不存在，适配器会回退到 `createMemoryPlatformAdapter()` 的存储，并报告 `persistentStorage: false`。媒体库在窗口关闭后消失是个糟糕的结局，但桌面端根本起不来更糟。

Web 适配器会为目录 handle 生成**伪路径**，前缀是 `WEB_ROOT_PREFIX = "/@luma-fsa"`。该前缀下的一个位置只表示「本次会话的注册表里有这么一个 handle」，**别无其他含义**——它从不会被交给操作系统，也活不过一次重新加载。handle 本身同样活不过重新加载，所以在 Web 端的正常流程里，重新授权一次文件夹是家常便饭，而不是一个 bug 报告。

---

## 5. 启动、单实例与「Open With」

### 桌面端

`lib.rs` 里的 `setup` 读取 `std::env::args_os()`，跳过第一项，保留其中确实是文件的那些，交给 `open_paths`——后者会把每个文件所在的父目录授权为根目录。渲染进程通过 `take_startup_media` 取走它们，而且只取一次（这是一次**拉取**，取走即清空）。

启动之后，文件通过 `luma://opened` 事件送达。`DesktopLaunch.subscribe` 就是 `LaunchContract` 的实现。**不支持 URL 参数——只支持路径。**

### 单实例：没有实现

两个平台都是 `singleInstance: false`。第二次启动会再开一个窗口，而不是把它的文件转交给正在运行的那个窗口。需求（§ 四十九）更希望是后一种行为，而适配器把这个缺口记录下来，而不是把它藏起来：**§ 四十八 的「Open With」不依赖它也能满足**，因为 `luma movie.mkv` 确实会打开并播放该文件。真正缺的是把第二次启动*路由*进已有窗口。

这是唯一会引入 `tauri-plugin-single-instance` 的地方，它被列在[已知限制](KNOWN_LIMITATIONS.zh-CN.md)中。

### Web 端

浏览器标签页不是靠双击文件启动的，也不存在可以被路由的第二个实例。这两项之所以是 `false`，是因为浏览器标签页本来就不做这些事。

---

## 6. `proxiedNetwork` 是 `false`，而这个取值是承重的

两个适配器都不代理请求。这个能力位之所以出现在契约上，理由只有一条，`desktop/capabilities.ts` 里写得很清楚：

> 哪天真的有了代理——比如为 WebView 解不了的编解码器（§ 十四）开一个 localhost 服务器——这一项必须在同一个 commit 里变成 `true`，否则 SSRF 评审就会做在边界的错误一侧。

**没有 localhost 流媒体服务器。**没有 HTTP server crate，没有端口，没有 token，也没有生命周期。本地媒体改为通过自定义的 `luma://` scheme 到达播放器，由进程内的一个注册表提供内容——也就是说，没有任何东西去绑定端口，`127.0.0.1` 上的恶意页面也就无从触及什么。

需求允许在需要回退方案时使用 localhost 代理。Luma 没有这样做，而那个「加代理时必须在同一个 commit 里一并改掉」的标志位，已经在那里等着了。

---

## 7. `luma://` scheme

```
luma://media/<id>          WebKitGTK, WKWebView
http://luma.localhost/media/<id>   WebView2
```

`localhost` 这个 host 段是被剥掉的，而不是必须带上的，因为三个 webview 对要不要发送它各执一词。注册用的是 `register_asynchronous_uri_scheme_protocol`，发生在 app 构建**之前**。

`media_id_from_uri` 只接受 `["media", id]` 这一种分段，别的一概不认。`is_well_formed_id` 的要求是：以 `m` 开头，之后全是 ASCII 小写十六进制字符，长度 2–64（`MAX_ID_CHARS`）。**百分号编码从不被解码**——一个含有 `%` 的请求不是什么「带编码的 id」，而是有人正在试 `%2e%2e%2f`，赌处理器先解码后校验。不解码，这个问题就不存在了。

id 通过 `AppState::resolve_media` 解析，而注册表是唯一能把 id 变回路径的东西。渲染进程手里从来不会持有路径。

| 响应  | 出现时机                                                                    |
| ----- | --------------------------------------------------------------------------- |
| `200` | 整个文件。                                                                   |
| `206` | 一次 range 请求，带 `Content-Range`。                                        |
| `416` | range 超出文件末尾，带 `Content-Range: bytes */<total>`。                     |
| `404` | 未知 id，或者一个读不出来的文件。                                             |
| `500` | 一次短读——文件在响应过程中变小了——而不是一个被截断的 `206`。                  |

只解析 `bytes=` 形式的 range；多段 range 请求会被刻意当作 `Whole` 处理。`MAX_RESPONSE_BYTES = 8 MiB` 限制了单次响应的上限，因为 Tauri 的 protocol API 接收的是已经实体化的 body——拿它去应答一个 40 GB 的文件，就等于要分配 40 GB。

每个响应都带 `X-Content-Type-Options: nosniff` 和 `Cache-Control: no-store`。内容类型来自一张**封闭的表**，表里没有的一律是 `application/octet-stream`。这件事比看上去更重要：`luma://` 是一个应用自身脚本所运行的 origin，所以一个改名成 `.mkv` 的 `.html` 文件，距离被执行只差一次内容嗅探的决定。

---

## 8. 拖放

`DragDropContract` 只有一个方法 `subscribe(handler)`，两个适配器都实现了它。

**Web 端。**`WebDragDropAdapter` 挂载 DOM 监听器。`dragover` 会调用 `preventDefault()`，而这次调用是承重的：少了它，浏览器会直接导航到被投放的文件。适配器读取字节、限制它们的大小，并对每个对象分类。

**桌面端。**`DesktopDragDropAdapter`——Tauri 会拦截操作系统的拖放，所以 `target` 永远是 `"window"`，不存在需要处理的 `"player"` 情形。一次读取有 30 秒上限（`READ_TIMEOUT_MS`），因为一个永远不 settle 的投放 promise 会让 `DataTransfer` 一直活着。

两者产生同样的 `DropPayload`：

```ts
{ target, media: PickedFile[], subtitles: PickedSubtitle[],
  playlists: PickedPlaylist[], rejected: RejectedDrop[], text?: string }
```

`DROP_REJECTION_REASONS = ["unsupported-type", "oversize", "blocked-scheme", "unreadable"]`。

**平台负责分类，应用负责决定。**平台读取字节，报告每个对象*是*什么。接下来该做什么，取决于一些平台不该持有的状态——当前有没有东西在播放、队列是否存在、第二个字幕槽位是不是空着——所以那个决定落在应用里（`apps/web/src/lib/use-drops.ts`，一个对 payload 求值的纯函数）。需求里自带的那个例子就是这条规则：把一个 `.srt` 投放到正在播放的视频上，它会被添加为字幕，而不是替换掉视频。

---

## 9. 桌面端应用

桌面端一共两个源文件，`apps/desktop/src/main.tsx` 就是它的全部：

```ts
const platform = await createDesktopPlatformAdapter();
mount(createSession({ platform, resolveLocalSource: createLocalSourceResolver() }));
```

没有 `try`/`catch`——如果 shell 起不来，那就没有应用可谈。

`createLocalSourceResolver()` 是唯一一条不在 `PlatformAdapter` 上的接缝，因为它属于 `player-core`：引擎会问「这个本地文件我该加载哪个 URL？」，桌面端给出的答案是 `luma://media/<id>`。它只处理 `kind === "file"`。`FileHandleSource` 会被**拒绝**——返回 `undefined`——而绝不会被转换，因为它没有任何路径可以注册；而在 `LocalSourceResolver` 契约里，拒绝是一种被支持的答案，不是一次失败。

媒体 URL 是**刻意不做缓存**的。播放结束时 `MediaRegistry::clear` 会执行，所以一个被记下来的 `luma://media/<id>` 在队列的下一条上会解析不出任何东西。重新问一次会重新注册，并返回同一个 id。

---

## 10. Web 应用

- **Manifest。**`name "Luma"`、`display "standalone"`，`theme_color` 和 `background_color` 读自设计 token；三个图标之中有一个是 `maskable`。
  [`tests/architecture/web-manifest.test.ts`](../tests/architecture/web-manifest.test.ts) 会拿颜色与 `@luma/tokens` 逐一对齐校验，检查每个具名图标在它声明的像素尺寸上确实存在，并且在 `public/` 下有 PNG 没被引用时报错。
- **首屏绘制前的主题。**一段内联脚本读取 `localStorage["luma.theme"]`，在首次绘制之前写入 `data-theme`。`tests/architecture/theme-boot.test.ts` 断言这段脚本在每个入口点里都是*同一段*脚本，因此只改了一处而漏掉另一处的修复会让构建失败。
- **没有 service worker。**这个 PWA 可以安装，但**不**具备离线能力。这一点是被如实记录的，而不是用近似说法糊过去；`e2e/web-app.spec.ts` 会断言它确实不存在，这样文档和构建产物就无法彼此漂移。

---

## 11. 平台验证状态

| 平台                    | 状态                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| Linux x86_64 (Arch)     | ✅ 已验证——完整测试套件、Chromium 中的 Web 构建，以及 `cargo build` / `cargo test`             |
| Windows                 | ⚠️ **NOT VERIFIED**（未验证）——没有可用的机器。`cfg` 门控的代码路径和 WebView2 的 URI 形态都没有被实际跑过。 |
| macOS                   | ⚠️ **NOT VERIFIED**——没有可用的机器。WKWebView 的 URI 形态和 `minimumSystemVersion 10.15` 都没有被实际跑过。 |
| Firefox                 | ⚠️ **NOT VERIFIED**——没有安装。                                                                |
| WebKit / Safari         | ⚠️ **NOT VERIFIED**——没有安装。                                                                |
| Tauri **bundle**        | ⚠️ **NOT VERIFIED**——前端能构建、Rust workspace 能编译，但没有产出过、也没有运行过任何安装包。   |

§ 81 要求：开发机测不了的平台，必须记录为 **NOT VERIFIED**，而不能用近似说法代替。这张表就是那份记录，同样的内容也重复出现在[已知限制](KNOWN_LIMITATIONS.zh-CN.md)和 `PROJECT_STATUS.md` 里。
