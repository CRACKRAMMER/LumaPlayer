> [English](MEDIA_PIPELINE.md) | 简体中文

# Luma —— 媒体管线

> 从用户选中的一个文件，到屏幕上的一帧画面；从磁盘上的一个 `.srt`，到两层样式各自独立的字幕。
> `@luma/media-core`、`@luma/player-core`、`@luma/subtitles`，以及 Rust 侧的 media-tool 边界。

---

## 0. 整体形状

```
    a file / a URL / a drop
              │
              ▼
      ┌───────────────┐
      │ media-core    │  What is this?     source · container · codecs · metadata · capabilities
      └───────────────┘
              │
              ▼
      ┌───────────────┐
      │ player-core   │  What should play it, and what state is it in?
      └───────────────┘  state machine · engine · controller · queue · history · resume · A-B
              │
              ▼
      ┌───────────────┐
      │ media-ui      │  What does it look like?   (a separate document, and a separate package)
      └───────────────┘

      subtitles ──────▶  decode · detect · parse · sanitise · timeline ──────▶ media-ui
      (standalone; it does not know a player exists)
```

本文要守住三个论断：

- **`player-core` 里没有 React、没有 DOM UI，也没有平台 SDK。** lint 会直接拒绝这类 import。
- **`subtitles` 是一个独立引擎。** 它解析文本，不知道视频是什么。
- **凡属媒体元素自己掌管的东西，以引擎的上报为准。** controller 的状态，只在元素管不了的地方才算权威 —— 见 § 4。

---

## 1. 媒体来源 —— 用户实际交到我们手里的东西

六个变体，全部位于 `packages/media-core/src/source.ts`：

| 变体                  | `kind`             | Scheme      | 含义                                                                 |
| --------------------- | ------------------ | ----------- | -------------------------------------------------------------------- |
| `FilePathSource`       | `file`             | `file`      | 运行时直接读取的路径。**仅桌面端可用。**                              |
| `UrlSource`            | `url`              | `http(s)`   | 渐进式下载或清单（manifest）。携带 `stream?`、`headers?`、`timeoutMs?`。 |
| `BlobSource`           | `blob`             | `blob`      | 内存中的 `File`/`Blob` —— `<input type=file>` 以及所有的 Web 拖放。   |
| `FileHandleSource`     | `handle`           | `handle`    | File System Access API 的 handle。之所以和路径分开，是因为它会**失效（stale）**。 |
| `MemorySource`         | `memory`           | `memory`    | 运行时合成出来的字节：生成的一段测试音、解码后的缓冲区、一份夹具（fixture）。 |
| `PlaylistEntrySource`  | `playlist-entry`   | —           | 对 `target: MediaSource` 的包装，另带 `index` 和 `title`。           |

`ResolvedSource = Exclude<MediaSource, PlaylistEntrySource>` —— 条目在被解析之前不可播放。

### 两个值得留意的细节

**媒体来源的 id 有意不只用它的位置来表示。** `BlobSource` 的 id 把 `name:size:lastModified` 一并折了进去，于是用另一个同名文件替换掉原文件时，续播点会失效，而不是悄无声息地续播到另一部片子里去。`PlaylistEntrySource` 保留自己的 id（`entry:` 前缀加上目标自身 id 与下标的哈希），因此同一个文件出现在播放列表的两个位置上，会得到**两条队列记录、一条历史记录** —— 这两句话说的正是用户的本意。

**`urlSource()` 对任何带 scheme、但不是 `http:` 或 `https:` 的输入都直接抛错。** 不是「归类为未知」 —— 是抛错。理由很具体：一个退化到「大概是个 URL」的分类器，会让 `javascript:` 被某个忘了检查的调用方归进 `http` 那一类；§ 67 之所以存在，正是因为这种错误确实有人会犯。

对 `file` 和 `handle` 两种来源，`isLoadableInBrowser(source)` 返回 `false`。Web 构建与桌面构建行为不同，根源就是这一个谓词；它被有意放在 `media-core` 而不是某个 app 里：这是关于*来源*的事实，不是关于平台适配器的事实。

