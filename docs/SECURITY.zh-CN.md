> [English](SECURITY.md) | 简体中文

# Luma — 安全

> 每一条边界、每一处上限，以及 —— 在 § 10 —— **没有**防御的部分。

---

## 1. 安全姿态

Luma 会打开并非由它创建的文件，以及并非由它编写的文档。朋友发来的 `.mkv`、字幕组做的 `.ass`、
从网站下载的 `.m3u`，默认都是敌意输入。

由此推出四条规则，下文的一切都是其中某一条的实例：

1. **渲染进程从不执行任何由它自己拼出的东西。** 没有 shell，没有 `exec`，也没有字符串插值
   拼成的命令行。参数由 Rust 侧具类型的字段构造。
2. **渲染进程从不持有本地路径。** 本地媒体通过自定义 scheme、以不透明 id 提供，所以请求里
   没有可供穿越的路径，URL 里也没有可供泄漏的路径。
3. **每一处受攻击者控制的输入都有上限，而上限是一个有名字、写明了理由的常量** —— 绝不是
   一个「看起来够大」的数字。
4. **把值写出来就是泄漏。** 一个把出错值带在身上的错误，会把本地路径带进调用方随后写下的
   任何日志。拒绝在设计上就不携带它。

**没有任何形式的遥测**，任何路径、文件名或元数据都不会离开本机。§ 八十七 Telemetry 只允许
遥测以 opt-in 的形式存在；当前一个都没实现，所以也没有东西可以 opt in。§ 八十八 隐私由规则 4
落实。

---

## 2. 桌面边界（§ 六十六 安全）

需求文档为桌面端列出了十二项关注点。下面逐项给出答案，答案所在的代码是
[`src-tauri/`](../src-tauri)。

### 2.1 任意命令执行 —— 不存在这样的 API

> *「所以这个 crate 里没有任何函数接受一段文本形式的命令。每个入口接收的都是字段具类型的
> 请求结构体，唯一会成为参数的东西是一个 `PathBuf`、一个整数，或者某个枚举的变体，而该变体
> 映射到一个字面量。」*
> — `crates/luma-media/src/argv.rs`

在 TypeScript 侧，`MediaToolsContract` 暴露的是 `probeEngine`、`available` 和 `versions()`。
它**没有**暴露 `run(command, args)`。各项操作都有名字 —— `start_remux`、`start_transcode`、
`generate_thumbnail`、`generate_waveform`、`cancel_job` —— 而它们的参数都是具类型的结构体。

要运行的程序是一个 `MediaTool` 枚举（`Ffprobe | Ffmpeg`）。**调用方无法指定程序。**

### 2.2 Shell 注入 —— 根本没有 shell

调用方使用 `std::process::Command`，它直接调用 `execve`。任何东西都不会交给 `sh -c`，所以 `;`、
`|`、`` ` ``、`$()` 和 `*` 都只是普通的文件名字符。这一点由一个测试固定：

```
a_shell_metacharacter_stays_inside_one_argument
  — "/media/; rm -rf ~ #.mkv" arrives as one verbatim argument
```

### 2.3 路径穿越

三种彼此独立的机制，没有一种依赖另外两种。

**不透明 id。** `luma://media/<id>` 不携带任何路径。`is_well_formed_id` 要求以 `m` 开头、后跟
ASCII 小写十六进制字符，长度 2–64 个字符。由测试固定的拒绝用例：`/../../etc/passwd`、
`%2e%2e%2f`、`/media/<id>/extra`。

**百分号编码永不解码。** 请求里只要出现 `%` 就被拒绝，而不是被规范化 —— 那是一个在试
`%2e%2e%2f`、指望处理器先解码再校验的人。不解码，是把这个问题消掉，而不是去回答它。

**已授权的根目录。** 只有当路径位于用户在原生对话框中选定的目录之内时，它才会被操作。
`pick_and_grant_folder` **在 Rust 里**运行选择器 —— 渲染进程无法指定根目录。该检查会做
规范化，所以一条指向目录树之外的符号链接同样不通过，而不只是 `..`。

