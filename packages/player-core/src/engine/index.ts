/**
 * `PlaybackEngine` — the seam between Luma's player logic and whatever is
 * actually decoding bytes.
 *
 * The brief's rule is that the UI never talks to an engine and the player logic
 * never talks to a `<video>` element. Everything above this interface is
 * testable in Node with no DOM, which is why the state machine, the queue and
 * the controller in this package can have real test suites rather than ones
 * that mostly assert on mocks.
 *
 * ## What an engine is responsible for
 *
 * An engine owns exactly one thing: making a `MediaSource` play, and reporting
 * what happens. It does not own the queue, the resume position, the A-B repeat
 * range, the keyboard shortcuts or the UI. Those are the controller's, and an
 * engine that grew an opinion about them would have to be reimplemented for
 * every platform — which is the failure the brief warns about by name
 * ("不要因为 HLS/DASH 导致 Player UI 和 Direct File Player 变成两套独立代码").
 *
 * ## Why `getState()` is on the engine
 *
 * The state machine lives in this package, not in each engine, but the engine
 * is the only thing that sees the media element's events. So the engine owns a
 * `PlaybackState` and drives it through `reducePlayback`, and the controller
 * reads it. The alternative — engines reporting raw element events upward and
 * the controller running the machine — would put an element-shaped vocabulary
 * (`waiting`, `canplay`, `stalled`) into the controller, and the HLS engine,
 * whose underlying object is not an element at all, would have to fake it.
 *
 * ## Errors
 *
 * Every method rejects with a `MediaError` from `@luma/media-core`, never a
 * bare `Error` and never a DOM exception. Callers switching on `error.kind` get
 * the same answers on every engine — which is what lets the error UI be written
 * once. `isRetryable(error)` is the authority on whether a retry is allowed;
 * the brief forbids retrying permanent failures such as an unsupported codec.
 *
 * ## Capabilities are not assumptions
 *
 * Not every engine can do everything: a plain `<audio>` element has no
 * screenshot, and an HLS engine on a live stream cannot frame-step. Rather than
 * have callers probe with `try`/`catch`, `getCapabilities()` states what this
 * engine supports, and `EngineCapabilities` uses three-valued `SupportLevel`
 * where the answer genuinely depends on the media rather than the engine.
 */

import {
  MediaError,
  type MediaSource,
  type MediaTracks,
  type SupportLevel,
} from "@luma/media-core";
import type { BufferedRange, PlaybackListener } from "../events";
import type { PlaybackState } from "../state";

/** What an engine can do, independent of any particular media. */
export interface EngineCapabilities {
  /** A short identifier for diagnostics: `"web"`, `"hls"`, `"dash"`. */
  readonly id: string;
  /**
   * Whether `stepFrames` does anything.
   *
   * `"unknown"` is a real answer and is not `false`: browsers do not expose
   * whether a decoder can step precisely, so a web engine reports `"supported"`
   * for best-effort stepping on a paused element and `"unknown"` for accuracy.
   */
  readonly frameStep: SupportLevel;
  /** Whether stepping is frame-accurate rather than a small time nudge. */
  readonly frameAccurate: SupportLevel;
  /** Whether `captureFrame` can produce an image. */
  readonly screenshot: SupportLevel;
  readonly pictureInPicture: SupportLevel;
  readonly fullscreen: SupportLevel;
  /** Whether the engine can switch audio tracks within a loaded source. */
  readonly audioTrackSelection: SupportLevel;
  /** Whether the engine can switch or disable subtitle tracks. */
  readonly subtitleTrackSelection: SupportLevel;
  /** Whether the engine can select a variant/quality. HLS and DASH can. */
  readonly qualitySelection: SupportLevel;
  /** Inclusive playback-rate range the engine accepts. */
  readonly rateRange: { readonly min: number; readonly max: number };
  /**
   * Whether the engine can reach a source without the media being served over
   * HTTP. False for an engine that needs a URL, true for one that can be handed
   * a `Blob` or a file handle directly.
   */
  readonly localFileAccess: SupportLevel;
}