---

## 2. 分类 —— 这个文件究竟是什么

`container.ts` 里的 `classifyBytes(prefix, extension)`。它**最多只读前 2 KiB**；如果拿到的字节不足 12 个，就完全退回到扩展名给出的答案 —— 一个短到装不下签名的文件，本身不构成任何证据。

判定顺序，内容优先：

| # | 签名                          | 结果                                                    |
| - | ----------------------------- | ------------------------------------------------------- |
| 1 | `#EXTM3U` + `#EXT-X-`         | `playlist` / `hls`，`isHlsManifest: true`                |
| 2 | `<MPD`                        | `playlist` / `dash`                                      |
| 3 | 有 `#EXTM3U` 但没有 `#EXT-X-` | `playlist`，容器取自扩展名（`.m3u8` 撞名的问题）          |
| 4 | `WEBVTT`                      | `subtitle`                                               |
| 5 | ISO-BMFF brand                | brand 为 `"qt  "` 时是 `mov`，否则是 `mp4`                |
| 6 | `1A 45 DF A3`                 | DocType 表明是 WebM 则为 `webm`，否则为 `matroska`        |
| 7 | `OggS`                        | 容器为 `ogg`，**kind 取自扩展名**                        |
| 8 | `RIFF` + `WAVE` / `AVI `      | `wav` / `avi`                                            |
| 9 | `fLaC` / `ID3`                | `flac` / `mp3`                                           |
| 10| MPEG-TS 同步字节模式          | `mpeg-ts`                                                |
| 11| 一条都没匹配上                | 扩展名给出的答案，`sniffed: false`                       |

第 7 行值得多读一遍。Ogg 里既装 Theora，也装 Opus 和 FLAC，所以一个认定「Ogg 就是音频」的嗅探器，会把 Theora 视频送进音乐模式。它只报告自己确实知道的容器，拒绝去猜 kind。

第 11 行解释了结果里为什么有 `sniffed`：想知道眼前是证据还是文件名，调用方去问这个字段。

### 容器与编码的词汇表

- `isBrowserFriendlyContainer` —— `mp4`、`webm`、`mov`、`hls`、`dash`、`mp3`、`flac`、`wav`、`aac`、
  `ogg-audio`。**`ogg` 被有意排除在外** —— 它可 Remux，但不可直接播放，这两个集合回答的是不同的问题。
- `isRemuxableContainer` —— `matroska`、`mpeg-ts`、`mpeg-ps`、`avi`、`flv`、`ogg`。
- `isAudioOnlyContainer` —— `mp3`、`flac`、`wav`、`aac`、`ogg-audio`。
- `remuxTarget(container, videoCodec, audioCodec)` → `"mp4" | "webm" | undefined`。VP8/VP9/AV1 走
  WebM（并且只在音频为空、Opus 或 Vorbis 时才成立）；H.264/HEVC 走 MP4；其余一律 `undefined`，
  意思是「换容器也救不了」。

---

## 3. 播放计划 —— 已实现、已测试、**尚未接线**

> ⚠️ **在看本节其余内容之前，请先读这一段。** `planPlayback` 已经完成，也有测试覆盖，但**应用里没有任何地方调用它**。真正决定用哪个引擎播放某个来源的，是 `apps/web/src/lib/playback-engine.ts` 里的 `engineKindFor(source)`，它读取的是 `resolveTarget(source).stream ?? "progressive"`。于是一个 Matroska 文件，本该被 planner 正确地判给桌面端 Remux，却落到了浏览器引擎上，并在那里失败。
>
> 这一点被如实记录，而不是被含糊带过：它写在 [已知限制](KNOWN_LIMITATIONS.zh-CN.md) 里，也是「已建成的部分」与「已接通的部分」之间最大的那一处缺口。

`packages/media-core/src/playback-plan.ts`：