```
a_path_outside_every_granted_root_is_refused
a_symlink_out_of_the_root_cannot_be_registered
a_relative_traversal_is_refused_without_revealing_whether_it_exists
opening_a_path_does_not_grant_the_rest_of_the_disk
```

最后一条才是有意思的：打开 `/home/ana/film.mkv` 授权的是 `/home/ana`，而不是整块磁盘。而
`a_file_beside_an_opened_one_is_readable` 是刻意放在天平另一头的测试 —— 与影片放在一起的字幕
要能解析出来，因为拒绝它只会是安全表演，还要搭上可用性代价。

**路径段形态。** 在 `@luma/platform` 的 `paths.ts` 里，一个路径段必须是单个路径分量，否则
被拒绝：不能为空、不能是 `.`、不能是 `..`、不含 `/` 或 `\`、不含 NUL，并且
`segment.trim() === segment` —— 因为 Windows 会剥掉尾部空格，`"a.mkv "` 指的是*另一个*文件。

TypeScript 守卫里刻意**没有符号链接解析，也没有 `realpath`**。规范化在 `library-core` 中是
词法层面的，而一个会解析链接的平台层，会产出一套与媒体库不一致的身份标识。真正的检查由
Rust 完成，因为 Rust 才是边界。

### 2.4 `file:` URL —— 没有这回事

`file:` **即使在桌面端**也被拒绝，无论是作为任何命令的输入，还是作为媒体 URL。渲染进程
永远拿不到它。

`protocol.rs` 的 content-type 表是**封闭的**。不在表里的一律是 `application/octet-stream`：
`.html`、`.svg`、`.xml`、`.js`、`.m3u8` 和 `.vtt` 都由测试固定为不可执行。每一个响应，
包括拒绝响应，都带 `X-Content-Type-Options: nosniff` 和 `Cache-Control: no-store`。

> `luma://` 是应用自身脚本所运行的那个源（origin），所以一个改名成 `.mkv` 的 `.html` 文件，
> 距离被执行只差一次内容嗅探的决定。

### 2.5 localhost 流媒体服务器 —— 并不存在

需求（§ 十四 转码服务器）允许在确实需要 fallback 时使用 localhost 媒体代理：随机端口、
仅限 localhost、随机 token、不开放局域网、防路径穿越、支持 Range、会话生命周期、可取消的
ffmpeg。**Luma 没有这样一个服务器**，也不需要，因为自定义 scheme 以更小的攻击面达成了同样
的目的：

| 要求                     | 缺席是如何满足的                                                          |
| ------------------------ | ------------------------------------------------------------------------- |
| 随机端口                 | 没有任何东西绑定端口。                                                    |
| 仅限 localhost，无局域网 | 不存在可以绑定到局域网地址的监听器。                                      |
| 随机 token               | id 是随机生成、以会话为范围的；`ids_differ_between_sessions` 固定了这一点。 |
| 路径穿越                 | 请求携带的是 id，不是路径。                                               |
| Range 支持               | `range.rs` 解析 `bytes=` 并给响应体设上限。                               |
| 会话生命周期             | 播放结束时 `MediaRegistry::clear`；启动时与退出时 `sweep()`。             |
| 可取消的 ffmpeg          | `cancel_job` → 一个 `watch` channel → `tokio::select!` → 先杀后等。       |

`proxiedNetwork` 能力在**两个**平台上都是 `false`，并附有一条注释：在加入代理的同一个提交
里，它必须变成 `true` —— 这样一来，如果真有那一天，SSRF 评审会在边界的正确一侧进行。

### 2.6 FFmpeg 参数构造