export interface EngineLoadOptions {
  /** Position to start at, in seconds. */
  readonly startPosition?: number;
  /** Whether to begin playback as soon as the media is ready. */
  readonly autoplay?: boolean;
  /** Initial playback rate. */
  readonly rate?: number;
  /** Initial volume, 0–1. */
  readonly volume?: number;
  /** Whether to start muted. Autoplay policies generally require `true`. */
  readonly muted?: boolean;
}

/**
 * The quality id of the "let the engine choose" entry.
 *
 * `selectQuality` takes `null` for automatic, but a menu built from
 * `getQualities()` needs something to put in the list; this is that id, and
 * every engine's `selectQuality` accepts it as well as `null`. Shared rather
 * than declared per engine because a UI that stores the user's choice must be
 * able to restore it after the stream is reopened by a different engine.
 */
export const AUTO_QUALITY_ID = "auto";

/**
 * One selectable variant, as a quality menu needs it.
 *
 * This belongs to the contract and not to the engines, because the caller that
 * needs it holds a `PlaybackEngine` and nothing more — the whole point of the
 * interface is that the UI does not know whether hls.js, dash.js or a plain
 * `<video>` is behind it, and a quality menu is rendered identically in all
 * three cases.
 */
export interface EngineQuality {
  /** Pass to `selectQuality`. `null` selects `isAuto`. */
  readonly id: string;
  /** Ready to render, e.g. `"1080p"`, `"1280×720"`, `"2.4 Mbps"`. */
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
  /** Bits per second, when the manifest declares one. */
  readonly bitrate?: number;
  /** True for the single entry that means "let the engine choose". */
  readonly isAuto?: boolean;
}

/**
 * The engine contract.
 *
 * Deliberately narrower than `HTMLMediaElement`: there is no `preload`, no
 * `crossOrigin`, no `srcObject`. An engine that needs those sets them itself
 * when it creates its element. Exposing them here would make every other engine
 * implement methods it has no meaning for, and would leak the web platform into
 * an interface that a native engine also has to satisfy.
 */
export interface PlaybackEngine {
  /** What this engine can do. Constant for the engine's lifetime. */
  getCapabilities(): EngineCapabilities;

  /** The current playback state. Never throws; never returns `undefined`. */
  getState(): PlaybackState;

  /** Tracks in the loaded source. Empty tracks when nothing is loaded. */
  getTracks(): MediaTracks;

  /** Buffered spans, for the timeline. Empty when nothing is buffered. */
  getBuffered(): readonly BufferedRange[];

  /**
   * Open a source. Resolves once the engine has accepted it and begun loading,
   * not once playback is possible — that is the `media-loaded` event.
   *
   * Rejects with a `MediaError` when the source cannot be opened at all.
   */
  load(source: MediaSource, options?: EngineLoadOptions): Promise<void>;

  play(): Promise<void>;
  pause(): Promise<void>;
  /** Halt and return to the start, keeping the source loaded. */
  stop(): Promise<void>;

  /** Seek to an absolute position in seconds. */
  seek(time: number): Promise<void>;

  /**
   * Nudge the position by whole frames. Negative steps backwards.
   *
   * Best effort on the web, as the brief allows: a browser exposes no frame
   * duration, so the engine derives one from the video track's frame rate and
   * seeks by that. Rejects with an `unsupported-format` `MediaError` when the
   * frame rate is unknown, rather than silently doing nothing.
   */
  stepFrames(count: number): Promise<void>;