```ts
export type PlaybackStrategy = "direct" | "remux" | "transcode" | "unsupported";

export interface PlaybackPlan {
  readonly strategy: PlaybackStrategy;
  readonly targetContainer?: "mp4" | "webm";
  readonly requiresDesktop: boolean;
  readonly reason: PlanReason;
  readonly blocker?: PlanBlocker;
  readonly alternatives: readonly PlaybackStrategy[];
}
```

输入（`PlanInput`）：容器、轨道、`CapabilityRecord`、`hasDesktopFallback`、`isStream`，以及可选的 `forcedStrategy`。

求值顺序：

1. **`forcedStrategy`** —— 用户点名要某种策略。它优先。
2. **`isStream`** → `direct`，reason 为 `"streaming-manifest"`。清单本身已经是自适应路径，没有什么可 Remux 的。
3. **视频编码和音频编码都不知道** → `direct`，reason 为 `"unprobed-assume-playable"`。未知不等于不可播放，需求里写得很明确：绝不能把它压成 `false`。
4. 分别算出容器、视频编码、音频编码的支持等级。**`"unknown"` 从不排除直接播放。** 一个容器被判为不可播放，要么因为它是 `unsupported`，*要么*因为它只是「未确认支持」**且**不在浏览器友好列表里。
5. 没有任何一项不可播放 → `direct`。
6. 否则，以 `canFallBack = hasDesktopFallback` 为前提：
   - 问题出在容器，容器可 Remux，并且存在目标容器 → **`remux`**，reason 为
     `"container-not-supported-remuxable"`。这就是最常见的 `.mkv` 情形。
   - 某个编码被确切判定为不支持，并且存在目标容器 → **`transcode`**，reason 为
     `"codec-supported-after-remux"`，`alternatives: ["remux", "transcode"]` —— 把 remux 排在前面，是因为它便宜得多，而且能力记录本来就可能是错的。
   - 其余情况 → **`transcode`**，reason 为 `"no-direct-path"`。
7. 没有可用的回退 → **`unsupported`**，Web 端 reason 为 `"fallback-unavailable-on-web"`，桌面端为 `"no-direct-path"`。

`fallbackPlan()` 是 `requiresDesktop: true` 的唯一产出者，每一条 remux 和 transcode 分支都要经过它 —— 于是「这需要桌面构建」成了播放计划自身的一个属性，而不是哪个 app 自己说了算的事情。

`explainUnsupported(plan, engineName)` 把播放计划变成给用户看的文案。`PlanBlocker` 带着编码和容器，所以提示语能说出「HEVC」而不是「视频轨道」；这些名字由 `CODEC_LABELS` 提供。

---

## 4. 状态机

`packages/player-core/src/state/index.ts`。9 个状态，没有一个散落的布尔量：

```
idle ──load──▶ loading ──loaded──▶ ready ⇄ playing ⇄ paused
                  │                  │        │
                  │                  │        ├──buffering──▶ buffering
                  │                  │        └──seek──▶ seeking
                  └──load-failed──▶ error    ended ◀──ended── playing
```

`PlaybackState` **只携带各状态自己的载荷**。`loading` 有一个 source、位置为 `0`，并且**没有 duration**；`buffering` 和 `seeking` 携带 `resumeTo: "playing" | "paused"`；`seeking` 另外带上它的目标位置；`error` 携带错误本身、它是否可重试以及 source。不存在某个字段会因为所处状态不同而含义不同的情况。

`reducePlayback(state, event)` 返回 `{ state, outcome, reason }`，其中 `outcome` 取 `"applied" | "ignored" | "rejected"`。**`rejected` 从不抛异常** —— 一次被拒绝的转换，只是一条带 reason slug 的记录，正因如此，这个状态机才能当作一张表来测试。

被拒绝的那些才是重点：