| 守卫                                      | 原因                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| 输入和输出必须是**绝对路径**              | ffmpeg 会把裸的位置参数当成输出，所以一个名叫 `-y` 的*相对*输出会被读成覆盖标志。要求绝对路径是把这一整类问题消掉，而不是去依赖某个选项解析器的行为。 |
| 前导 `-` 被拒绝                           | 同一类问题，针对一个合法地叫做 `--help` 的文件。                                           |
| 不允许 NUL 字节；`MAX_ARGUMENT_CHARS = 4096` |                                                                                         |
| 每次调用都带 `-nostdin`                   | 会读 stdin 的 ffmpeg 会把终端吃掉。                                                        |
| `-map` 的值是 `u32`                       | `-map 0:<n>` 除了流选择器之外表达不了任何东西。                                            |
| preset 是一个**枚举**                     | 调用方无法提供一个 `-preset` 字符串或质量数值。                                            |
| 缩略图宽度是有界整数                      | 一个宽度无法引入 filter 分隔符。                                                           |

### 2.7 由播放列表驱动的文件泄漏 —— 最锋利的一处

M3U 是受攻击者影响的文本，而**ffmpeg 会去解析它**。里面的一句 `concat:/etc/passwd`，就能把
一个缩略图任务变成一次文件泄漏。

```
-protocol_whitelist file,crypto                       (local input)
-protocol_whitelist file,http,https,tcp,tls,crypto    (a caller that declared network access)
```

`concat`、`subfile`、`data`、`pipe`、`udp`、`rtmp` 和 `rtsp` 都被排除。**`-safe 0` 从不传递。**
测试：

```
no_request_would_let_ffmpeg_read_a_concat_list
remote_access_widens_the_whitelist_without_adding_concat
a_thumbnail_width_cannot_introduce_a_filter_separator
```

第二条正是那种只检查了默认分支的实现会漏掉的那一条：为一个合法的远程流放宽白名单，绝不能
同时为 `concat` 放宽。

### 2.8 运行的是哪个二进制

`tool.rs` 在**一组固定的、由操作系统拥有的目录**中解析 ffmpeg 和 ffprobe ——
`[executable_dir, /usr/local/bin, /usr/bin, /bin]`，Windows 上是 `%ProgramFiles%\ffmpeg\bin`。
**从不查询 `PATH`**，因为 `PATH` 里的条目受攻击者影响。候选者必须是带可执行位的普通文件。

解析**只在启动时发生一次**，结果存在 `ToolPaths` 里，所以某个目录在会话中途变得可写，也改变
不了接下来运行的是什么。工具缺失时返回 `Unsupported`，而不是 `Tool` —— 功能被隐藏，而不是被
重试。

### 2.9 进程生命周期

`std::process::Child` 无法表达截止时间，所以 `tool_run.rs` 使用 `tokio::process::Command`，
配上 `kill_on_drop(true)`，以及一个覆盖四路的 `tokio::select!`：取消、截止时间、`next_line()`、
`child.wait()`。取消和超时都先杀后等。stderr 由一个独立任务读取，上限
`MAX_STDERR_BYTES = 64 KiB`，所以管道写满不会被误认成工具卡死。

job id 是来自 `AtomicU64` 的 `job-<n>`；`cancel_all` 在 `RunEvent::Exit` 上、在 `sweep()`
之前运行。

---

## 3. URL 播放（§ 六十七 URL 播放安全）

### 规则

`@luma/platform/src/security/url.ts` 里的 `assertExternalLink`，按顺序：

| # | 检查                                                       | 拒绝                                                                              |
| - | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1 | 去掉首尾空白后非空                                         | `malformed`                                                                       |
| 2 | 没有控制字符 —— 在**原始**字符串上检查，在解析之前         | `malformed` ——「解析之后，证据就没了」                                            |
| 3 | `new URL()` 不抛异常                                       | `relative` —— 相对链接一律拒绝，绝不尝试解析                                       |
| 4 | scheme 是 `http:` 或 `https:`                              | `scheme` ——「Luma 只打开 http 和 https 链接。」                                    |
| 5 | 不含内嵌凭据                                               | `credentials` ——「对操作系统、以及中间每一个代理都可见。」                         |

