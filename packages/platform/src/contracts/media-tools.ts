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
 * structured parameters (`probe(source)`, `thumbnail`, `waveform`, `startRemux`,
 * `startTranscode`, `cancelJob`), and the Rust side builds the argv — the user's
 * string is an argument, never a fragment of a command line.
 */

import type { ProbeResult } from "@luma/media-core";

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

/** Source selector matching Rust's untagged `MediaSource` IPC payload. */
export type MediaToolSourceInput =
  | { readonly path: string }
  | { readonly url: string }
  | { readonly id: string };

/** Output containers accepted by `start_remux` (`ContainerArg` in Rust). */
export type RemuxContainer = "mp4" | "matroska" | "web-m";

/** Transcode presets accepted by `start_transcode` (`PresetArg` in Rust). */
export type TranscodePreset = "h264-balanced" | "h264-small" | "vp9-balanced";

/** Structured job events emitted on `luma://job` (`JobEvent` in Rust). */
export type MediaJobEvent =
  | { readonly type: "progress"; readonly jobId: string; readonly seconds: number }
  | {
      readonly type: "done";
      readonly jobId: string;
      readonly mediaId: string;
      readonly streamUrl?: string;
      readonly subject: string;
    }
  | { readonly type: "failed"; readonly jobId: string; readonly error: unknown }
  | { readonly type: "cancelled"; readonly jobId: string };

/** Live conversion handle returned by `startRemux` and `startTranscode`. */
export interface MediaJobHandle {
  readonly jobId: string;
  cancel(): Promise<boolean>;
  readonly done: Promise<{
    readonly mediaId: string;
    readonly streamUrl: string;
    readonly subject: string;
  }>;
}

export interface MediaToolsContract {
  readonly probeEngine: ProbeEngine;
  /** Tools this platform can actually run right now. */
  readonly available: readonly MediaToolName[];
  /** Versions of the available tools, for diagnostics. */
  versions(): Promise<Partial<Record<MediaToolName, string>>>;
  /** Probe a local file or URL via the native prober when available. */
  probe?(source: MediaToolSourceInput, displayName: string): Promise<ProbeResult>;
  /** Extract a JPEG thumbnail frame as raw image bytes. */
  thumbnail?(
    source: MediaToolSourceInput,
    options?: { readonly atSeconds?: number; readonly width?: number },
  ): Promise<Uint8Array>;
  /** Render a PNG waveform image for an audio source as raw bytes. */
  waveform?(
    source: MediaToolSourceInput,
    options?: { readonly width?: number; readonly height?: number },
  ): Promise<Uint8Array>;
  /** Losslessly repackage a source into another container (desktop + ffmpeg). */
  startRemux?(
    source: MediaToolSourceInput,
    container: RemuxContainer,
    onProgress?: (seconds: number) => void,
  ): Promise<MediaJobHandle>;
  /** Transcode incompatible streams into a direct-playable preset (desktop + ffmpeg). */
  startTranscode?(
    source: MediaToolSourceInput,
    options: {
      readonly preset: TranscodePreset;
      readonly audioTracks?: readonly number[];
      readonly subtitleTracks?: readonly number[];
    },
    onProgress?: (seconds: number) => void,
  ): Promise<MediaJobHandle>;
  /** Cancel an in-flight conversion job. Returns `false` if already finished. */
  cancelJob?(jobId: string): Promise<boolean>;
}