| 尝试                                        | outcome    | reason                        |
| ------------------------------------------- | ---------- | ----------------------------- |
| 在 `loading` 之外收到 `loaded`              | rejected   | `loaded-without-load`         |
| `idle` 状态下收到 `error`                   | rejected   | `error-while-idle`            |
| 没有加载任何来源时的任何播放事件            | rejected   | `*-without-source`            |
| 在无限时长上 `seek`                         | rejected   | `seek-on-live`                |
| 从 playing/paused 之外的任何状态来 `buffering` | rejected | `buffering-not-playing`      |
| `loading` 期间 `play`                       | rejected   | `play-while-loading`          |
| `error` 之后 `play`                         | rejected   | `play-after-error`            |

还有那些有意不拒绝的转换，它们同样承重：

- **`load` 从任何状态都合法，包括 `error`**（`"source-loading"`）。从失败中走出来，靠的永远是重新加载；把它变成有条件的，就是一个播放器卡死的成因。
- **未经请求的 `seeked` 也算 `applied`。** 元素才是事实。它说它跳转了，那就是跳转了；该被指出错误的是那个有异议的状态机，而不是它。
- **`seek` 过程中的 `buffering` 是 `ignored`**（`"buffering-during-seek"`），不是 rejected。跳转途中卡住，仍然保持 `seeking` —— 用户要的就是跳转，而此刻发生的正是跳转。
- **从 `ended` 收到 `play` 会从零重播**（`"replay-from-end"`）；从 `ended` 收到 `seek` 会恢复为播放（`"seek-from-end"`）。
- **第二次 `seek` 会改写目标**（`"seek-retargeted"`）。后一个目标胜出；前一个不算错误。

`failTo` 通过 `isRetryable(error)` 推导出 `retryable`，所以**调用方无法把一个永久性失败标记成可重试**。重试策略只是错误 kind 的属性，与其它任何东西无关：

| Kind                 | 可重试    | 原因                                             |
| -------------------- | --------- | ------------------------------------------------ |
| `network`            | **是**    | 网络是允许恢复的。                               |
| `stream-server`      | **是**    | 本地服务器的临时故障。                           |
| `unsupported-format` | 否        | 重试一个浏览器根本没有的编码，纯属演戏。         |
| `decode`             | 否        | 字节是错的；再试一次还是错的。                   |
| `file-not-found`     | 否        |                                                  |
| `permission`         | 否        |                                                  |
| `transcode`          | 否        |                                                  |
| `metadata`           | 否        |                                                  |
| `subtitle-parse`     | 否        |                                                  |
| `aborted`            | 否        | 取消永不重试，**即便调用方设了 `retryable: true`**。 |
| `unknown`            | 否        | 重试无法解释的东西，是死循环的开始。             |

`isRetryable(error) = error.retryable && error.kind !== "aborted"`。后半个条件之所以在，是因为 `aborted` 恰好是调用方最可能不小心设上的那一种 kind，而一个被取消的加载如果自己重试起来，就是一个多绕了几步的死循环（§ 54）。

---

## 5. 引擎

`PlaybackEngine` 是一个接口，不是基类。它覆盖传输控制、轨道、画质、逐帧、截图、全屏和画中画，任何失败都以 `MediaError` 拒绝（reject）。

**`EngineCapabilities` 用的是 `SupportLevel`，不是 `boolean`** —— `frameStep`、`screenshot`、`pictureInPicture`、`fullscreen`、`audioTrackSelection`、`subtitleTrackSelection`、`qualitySelection` 和 `localFileAccess`，每一项都取 `supported` / `unsupported` / `unknown`。

| 引擎          | 构建函数            | 包装的东西                               | 说明                                                         |
| ------------- | ------------------- | ---------------------------------------- | ------------------------------------------------------------ |
| **Progressive**| `createWebEngine`  | 一个 `HTMLMediaElementLike`              | 基础引擎。`engineId = "web"`。挂载 16 个元素监听器，并自己驱动 `reducePlayback`。 |
| **HLS**       | `createHlsEngine`   | 一个**注入的** `hls.js`                  | 只把库用在两件事上：那些永远到不了元素身上的错误，以及清单结构。当 hls.js 跑不起来、而元素本身能播 HLS 时（iOS Safari，无 MSE），回退到元素原生播放。 |
| **DASH**      | `createDashEngine`  | 一个**注入的** dash.js `MediaPlayer`     | 有意不做原生回退 —— 没有任何浏览器能自己播 MPD。没有 MSE 的运行时表现为 dash.js 的 `error: "capability"` → `unsupported-format`，永不重试。 |