规则 2 是最微妙的一条。`\n` 是把第二行偷渡进日志、shell 参数或 HTTP 头的经典手法，而字符串
一旦经过 `new URL()` 解析，就再没有东西可供检出它了。

规则 3 之所以存在，是因为 `openExternal("index.html")` 会让应用**自己的**窗口发生导航。

规则 5 **拒绝，而不是剥除**。`https://user:pass@host/` 不会被悄悄变成 `https://host/`，而是被
拒绝，因为剥除掩盖了用户正打算把一份凭据发给那个 URL 所指向的主机这件事。
`a_refusal_does_not_echo_the_credential_half_of_the_url` 是对应的测试。

### 单说 `javascript:`

两个彼此独立的机制：

- `media-core` 里的 `urlSource()` 对任何不是 http/https 的 scheme 都**抛**
  `unsupportedFormatError`。不是「归类为未知」—— 而是抛异常，因为一个退化成「大概是个 URL」
  的分类器，正是 `javascript:` 掉进 `http` 桶里的原因。
- `isAllowedMediaUrl` 是纯谓词；`schemeOf` 放在 `media-core` 里，而不是在平台层重新实现一遍，
  因为它带着盘符规则 —— `C:\videos` 不是 `c:` scheme。**同一条规则有两种写法，正是一个
  `javascript:` 检查被绕过的原因。**

Rust 独立地拒绝同样的输入（`opening_refuses_everything_that_is_not_http_or_https`、
`the_fetch_rule_is_the_open_rule`），因为 TypeScript 的检查运行在它所保护的那段代码所在的
同一个上下文里。

### SSRF

桌面端不代理 fetch，所以不存在可供伪造的服务端请求。来自外部的 URL 只有一个入口，就是
`MediaSource::Remote`，它会经过 `luma_media::url::assert_fetchable_source` —— 代码里把它描述
为**「Luma 中唯一一处外部 URL 进入的地方。」** URL source 会被每一个接受路径的命令拒绝
（`a_url_source_is_refused_by_the_path_taking_commands`），因此两种输入不会被混为一谈。

fetch 超时由媒体工具层强制执行 —— 探测是 `PROBE_TIMEOUT_SECS = 30`，转码是
`CONVERSION_TIMEOUT_SECS = 7 200` —— 因此没有任何一次 ffmpeg 或 ffprobe 调用是不设上限的。

**重定向上限在 Rust 侧没有实现，代码里也是这么写的。** `assert_fetchable_source` 校验的是**字符串**，
它的文档注释写明：限制重定向和应用超时「是 fetch 的属性，不是字符串的属性，属于执行 fetch 的那一方」。
Luma 并不是那一方：桌面端不代理网络（`proxiedNetwork: false`），远程 URL 交给浏览器或媒体元素去取，
重定向策略也就沿用它所用的那个引擎。`UrlSource` 上带有一个可选的 `timeoutMs` 字段，留给将来的 fetch
执行方；今天没有任何代码读它。

---

## 4. 字幕（§ 六十八 字幕安全）

> *「字幕内容是不可信输入。它不能：把 ASS / VTT 中的任意 HTML 放进 `innerHTML`。它必须：
> 解析、净化、安全渲染。」*

`packages/subtitles/src/sanitize.ts` 里的净化器约 1 900 行，而它的全部职责，就是让被禁止的
事情变得不可能，而不是不太可能。

| 性质                             | 做法                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| **它从不产出标记**               | 它的输出是一棵具类型的树（`SubtitleSegment[]`）。这个包里没有任何 HTML 字符串，所以也不存在通向 `innerHTML` 的代码路径。 |
| **它从不重新解析已 token 化的文本** | 一个被解码的 `&lt;script&gt;` 会变成一个*文本*段。它此时已经被 token 化，所以它是数据，不是标签。这堵上了「先解码再重新解释」的漏洞，也正是朴素的净化器可被绕过的地方。 |
| **它失败即关闭**                 | 未知标签、未知属性、`javascript:` URL、事件处理器和白名单之外的颜色一律**丢弃**。无法识别的构造会被移除，绝不会以「渲染器大概能应付」为由放过去。 |
| **它是有上限的**                 | 见下表。                                                                                      |

