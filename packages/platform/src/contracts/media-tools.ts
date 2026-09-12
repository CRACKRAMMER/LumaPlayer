/**
 * Media tools: what ffprobe and ffmpeg provide, and who may ask for them
 * (§ 十三, § 十四, § 六十六).
 *
 * ## There is no `run(command, args)` here, and there must never be one
 *
 * The brief's rule is absolute — 禁止前端任意执行 Shell, 所有命令必须通过 Rust
 * command API 且参数结构化 — and this package is where a generic runner would
 * be added if anyone ever added one. It is not here because a single generic
 * entry point is what turns `exec(\`ffmpeg ${userInput}\`)` from a mistake into
 * an *architecture*: every future feature becomes one string concatenation away
 * from shell injection, and the concatenation always looks reasonable at the
 * call site. Tools are therefore reached through named operations with
 * structured parameters (`probe(source)`, and the remux/transcode/thumbnail
 * operations the playback milestones add), and the Rust side builds the argv —
 * the user's string is an argument, never a fragment of a command line.
 *
 * ## What is here: an inventory, not a dispatcher
 *
 * The Adapter's own content is what the app needs in order to *know what it can
 * do*, which is a different question from doing it:
 *
 *  - `probeEngine` tells the UI whether a probe can report codecs at all. A
 *    browser probe cannot (§ `probeFromBrowser` marks itself partial for this
 *    reason), so the Inspector offers "Analyse in detail" only when it can.
 *  - `available` lets a feature be hidden rather than shown-and-broken. § 一百零九
 *    lists thumbnail and timeline preview as desktop completion criteria
 *    precisely because they need ffmpeg.
 *  - `versions()` backs Settings → About → Diagnostics (§ 八十五), which must
 *    show the ffmpeg and ffprobe versions a bug report will be judged on.
 *
 * ## Where the prober lives
 *
 * `ProberPort` is not on this contract; it is under `PlatformAdapter.scanning`,
 * because that is the seam `library-core`'s scanner consumes and it has to sit
 * next to the enumerator it is paired with. Having it in two places would mean
 * two things to keep in step.
 */

export const MEDIA_TOOLS = ["ffprobe", "ffmpeg", "thumbnail", "waveform"] as const;

export type MediaToolName = (typeof MEDIA_TOOLS)[number];

/**
 * Which mechanism reads media files.
 *
 * `none` is a real answer for a runtime that can play but cannot probe at all
 * (a locked-down WebView with no ffmpeg and no media element access). It must
 * not be collapsed into `browser`: "we can tell you nothing" and "we can tell
 * you the duration" lead to different UI.
 */
export type ProbeEngine = "browser" | "ffprobe" | "none";

export interface MediaToolsContract {
  readonly probeEngine: ProbeEngine;
  /** Tools this platform can actually run right now. */
  readonly available: readonly MediaToolName[];
  /** Versions of the available tools, for diagnostics. */
  versions(): Promise<Partial<Record<MediaToolName, string>>>;
}