**流媒体库一律注入，从不 import。** `createHlsEngine({ hls: Hls })`。一个 headless 包如果 import 了 `hls.js`，就会把一个打包器看得见的依赖拖给每一个使用方；根目录的 ESLint 配置直接封掉了这个 import，好让注入不会悄无声息地变回 import。

`WebPlaybackEngine` 接收一个注入的 `LocalSourceResolver`，用来处理 `file` 和 `handle` 来源 —— 返回 `undefined` 是一个**受支持的答案**，不是失败，因为「我选择不解析这个」和「我没法解析这个」是两回事，而桌面端和 Web 端的适配器给出的正是不同的那一个。

这些实例只在一个地方创建：`apps/web/src/lib/playback-engine.ts`。唯一那个 `<video>` 由 `apps/web/src/lib/player-frame.ts` 持有，当需要的引擎种类发生变化时，它会调用 `controller.replaceEngine(...)`。

---

## 6. Controller

`PlayerController` 是 app 唯一打交道的东西。按关注点分，它的接口面是：

| 关注点        | 方法                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------- |
| **读取**      | `getState`、`getQueue`、`getTracks`、`getBuffered`、`getCapabilities`、`getQualities`、`getHistory`、`getAbRepeat`、`getSnapshot`、`canGoBack`、`canGoForward`、`canStepFrames`、`frameStepAccuracy` |
| **订阅**      | `subscribe(listener)` → 一个**幂等的** `Unsubscribe`                                        |
| **队列**      | `loadQueue(entries, {startAtId})`、`enqueue`、`enqueueNext`、`removeFromQueue`、`clearQueue`、`moveInQueue`、`jumpTo`、`setUpcoming`、`setRepeat`、`setShuffle` |
| **传输控制**  | `play`、`pause`、`togglePlay`、`stop`、`seek`、`seekBy`、`next`、`previous`、`setVolume`、`setMuted`、`toggleMute`、`setRate` |
| **历史**      | `goBack()`、`goForward()` —— 到了两端都返回 `false`，而不是抛异常                            |
| **A-B 循环**  | `markAbStart()`、`markAbEnd()`、`clearAbRepeat()`                                            |
| **轨道**      | `selectQuality`、`selectAudioTrack`、`selectSubtitleTrack(id, slot)`                        |
| **逐帧**      | `stepFrames(count)`                                                                         |
| **显示**      | `enterFullscreen`、`exitFullscreen`、`toggleFullscreen`、`enterPictureInPicture`、`exitPictureInPicture`、`captureFrame` |
| **生命周期**  | `replaceEngine(build)`、`openSource(source, {autoplay})`、`destroy()`                        |

`getSnapshot()` 存在的意义，是让 UI 一次调用就读到它需要的全部内容，而不是订阅八个值、再渲染八次。

### 权威的划分

> **凡属媒体元素自己掌管的东西，以引擎的上报为准。controller 的状态，只在它管不了的地方才算权威。**

元素掌管音量、静音、速率和**主**字幕槽位 —— 它自带 `textTracks`，跟它对着干，只会做出一个和画面对不上的 UI。controller 掌管队列、历史、A-B 循环和**副**字幕槽位，因为这些东西元素一个概念都没有。

### `replaceEngine`

```ts
await controller.replaceEngine(() => buildEngine(kind, options));
```