| 上限                  | 值      | 超出时的效果                                            |
| --------------------- | ------- | ------------------------------------------------------- |
| `maxCueTextLength`    | 4 096   | 截断；告警 `"truncated-text"`。                          |
| `maxNestingDepth`     | 8       | 展平，**不是丢弃** —— 变成透明；告警 `"too-deep"`。      |
| `maxSegmentsPerCue`   | 256     | 该字幕条的其余部分被丢弃；告警 `"too-many-segments"`。    |
| `maxCues`             | 20 000  | 解析器停止读取；告警 `"truncated-cues"`。                |
| `maxWarnings`         | 64      | 其余告警汇总为一条 `"too-many-warnings"`。               |
| `MAX_TAG_LENGTH`      | 96      |                                                          |
| `MAX_OVERRIDE_LENGTH` | 512     |                                                          |

在深度上限处选择展平而不是丢弃，是一个两个方向都想过的刻意选择：敌意文件无法靠嵌套九层
来*藏*住文本，而一个只是多了一个野标签的无害文件，仍然能显示它的文字。

字节级上限不在这个包里：`MAX_SUBTITLE_BYTES = 16 MiB`，在 Rust 中强制执行，并在
`@luma/platform` 中镜像了一份；TypeScript 的那份提早拒绝，是为了让用户拿到一个好一点的
错误，而 Rust 的那份才是真正拦住的。

**字幕样式设置同样不可信。** 它们会落盘，并被之后的某个构建读回来，所以
`SUBTITLE_LAYER_LIMITS` 把 `fontSize` 限制在 `{1, 20}`、把 `verticalOffset` 限制在 `{0, 50}`、
把 `delayMs` 限制在 `±60 000` —— 因为一份设置数据绝不能产出铺满画面的 `font-size: 900cqh`，
也不能产出一个让字幕看起来像坏掉的、长达一小时的延迟。

---

## 5. 播放列表（§ 六十九 Playlist 安全）

一个 M3U 里可能包含 URL、本地路径和畸形内容。三条明确规则：**任何东西都不抛异常**、
**一切都有上限**、**URL 只做分类，不被信任**。

| 上限                   | 值                 |
| ---------------------- | ------------------ |
| `MAX_PLAYLIST_BYTES`   | 4 MiB              |
| `MAX_PLAYLIST_ENTRIES` | 10 000             |
| `MAX_LINE_LENGTH`      | 8 192              |
| `MAX_URI_LENGTH`       | 4 096              |
| `MAX_TITLE_LENGTH`     | 512                |
| `MAX_TAG_ATTRIBUTES`   | 64                 |
| `ALLOWED_URL_SCHEMES`  | `http:`, `https:`  |
| `BLOCKED_URL_SCHEMES`  | `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` |

超限输入是 `rejected: "too-large"` —— 与 `truncated: true` 不同，因为**被截断的播放列表是
另一个播放列表**。被封禁的 scheme 会被*记录并以告警形式丢弃*，而不是被悄悄丢给 fetch。

`allowLocalPaths` 默认为 `true`，在 Web 上被设为 `false`，因为在 Web 上路径根本打不开。Web 上
被拖入的 `.m3u` 会带着明确理由被拒绝，而不是变成一个每一项播到时都会失败的队列。

---

## 6. 畸形与敌意媒体