  /** Volume in 0–1. Values outside the range are clamped, not rejected. */
  setVolume(volume: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setRate(rate: number): Promise<void>;

  /** Select an audio track by id. Unknown ids are ignored, not thrown. */
  selectAudioTrack(id: string): Promise<void>;
  /** Select a subtitle track by id, or `null` to turn subtitles off. */
  selectSubtitleTrack(id: string | null): Promise<void>;
  /**
   * Select a stream variant by id, for HLS/DASH.
   *
   * Engines with no variants treat this as a no-op rather than an error: a
   * caller that always calls it after load should not have to branch on the
   * engine's capability first. `null` means "automatic".
   */
  selectQuality(id: string | null): Promise<void>;

  /**
   * The variants available to `selectQuality`, for a quality menu.
   *
   * `[]` when the engine has no ladder — a plain file has exactly one quality,
   * and an empty list is the honest description of it. Streaming engines put
   * the automatic entry first, carrying `AUTO_QUALITY_ID`.
   *
   * An empty list is also what a caller should expect before a manifest has
   * loaded: the variants do not exist until the engine has read the manifest,
   * so a menu built at that moment is legitimately empty rather than broken.
   */
  getQualities(): readonly EngineQuality[];

  /**
   * Capture the current frame as an image.
   *
   * Resolves to `undefined` when the engine cannot capture — a cross-origin
   * source without CORS taints the canvas, and the brief requires that case to
   * be explained rather than silently producing a blank image.
   */
  captureFrame(): Promise<Blob | undefined>;

  /**
   * Why the most recent `captureFrame` produced nothing, or `undefined` if it
   * succeeded or has not been called.
   *
   * A separate method because `captureFrame` resolves to `undefined` for a
   * reason only the engine knows, and the brief forbids the silent blank image.
   * It describes the *last* capture, so a caller that needs the reason must read
   * it before starting another one — which is what a UI does anyway, since it
   * shows the explanation at the moment the user asked.
   */
  describeCaptureFailure(): CaptureDiagnostics | undefined;

  enterFullscreen(): Promise<void>;
  exitFullscreen(): Promise<void>;
  enterPictureInPicture(): Promise<void>;
  exitPictureInPicture(): Promise<void>;

  /** Subscribe to everything this engine reports. */
  subscribe(listener: PlaybackListener): () => void;

  /**
   * Release every resource: element, timers, network requests, object URLs.
   *
   * Idempotent, and callable from inside a listener. After it resolves the
   * engine is inert and every other method rejects.
   */
  destroy(): Promise<void>;
}

/**
 * Why a capture returned `undefined`.
 *
 * A screenshot that silently produces nothing is the single most frustrating
 * outcome for a user — they clicked the button, a file appeared, and it is
 * black. The brief requires the cross-origin case to be explained explicitly,
 * so the reason is carried on the engine rather than logged and forgotten.
 */
export type CaptureFailureReason = "cross-origin" | "no-video" | "not-supported" | "not-ready";

export interface CaptureDiagnostics {
  readonly reason: CaptureFailureReason;
  /** Ready to show in the UI, with the practical advice included. */
  readonly message: string;
}

export const CAPTURE_FAILURE_MESSAGES: Readonly<Record<CaptureFailureReason, string>> = {
  "cross-origin":
    "This video is served from another site without permission to read its pixels, so a screenshot cannot be taken. Downloading the file first will work.",
  "no-video": "There is no video in this file to capture.",
  "not-supported": "This player cannot take screenshots.",
  "not-ready": "Wait for the video to start playing, then try again.",
};

export function captureDiagnostics(reason: CaptureFailureReason): CaptureDiagnostics {
  return { reason, message: CAPTURE_FAILURE_MESSAGES[reason] };
}

/**
 * Clamp a volume into the range the media element accepts.
 *
 * The element throws `IndexSizeError` for a value outside 0–1, which would turn
 * a slightly-out-of-range number from a settings import into a rejected
 * `setVolume` — a failure the user sees as "the volume slider broke".
 * Clamping is what a slider means anyway.
 */
export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.min(Math.max(volume, 0), 1);
}

/**
 * Clamp a playback rate into an engine's supported range.
 *
 * Browsers accept roughly 0.0625–16 and throw outside it; a rate of 0 would
 * divide by zero in every duration calculation, so the floor is a positive
 * number rather than 0.
 */
export function clampRate(rate: number, range: { min: number; max: number }): number {
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(Math.max(rate, range.min), range.max);
}

/** The range every engine Luma targets accepts, used as the default. */
export const DEFAULT_RATE_RANGE = { min: 0.0625, max: 16 } as const;

/**
 * Reject a call made on an engine that has been destroyed.
 *
 * A destroy racing an in-flight command is normal — a React component unmounts
 * while a `play()` promise is still outstanding — and the honest answer is a
 * clear rejection rather than a silent no-op that leaves the caller's `await`
 * pending forever. It is `aborted` rather than `unknown` because that is what
 * happened: the operation was cancelled by a lifecycle event, and the brief
 * lists that case by name.
 */
export function destroyedError(engineId: string): MediaError {
  return new MediaError("aborted", `The ${engineId} playback engine has been destroyed.`, {
    details: { engine: engineId },
  });
}