三个有意为之的性质：`build` 是一个**工厂**，于是引擎的生命周期只留在一个地方；旧引擎在新引擎构建**之前**就被销毁，所以永远不会有两个引擎同时对着一个元素；整个替换过程中不会重新加载任何东西 —— 队列、历史、续播、音量、速率和 A-B 全都活着，因为它们本来就属于 controller。它会发出 `state-changed`，`reason: "engine-replaced"`，这明确*不是*一个 `reducePlayback` 的 slug —— 这不是媒体身上发生的事，是播放器身上发生的事。

### 续播、历史与 A-B

三个小而纯粹的模块负责它们。它们的常量，全部具名：

| 模块       | 常量                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------- |
| `resume`   | `MIN_RESUME_SECONDS = 10`、`COMPLETION_TAIL_SECONDS = 30`、`PROGRESS_WRITE_INTERVAL_SECONDS = 5` |
| `history`  | `DEFAULT_HISTORY_CAPACITY = 50`                                                                |
| `abRepeat` | `MIN_AB_GAP_SECONDS = 0.25`                                                                    |
| time       | `COMPLETION_THRESHOLD = 0.95`、`RESUME_MIN_PROGRESS_SECONDS = 30`、`LIVE_EDGE_TOLERANCE = 12`   |

它们以**命名空间**的形式导出（`resume.decideResume`），而不是裸函数，因为 `shouldRecordProgress` 和 `isCompleted` 这类名字，否则会和一切东西撞名。

---

## 7. 字幕

一个独立的包。它解析文本，不知道视频是什么。

### 管线，按顺序

```
bytes ──▶ 1. decode ──▶ 2. detect ──▶ 3. parse ──▶ 4. sanitise ──▶ timeline ──▶ media-ui
```

**1. 解码** —— `decodeSubtitleBytes(bytes, filename?, options?)`。顺序是：显式的 `options.encoding`，然后是 BOM（`FF FE` 为 UTF-16LE，`FE FF` 为 UTF-16BE，`EF BB BF` 为 UTF-8 —— UTF-32 被有意*不*识别），接着是 UTF-8，最后 —— 只要出现 U+FFFD —— 用 latin1/windows-1252 重试一次，并附上 `"legacy-encoding"` 警告。正是这最后一步，让十年来从 Windows 机器上流传下来的 `.srt` 文件重新变得可读。

**2. 探测** —— `detectSubtitleFormat(content, filename)`。**内容优先**，扩展名只作兜底。内容优先，是因为扩展名是 `.txt` 而内容是 SRT、扩展名是 `.srt` 而内容是 ASS、扩展名是 `.vtt` 而内容是 SRT，这三件事世上都真实存在。猜不出来时返回 `"unknown"`，而不是去猜。

**3. 解析** —— `parseSubtitle(content, options): Result<ParsedSubtitle, MediaError>`。错误只留给那些*不可能*产出文档的输入：空文件、位图格式（PGS、VobSub），或者一眼就知道不是字幕的文件。**零条 cue 的文件是「成功但带警告」** —— 「这个字幕文件里没有 cue」和「这个文件不是字幕文件」是两个不同的事实，用户有权知道它们的区别。

**4. 净化** —— 安全边界。见 § 8。

### 输出的结构

一个 `Cue` 是 `{ id, index, start, end, rawText, segments, text, styleName?, style?, layer?, position?, alignment?, isComment, source, … }`。Cue 的生效区间是 `[start, end)`。

`segments` 是一棵**封闭的树**，由 `SubtitleSegment` 组成，其类型名有 `text · bold · italic · underline · strike · color · font · class · voice · lang · ruby · linebreak · karaoke · timestamp`。带样式的 segment 包的是 `children: readonly SubtitleSegment[]`，而不是一个扁平字符串；颜色 segment 携带的是一个**经过校验**的 CSS 颜色。

`rawText` 是不可信标记，**绝不能渲染**。`text` 是它的纯文本投影。真正上屏的只有那棵树，而且是以 React 元素的形式上屏。

### 限制

来自 `sanitize.ts`（`SubtitleLimits`；定义在这里是为了避开 import 循环），每一次调用都可以覆盖：