| 关注点                              | 防御                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| **谎报自身类型的文件**              | `classifyBytes` 读取前 2 KiB，以内容为准，而不是扩展名。                                  |
| **声称有上百万条流的容器**          | `probe.ts` 里的 `MAX_STREAMS = 256`；超出的部分作为告警上报，并给出数量。Rust 侧的 `MAX_PROBE_BYTES = 8 MiB` 是「一个失控上限，而不是一个目标」。 |
| **长度不受限的章节列表**            | `MAX_CHAPTERS = 10 000`。                                                                 |
| **读取过程中变大或变小的文件**      | 协议处理器在短读时返回 `500`，而不是返回一个 `Content-Range` 说谎的、被截断的 `206`。     |
| **解码会卡住的文件**                | `PROBE_TIMEOUT_SECS = 30`、`ARTEFACT_TIMEOUT_SECS = 60`、`CONVERSION_TIMEOUT_SECS = 7 200`，每一个都有写明的理由。 |
| **大于内存的文件**                  | 每个协议响应 `MAX_RESPONSE_BYTES = 8 MiB`；Tauri 的协议 API 必须把响应体整个放进内存，所以不设上限的 range 会把整个应用拖垮。 |
| **会卡住的媒体元素**                | `buffering` 状态，以及下文的重试策略。                                                    |

---

## 7. 重试策略（§ 五十四 Retry）

能否重试只是错误类型这一个属性，不是别的。调用方**无法**把一个永久性失败标成可重试 ——
`failTo` 通过 `isRetryable(error)` 推出这个属性。

可重试的只有 **`network`** 和 **`stream-server`**，没有别的。重试一个浏览器根本没有的
编解码器是做戏；重试一批解码失败的字节，只会得到同样的失败。

`isRetryable(error) = error.retryable && error.kind !== "aborted"`。第二个条件之所以存在，是
因为 `aborted` 是调用方最可能不小心设上的那一种类型，而**一个会自我重试的已取消加载，就是
一个多绕了几步的死循环**。

`PlayerViewport` 只在 `onRetry !== undefined && retryable` 时渲染重试按钮 —— 所以一个无法
播放的编解码器给出的是一段解释，而不是按钮，E2E 套件断言这个按钮不存在。

---

## 8. 隐私（§ 八十七 Telemetry、§ 八十八 隐私、§ 五十三 任务失败）

| 规则                                     | 做法                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| **没有遥测**                             | 一个都没实现。§ 八十七 Telemetry 只允许它作为 opt-in 存在，所以没有东西可以 opt in。      |
| **本地路径不离开设备**                   | `SecurityRefusal` 刻意**不携带出错的那个值**。一个携带 `{ value: "/home/ana/Private/holiday.mp4" }` 的错误，会把路径带进调用方随后写下的任何日志 —— 那时守卫本身就成了泄漏源。 |
| **诊断信息里没有路径**                   | 在 stderr 被返回、被记录或被展示之前，`redact.rs` 会把 Luma 传入的每一条路径替换成假名，所以一次任务失败可以放心粘贴进 bug 报告。 |
| **UI 里只有名字，没有路径**              | 拖放提示携带的是平台给出的显示名。没有任何地方读取或转发路径。                            |
| **渲染进程从不把路径发给 Rust**          | 它发的是不透明 id。                                                                      |

`SECURITY_REFUSAL_REASONS = ["scheme", "credentials", "traversal", "relative", "oversize",
"malformed"]` 描述的是**输入本身哪里不对**，而不是哪个守卫拒绝了它 —— 所以两个守卫拒绝同一个
`data:` URL 时，在调用方看来读到的是一样的东西。

---

## 9. 文件关联（§ 四十七 文件关联）

Luma 在安装时**不会**修改默认播放器。`tauri.conf.json` 里没有 `fileAssociations` 条目，也没有
任何碰文件类型注册的安装步骤。把 Luma 注册为处理程序，是用户在自己的操作系统里做出的决定，
而 § 四十七 要求的是用户的同意，不是用户的沉默。

---

## 10. **没有**防御的部分

记录在案，而不是留给人去揣测。这一节刻意写得足够长：该多长，就多长。