| 限制项                 | 取值    | 超限时的行为                                                    |
| ---------------------- | ------- | --------------------------------------------------------------- |
| `maxCueTextLength`     | 4 096   | cue 文本被截断；警告 `"truncated-text"`。                        |
| `maxNestingDepth`      | 8       | 更深的嵌套会被**压平，而不是丢弃** —— 它变成透明的；警告 `"too-deep"`。 |
| `maxSegmentsPerCue`    | 256     | cue 剩下的部分被丢弃；警告 `"too-many-segments"`。               |
| `maxCues`              | 20 000  | 解析器停止读取；警告 `"truncated-cues"`。                        |
| `maxWarnings`          | 64      | 其余的会被汇总成一条 `"too-many-warnings"`。                     |

在 `maxNestingDepth` 处选择压平而不是丢弃，这个选择值得记一笔：恶意文件没法靠嵌套九层把文字藏起来，而一个只是多写了一个标签的无辜文件，字依然显示得出来。

在*入口*处还有一道字节级上限，位于这个包之外：`MAX_SUBTITLE_BYTES = 16 MiB`，由 Rust 的 `luma-media::limits` 强制执行，并在 `packages/platform/src/security/limits.ts` 里有一份镜像。

### 双字幕，各自独立设样式

`DualSubtitleTimeline` 返回 `DualSubtitleState { primary, secondary }`，两侧各是一个 `SubtitleLine = { role, cues, style, cssVariables }`。它们是两份独立的 cue 列表，配着各自独立的样式对象，以两个独立的层渲染，各有各的字号、位置和样式 —— **不是两个字符串拼在一起**。这正是设计需求所要求的，而在这里它是结构性的：不存在能把两者拼起来的代码路径，因为根本不存在一个「接收两行、返回一行」的函数。

---

## 8. 字幕安全

> **字幕文件是不可信输入。** § 68 说得很明确：永远不要对 ASS 或 VTT 的片段用 `innerHTML`。

净化器约 1 900 行，它的全部职责就是让上面那件事变得不可能，而不是「不太可能」：

- **它从不产出标记（markup）。** 它的输出是一棵有类型的树。整个包里没有任何一个 HTML 字符串，因此也就不存在通往 `innerHTML` 的代码路径。
- **它从不二次解析已经切分（tokenise）过的文本。** 一个解码后的 `&lt;script&gt;` 会变成一个*文本* segment —— 它已经被切分过了，所以它是数据，不是标签。这堵上了「先解码、再重新解释」这个让幼稚净化器可以被绕过的洞。
- **未知标签、未知属性、`javascript:` URL、事件处理器，以及不在白名单里的颜色，一律丢弃。** 它朝「关闭」的一侧失败：无法识别的构造会被移除，绝不会以「渲染器应该能处理」为假设放行。
- **每一处循环都是有界的**，界限就是 § 7 那张表。

证明这一点的测试，是 `pnpm fixtures` 里的 ASS 夹具：`styled.ass` 中包含真实的样式标签、一段故意做得像攻击载荷的花括号序列，以及一行 `Comment:` —— 而 E2E 测试断言带样式的文字出现在屏幕上，`{`、`\i1` 和 `\c&H0000FF&` **不**出现，并且那行注释从头到尾都没露过面。

---

## 9. FFmpeg —— 仅桌面端

**TypeScript 从不 spawn 进程。** `packages/platform/src/contracts/media-tools.ts` 写明了这个约定：有意不提供通用的 `run(command, args)`，只有带结构化参数的具名操作。argv 在 Rust 里拼装。

| 操作                 | 命令               | 用途                                                         |
| -------------------- | ------------------ | ------------------------------------------------------------ |
| Probe                | `probe_media`      | `probeEngine: "ffprobe"` 那条路径 → `probeFromFfprobe`。      |
| Remux                | `start_remux`      | 用 `-c copy` 换容器。保留字幕和额外的音轨。                   |
| Transcode            | `start_transcode`  | 换编码，用固定预设。                                         |
| Thumbnail / waveform | `generate_thumbnail`、`generate_waveform` | 媒体库封面和音乐模式。                  |

浏览器构建拿到的是 `probeFromBrowser` —— 只有时长和尺寸，没有编码信息，标记为 `partial`。这就是为什么 Web 播放器对文件的了解比桌面端少，也是为什么能力记录里有一个 `unknown` 等级，而不是一个 `false`。

### 进程纪律

每一次调用都以 `-nostdin -hide_banner -loglevel error` 开头，并带上一个显式的 `-protocol_whitelist`，它由调用方声明的网络访问权限推导而来。

- **永远不走 shell。** 每个参数都是一个独立的 `OsString`。不存在可以被注入的命令字符串。
- **输入和输出必须是绝对路径**，并且开头的 `-` 会被拒绝 —— 于是名为 `-y` 的输出路径不会被当成覆盖标志，名为 `--help` 的文件同样不会。
- **`-map` 参数来自 `u32`**，格式化为 `-map 0:<n>`，除了表达一个流选择器之外，它什么也表达不了。
- **转码预设是一个枚举**，绝不是调用方传来的 `-preset` 字符串或质量数字：`H264Balanced`（libx264 medium、CRF 20、yuv420p、AAC 192k、MP4）、`H264Small`（slow、CRF 26、AAC 128k）、`Vp9Balanced`（libvpx-vp9 CRF 32、libopus 128k、WebM）。
- **解析二进制时不查 `PATH`** —— `PATH` 里的条目是可以被攻击者影响的。只认已知的安装位置，并在启动时解析一次，这样某个目录在会话中途变得可写，也改变不了接下来要运行的是什么。
- **`-protocol_whitelist` 排除了 `concat`、`subfile`、`data` 和 `pipe`，并且从不传 `-safe 0`。** 播放列表是 ffmpeg 会去解析的、可被攻击者影响的输入；M3U 里的一句 `concat:/etc/passwd`，就能把一个缩略图任务变成一次文件泄露（§ 69）。
- **`redact_path`** 会在 stderr 被返回、记录或展示之前，把 Luma 传进去的每一条路径替换成一个化名 —— 于是一次任务失败可以被原样贴进 bug 报告，而不会泄露用户的目录结构（§ 88）。

超时是有界的：`PROBE_TIMEOUT_SECS = 30`、`CONVERSION_TIMEOUT_SECS = 7 200`。`cancel_job` 负责取消，任务的生命周期由 `tool_run.rs` 跟踪，因此被取消的任务，其进程会被真正回收。

### 本地文件如何抵达引擎

这里有意**没有 loopback HTTP 服务器**。`luma-stream` 的 `MediaRegistry` 把授权根目录内的一条规范化路径映射成一个不透明 id，`luma://media/<id>` 在进程内提供服务，并支持 `Range`。渲染进程从不持有路径，所以没有路径穿越需要防；也没有任何东西去 bind 端口，因此 `127.0.0.1` 上一个恶意页面也无从触及任何东西。

`packages/platform/src/desktop/media-url.ts` 每次调用都通过 `register_media` 现造 URL，并且有意**不**缓存它：播放结束时 `MediaRegistry::clear` 会执行，所以记住的 id 到了下一条队列项时就什么也解析不出来。`FileHandleSource` 是被**拒绝**的，而不是被转换 —— 根本没有路径可注册 —— 而在 `LocalSourceResolver` 的约定里，拒绝是一个受支持的答案。

同一套输入规则写了两遍，一遍在 `@luma/platform`，一遍在 `luma-media`，而这并不是可以顺手清理掉的重复。TypeScript 那一份跑在它所保护的代码所在的上下文里，任何能在那里面执行的东西都能把它抹掉；Rust 那一份**就是**边界本身。两者不一致时，Rust 的版本更严格；还有一个 Rust 测试把共享常量与 TypeScript 声明钉在一起，使它们无法漂移。