**TypeScript 侧的守卫不是边界。** `packages/platform/src/security/` 运行在它所保护的那段代码
所在的同一个 JavaScript 上下文里。任何能在这里执行的东西，都能把它们抹掉。它们存在的意义是
让用户早早拿到一个好错误；**Rust 会重新检查交给它的每一条路径**，因为被攻陷的 WebView 恰恰
是 TypeScript 守卫看不见的那种威胁。`limits.rs` 里有一个测试
（`caps_agree_with_the_typescript_declarations`）固定共用常量，好让两边无法漂移。

**拒绝的线上格式，是拿手写字面量来断言的。** `packages/platform/src/desktop/bridge.test.ts`
是把拒绝的形状与一个字面量比对，而不是与 Rust 的序列化器比对。假如 `error.rs` 里的
`MediaError::kind` 改了它的 rename 规则，那些测试依然会通过。`REFUSAL_KINDS` 是两边共同的
书写依据，而**真正能了结这件事的，是一个断言同样九个字符串的 Rust 测试** —— 这里只是把它
记下来，而不是粉饰过去。

**`assertRevealablePath` 守卫的是形态，不是来源。** 它分不出一个真实路径和一个只是长得像
路径的字符串，它自己也这么说。它是一条前置条件，不是一份证明；真正撑住的是已授权根目录的
检查。

**渲染进程被攻陷这一威胁，在设计上就不在范围内。** 设计假设 WebView 正是攻击者最终落脚
的地方，并把边界放在它之后。它不假设 WebView 可信。它同样不防御被攻陷的 **Rust** 进程 ——
到那一步，已经没有边界可守了。

**没有签名，没有公证，没有更新器。** § 八十九 自动更新 允许实现流程和文档，但禁止伪造
production signing。这些都不存在：没有 `bundle.macOS.signingIdentity`，没有 `notarize`，没有
updater 插件，没有 CI。发布方案写在[打包](PACKAGING.zh-CN.md)里，并且明确是一份计划，而不是
一条流水线。

**除作者以外，没有任何人做过安全审计。** 上文每一条论断，都由本仓库中的一个测试支撑。
没有一条有外部审计支撑。

**Windows、macOS 和 WebKit 都是 NOT VERIFIED（未验证），见 § 八十一 跨平台验证。** 上文所有
守卫都是在 Arch Linux x86_64 上跑过的。Windows 的路径处理 —— 盘符规则、`\\server\share`、
尾部空格剥除 —— 是为 Windows 写的，却从未在 Windows 上运行过。

---

## 11. 代码在哪里

| 关注点                  | 文件                                                       |
| ----------------------- | ---------------------------------------------------------- |
| 上限（TypeScript）      | `packages/platform/src/security/limits.ts`                 |
| 上限（Rust）            | `src-tauri/crates/luma-media/src/limits.rs`                |
| URL 与 scheme 守卫      | `packages/platform/src/security/url.ts`                    |
| 路径形态守卫            | `packages/platform/src/security/paths.ts`                  |
| 不携带出错值的拒绝      | `packages/platform/src/security/refusal.ts`                |
| 播放列表上限            | `packages/media-core/src/playlist.ts`                      |
| 字幕净化器              | `packages/subtitles/src/sanitize.ts`                       |
| 重试分类法              | `packages/media-core/src/errors.ts`                        |
| argv 构造               | `src-tauri/crates/luma-media/src/argv.rs`                  |
| 二进制解析              | `src-tauri/crates/luma-media/src/tool.rs`                  |
| 进程执行                | `src-tauri/src/tool_run.rs`                                |
| 脱敏                    | `src-tauri/crates/luma-media/src/redact.rs`                |
| 自定义 scheme           | `src-tauri/src/protocol.rs`                                |
| 命令边界                | `src-tauri/src/commands/`                                  |
| 路径脱敏（TS）          | `packages/shared/src/logger.ts`                            |

