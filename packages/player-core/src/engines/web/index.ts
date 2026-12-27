/**
 * `WebPlaybackEngine` — the baseline engine, over an `HTMLMediaElement`.
 *
 * This is the engine that plays MP4, WebM, MP3, FLAC and everything else the
 * runtime handles natively, and on the desktop it is *also* the engine in use:
 * Tauri 2 renders in a WebView, so there is no second implementation to keep in
 * step with this one.
 *
 * ## Who drives the state machine
 *
 * The element does. `play()` does not move the player to `playing`; the element
 * firing `play` does. That ordering is the whole reason the machine lives here
 * rather than in each engine: a promise resolving is not evidence that playback
 * began, and a player that renders from a command instead of from a report is
 * the one that shows a moving progress bar over a stalled decoder. The
 * exceptions are the commands the element cannot report — `stop()` has no
 * corresponding media event — and they are marked as such where they occur.
 *
 * ## Why the element is injectable
 *
 * Tests run in Node with no DOM, and the UI needs to own the element it mounts
 * and styles. So the engine takes an element, a factory, or neither (in which
 * case it builds one through `document`). Everything it does to that element
 * goes through `HTMLMediaElementLike`, whose members are exactly the ones used —
 * see `element.ts` for why that is a supertype of `HTMLMediaElement` rather than
 * a `Partial` cast.
 *
 * ## Errors
 *
 * Every failure is a `MediaError` from `@luma/media-core`, classified rather
 * than invented: element errors go through `classifyMediaElementError`, a
 * rejected `play()` through the autoplay/permission mapping below. A capture
 * that cannot be taken is *not* an error — it resolves `undefined` and records
 * why, because a screenshot failing does not stop the video.
 */

import {
  EMPTY_TRACKS,
  MediaError,
  type FileHandleSource,
  type FilePathSource,
  type MediaSource,
  type MediaTracks,
  type ProbeResult,
  classifyMediaElementError,
  isRemoteSource,
  isRetryable,
  isMediaError,
  primaryVideoTrack,
  probeFromBrowser,
  resolveTarget,
  sourceLocation,
  toMediaError,
  unsupportedFormatError,
} from "@luma/media-core";
import { Emitter, createLogger } from "@luma/shared";
import {
  type CaptureDiagnostics,
  type EngineCapabilities,
  type EngineLoadOptions,
  type PlaybackEngine,
  captureDiagnostics,
  clampRate,
  clampVolume,
  DEFAULT_RATE_RANGE,
} from "../../engine";
import {
  PLAYER_EVENT_NAMES,
  type BufferedRange,
  type PlaybackListener,
  type PlayerEvent,
  type PlayerEventName,
  type PlayerEvents,
  isCoalesced,
} from "../../events";
import {
  IDLE_PLAYBACK,
  LIVE_DURATION,
  type PlaybackEvent,
  type PlaybackState,
  type PlaybackTransition,
  isLoaded,
  playbackPosition,
  reducePlayback,
} from "../../state";
import type { EngineQuality } from "../../engine";
import { throwIfDestroyed, unsupportedOperation } from "../support";
import { type CaptureImageType, captureElementFrame } from "./capture";
import {
  HAVE_NOTHING,
  type CanvasFactory,
  type HTMLCanvasElementLike,
  type HTMLMediaElementLike,
  type MediaElementKind,
  type MediaElementListener,
  type TextTrackLike,
  type AudioTrackLike,
  bufferedRanges,
  canPlayNatively,
  createPlatformCanvas,
  createPlatformElement,
  documentOrUndefined,
  rangesContain,
  snapshotTracks,
} from "./element";

const log = createLogger("luma:player:web");

/** The identifier `getCapabilities().id` reports, and the name in rejected calls. */
export const WEB_ENGINE_ID = "web";

/**
 * MIME types that mean "this element can play HLS by itself".
 *
 * The Apple type is the canonical one and the only one Safari and iOS
 * acknowledge; the second is an older alias that some WebViews still answer to.
 * Used by the HLS engine's fallback branch, which lives in the streaming engine
 * but shares this definition of "native HLS" with anything else that needs it.
 */
export const NATIVE_HLS_TYPES: readonly string[] = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
];

/**
 * The desktop adapter registers local paths with the shell and returns a
 * private media URL; the web File System Access adapter can resolve a granted
 * directory-root path directly to a `File`/`Blob` so this engine owns its
 * object URL lifecycle. Rejections always propagate to the UI.
 */
export type LocalSourceResolver = (
  source: FilePathSource | FileHandleSource,
) => string | Blob | undefined | Promise<string | Blob | undefined>;

export interface WebEngineOptions {
  /** An element the caller owns and mounts. */
  readonly element?: HTMLMediaElementLike;
  /** Which element to build when none is supplied. Defaults to `video`. */
  readonly elementKind?: MediaElementKind;
  /** Element factory, for runtimes where `document` is not the way to build one. */
  readonly createElement?: (kind: MediaElementKind) => HTMLMediaElementLike;
  /** Canvas factory for screenshots. Defaults to `document.createElement("canvas")`. */
  readonly createCanvas?: () => HTMLCanvasElementLike;
  /** Format `captureFrame` encodes to. PNG is lossless, WebP smaller. */
  readonly imageType?: CaptureImageType;
  /** Rate range accepted by `setRate`. Defaults to `DEFAULT_RATE_RANGE`. */
  readonly rateRange?: { readonly min: number; readonly max: number };
  /**
   * How a local file becomes a URL. Absent on the web, supplied by the desktop
   * adapter. See `LocalSourceResolver`.
   */
  readonly resolveLocalSource?: LocalSourceResolver;
}

/** Build a web engine. The only DOM-aware entry point in the package. */
export function createWebEngine(options: WebEngineOptions = {}): WebPlaybackEngine {
  return new WebPlaybackEngine(options);
}

export class WebPlaybackEngine implements PlaybackEngine {
  /** Overridden by the streaming engines, so their rejections name them. */
  protected readonly engineId: string = WEB_ENGINE_ID;
  /** The element this engine drives. Subclasses attach libraries to it. */
  protected readonly element: HTMLMediaElementLike;
  /**
   * Tracks supplied by a richer probe than the engine can perform.
   *
   * The browser cannot report codecs, bitrates or frame rates, so on the desktop
   * ffprobe's answer replaces the browser's entirely — merging would resurrect
   * the codec-less video track and show the Inspector two of everything. This is
   * also how a frame rate becomes known, which is what `stepFrames` needs.
   */
  protected trackOverride: MediaTracks | undefined;

  private readonly rateRange: { readonly min: number; readonly max: number };
  /** Absent on the web, where a local path is unplayable by construction. */
  protected readonly resolveLocalSource: LocalSourceResolver | undefined;
  private readonly canvasFactory: CanvasFactory | undefined;
  private readonly imageType: CaptureImageType;
  private readonly emitter: Emitter<PlayerEvents>;
  private readonly subscribers = new Set<PlaybackListener>();
  private readonly handlers: ReadonlyArray<readonly [string, MediaElementListener]>;

  private state: PlaybackState = IDLE_PLAYBACK;
  /**
   * Whether `destroy()` has run.
   *
   * Protected rather than private because the streaming engines override public
   * methods (`selectQuality`, `load`) and have to apply the *same* guard from
   * the *same* flag; an engine with its own second flag would eventually
   * disagree with this one, and the disagreement shows up as a call into a
   * library instance that has already been torn down.
   */
  protected destroyed = false;
  private loadGeneration = 0;
  private source: MediaSource | undefined;
  /** An object URL this engine created, so it can revoke exactly what it made. */
  private objectUrl: string | undefined;
  /** Set for a start position applied before metadata, or refused until then. */
  private pendingStart: number | undefined;
  private announcedDuration: number | undefined;
  /** True between `stop()`'s rewind and the element's confirming `seeked`. */
  private rewinding = false;
  private captureFailure: CaptureDiagnostics | undefined;
  private readonly subtitleTargets = new Map<string, TextTrackLike>();
  private readonly audioTargets = new Map<string, AudioTrackLike>();

  constructor(options: WebEngineOptions = {}) {
    this.rateRange = options.rateRange ?? DEFAULT_RATE_RANGE;
    this.resolveLocalSource = options.resolveLocalSource;
    this.imageType = options.imageType ?? "image/png";
    this.canvasFactory =
      options.createCanvas ??
      (documentOrUndefined() === undefined ? undefined : createPlatformCanvas);
    this.element =
      options.element ??
      (options.createElement ?? createPlatformElement)(options.elementKind ?? "video");

    this.emitter = new Emitter<PlayerEvents>({
      onListenerError: (error, event) => {
        this.reportListenerFailure(error, event);
      },
    });

    // One bridge from the typed per-event emitter to the single-listener shape
    // the engine interface specifies. The cast is the seam between the two
    // vocabularies in `events.ts`: `onAny` gives the event name and payload as
    // independent unions, and every pair it can produce is a `PlayerEvent`.
    this.emitter.onAny(PLAYER_EVENT_NAMES, (type, payload) => {
      for (const listener of [...this.subscribers]) {
        try {
          listener({ type, payload } as PlayerEvent);
        } catch (error) {
          this.reportListenerFailure(error, type);
        }
      }
    });

    this.handlers = [
      ["loadstart", () => this.onLoadStart()],
      ["loadedmetadata", () => this.onLoadedMetadata()],
      ["durationchange", () => this.onDurationChange()],
      ["canplay", () => this.onCanPlay()],
      ["play", () => this.onPlay()],
      ["playing", () => this.onPlaying()],
      ["pause", () => this.onPause()],
      ["waiting", () => this.onWaiting()],
      ["seeking", () => this.onSeeking()],
      ["seeked", () => this.onSeeked()],
      ["timeupdate", () => this.onTimeUpdate()],
      ["progress", () => this.onProgress()],
      ["ended", () => this.onEnded()],
      ["error", () => this.onError()],
      ["ratechange", () => this.onRateChange()],
      ["volumechange", () => this.onVolumeChange()],
    ];
    for (const [type, handler] of this.handlers) {
      this.element.addEventListener(type, handler);
    }
  }

  // --- Queries -------------------------------------------------------------

  getCapabilities(): EngineCapabilities {
    return {
      id: this.engineId,
      // Best effort on a paused element: a browser exposes no frame duration, so
      // a numeric position is the honest answer and frame *accuracy* is not.
      frameStep: "supported",
      frameAccurate: "unknown",
      // Not a media-dependent answer: this element either has video (and a
      // canvas) or it never will. An `<audio>` element has no `videoWidth`
      // member at all, which is how the two are told apart before any metadata.
      screenshot:
        this.canvasFactory !== undefined && this.element.videoWidth !== undefined
          ? "supported"
          : "unsupported",
      pictureInPicture: this.supportsPictureInPicture() ? "supported" : "unsupported",
      fullscreen:
        typeof this.element.requestFullscreen === "function" ? "supported" : "unsupported",
      // Three-valued on purpose: Chromium exposes no audio track list, so
      // "unknown" is the truth there and "unsupported" would be a claim about
      // media Luma has not seen.
      audioTrackSelection: this.element.audioTracks ? "supported" : "unknown",
      subtitleTrackSelection: this.element.textTracks ? "supported" : "unknown",
      // A progressive file has no variants; an adaptive one is a streaming
      // engine's job, and those override this.
      qualitySelection: "unsupported",
      rateRange: this.rateRange,
      // Blobs and in-memory sources become object URLs the element can play
      // directly, so this engine does not need the media served over HTTP.
      localFileAccess: "supported",
    };
  }

  getState(): PlaybackState {
    return this.state;
  }

  /**
   * Tracks in the loaded source.
   *
   * Recomputed per call rather than cached: the element's track lists change as
   * a manifest arrives or a `<track>` is added, and a cache would need an
   * invalidation protocol that is guaranteed to be wrong in exactly the case
   * that matters (the user opened the subtitle menu before the tracks landed).
   */
  getTracks(): MediaTracks {
    if (this.destroyed || this.source === undefined) return EMPTY_TRACKS;
    return this.collectTracksWithTargets();
  }

  getBuffered(): readonly BufferedRange[] {
    if (this.destroyed) return [];
    return bufferedRanges(this.element.buffered);
  }

  /** The element in use. The app mounts this one; the engine owns its listeners. */
  getElement(): HTMLMediaElementLike {
    return this.element;
  }

  /** No variants in a progressive file. Streaming engines return real ones. */
  getQualities(): readonly EngineQuality[] {
    return [];
  }

  /**
   * Why the last `captureFrame` returned `undefined`, if it did.
   *
   * Referenced by the engine interface but not part of it, because only engines
   * that can capture have anything to say. Cleared by a successful capture, so
   * the answer is always about the most recent attempt.
   */
  describeCaptureFailure(): CaptureDiagnostics | undefined {
    return this.captureFailure;
  }

  /** Replace the engine's view of the media contents. See `trackOverride`. */
  setTracks(tracks: MediaTracks): void {
    this.trackOverride = tracks;
  }

  // --- Transport -----------------------------------------------------------

  async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);

    // Announced before the machine moves, per the contract in `events.ts`: a
    // listener that starts rendering the new entry should do so before it is
    // told the transport went back to loading.
    const generation = ++this.loadGeneration;
    // A local registration can take time or fail. Silence the old source
    // before assigning the next one so it cannot play underneath an error.
    if (this.source !== undefined && !this.element.paused) this.element.pause();
    this.trackOverride = undefined;
    this.rewinding = false;
    this.pendingStart = undefined;
    this.source = source;
    this.announcedDuration = undefined;
    this.captureFailure = undefined;
    this.emit("source-changed", { source });
    // Then the machine, so that both a rejection below and a later element error
    // land in the error state *carrying the source*, which is what lets the UI
    // offer to retry the thing the user just chose.
    this.drive({ type: "load", source });

    let createdObjectUrl: string | undefined;
    try {
      // Awaited, because a desktop resolver registers the file with the shell
      // over IPC before it can name a URL.
      const resolved = await this.resolveUrl(source);
      // Which makes this a suspension point, and therefore the one place in
      // this engine where `destroy()` can land mid-call. `drive` and `emit`
      // refuse on their own once destroyed, so this guard is not about the
      // state machine — it is about `applySource`, which would otherwise point
      // a released element at a URL whose registration the shell may already
      // have dropped.
      throwIfDestroyed(this.destroyed, this.engineId);
      if (generation !== this.loadGeneration) return;
      // Allocate only after the generation check: a late getFile() must
      // never revoke the object URL belonging to a newer selection.
      let url: string;
      if (typeof resolved === "string") {
        this.revokeObjectUrl();
        url = resolved;
      } else {
        url = this.createObjectUrl(resolved);
        createdObjectUrl = url;
      }
      this.applySource(url);
    } catch (error) {
      if (createdObjectUrl !== undefined && this.objectUrl === createdObjectUrl) {
        this.revokeObjectUrl();
      }
      if (generation !== this.loadGeneration) return;
      this.revokeObjectUrl();
      const mediaError = asMediaError(error, "This source could not be opened");
      this.drive({ type: "load-failed", error: mediaError });
      this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
      throw mediaError;
    }

    this.applyLoadOptions(options);
  }

  async play(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const generation = this.loadGeneration;
    try {
      await this.element.play();
      if (this.destroyed || generation !== this.loadGeneration) return;
      if (!this.element.paused) {
        if (this.state.status === "seeking" && this.state.resumeTo === "paused") {
          this.drive({ type: "play" });
        } else if (this.state.status === "ready" || this.state.status === "paused") {
          this.drive({ type: "playing" });
        }
      }
    } catch (error) {
      if (this.destroyed || generation !== this.loadGeneration) return;
      // Calling `pause()` or starting a new load while `element.play()` is
      // pending rejects the play promise with `AbortError`. That is an expected
      // interruption, not a playback failure.
      if (isAbortError(error)) {
        if (this.element.paused) this.drive({ type: "paused" });
        return;
      }
      const mediaError = classifyPlayRefusal(error, this.describeSource());
      // The element is not playing and the machine may already have been told
      // otherwise; the element's own pause is the truth and the machine follows
      // it rather than being left showing playback that never started.
      this.drive({ type: "paused" });
      // Not emitted on the event stream: this caller is holding the rejection
      // and is the one that has to explain it. Autoplay, which nobody awaits,
      // does emit — see `startAutoplay`.
      throw mediaError;
    }
  }

  async pause(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.element.pause();
    // If the element was already paused (e.g. a seek out of `ended`, or a
    // browser-initiated stall), `element.pause()` emits no DOM `pause` event.
    // Reconcile the state machine so the transport button never stays stuck on
    // "Pause" over a paused media element.
    if (this.element.paused) {
      if (this.state.status === "seeking" && this.state.resumeTo === "playing") {
        this.drive({ type: "pause" });
      } else if (this.state.status === "playing" || this.state.status === "buffering") {
        this.drive({ type: "paused" });
      }
    }
  }

  async stop(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.loadGeneration++;
    this.pendingStart = undefined;
    this.element.pause();
    this.rewindElement();
    // Driven explicitly: there is no `stop` event on a media element, and
    // waiting for one would leave `stop()` with nothing to report. The element's
    // own `seeking`/`seeked` may arrive later (a browser fires them as tasks),
    // which is why the machine must already be at the start when they do.
    this.drive({ type: "stop" });
  }

  async seek(time: number): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);

    // Mirrors the machine's own rule for `NaN`: it names no position, so the
    // player stays where it is. Diverging here would make the engine's promise
    // and the state disagree about what happened.
    if (Number.isNaN(time)) return;

    const status = this.state.status;
    if (status === "idle" || status === "error") {
      throw unsupportedOperation("There is nothing loaded to seek in.", { status });
    }
    if (status === "loading") {
      // Metadata has not arrived, so there is no seekable range to seek within.
      // Recorded and applied on `loadedmetadata`: this is what restoring a
      // resume position immediately after `load()` does, and rejecting it would
      // break resume for every engine that resolves `load()` early.
      this.pendingStart = time;
      return;
    }

    const refusal = this.liveSeekRefusal(time);
    if (refusal) {
      this.emit("error", { error: refusal, retryable: false });
      throw refusal;
    }

    const duration = this.element.duration;
    const clamped =
      Number.isFinite(duration) && duration > 0
        ? Math.min(Math.max(0, time), duration)
        : Math.max(0, time);
    const wasEnded = status === "ended";

    // When already sitting at the exact requested timestamp and not mid-seek,
    // assigning `currentTime` may emit no `seeking`/`seeked` events on some
    // browsers; emit `seeked` directly so scrubbing latches release promptly.
    if (
      !wasEnded &&
      status !== "seeking" &&
      Number.isFinite(this.element.currentTime) &&
      Math.abs(this.element.currentTime - clamped) < 0.001
    ) {
      this.emit("seeked", { position: playbackPosition(this.state) });
      return;
    }

    this.moveElementTo(clamped);

    // Seeking backwards out of `ended` moves the state machine to `playing`;
    // also ask the underlying element (which HTML5 automatically paused at
    // `ended`) to resume so the picture actually plays instead of staying
    // frozen while the UI shows a Pause icon.
    if (wasEnded && this.element.paused && (!Number.isFinite(duration) || clamped < duration)) {
      this.resumeAfterEndSeek();
    }
  }

  /**
   * Best-effort frame stepping.
   *
   * A browser exposes no frame duration, so one is derived from the video
   * track's frame rate — which the browser also cannot report, so in practice
   * this works where a detailed probe has supplied the tracks (the desktop) and
   * refuses where it has not. Refusing is the point: silently seeking by zero
   * would look like the `.` key being broken.
   */
  async stepFrames(count: number): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);

    const frames = Number.isFinite(count) ? Math.trunc(count) : 0;
    if (frames === 0) return;

    const frameRate = primaryVideoTrack(this.getTracks())?.frameRate;
    if (frameRate === undefined || !(frameRate > 0)) {
      throw unsupportedFormatError(
        "This video's frame rate is not known, so Luma cannot step a frame at a time.",
        { frames },
      );
    }

    const from = Number.isFinite(this.element.currentTime)
      ? this.element.currentTime
      : playbackPosition(this.state);
    await this.seek(from + frames / frameRate);
  }

  async setVolume(volume: number): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.element.volume = clampVolume(volume);
  }

  async setMuted(muted: boolean): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.element.muted = muted;
  }

  async setRate(rate: number): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.element.playbackRate = clampRate(rate, this.rateRange);
  }

  // --- Tracks and variants -------------------------------------------------

  async selectAudioTrack(id: string): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    // Refreshing first, so selection does not depend on the UI having happened
    // to call `getTracks()` at the right moment.
    this.getTracks();
    const target = this.audioTargets.get(id);
    // An unknown id is ignored rather than thrown, as the interface specifies:
    // a caller replaying a stored preference must not fail on an id that the
    // current file does not have.
    if (!target) return;

    for (const track of this.audioTargets.values()) track.enabled = track === target;
    this.emit("track-changed", { kind: "audio", id });
  }

  async selectSubtitleTrack(id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    this.getTracks();

    if (id === null) {
      for (const track of this.subtitleTargets.values()) track.mode = "disabled";
      this.emit("track-changed", { kind: "subtitle", id: null });
      return;
    }

    const target = this.subtitleTargets.get(id);
    if (!target) return;
    // Exactly one track shows: two `showing` tracks render on top of each other,
    // which is the classic "double subtitles" bug.
    for (const track of this.subtitleTargets.values()) {
      track.mode = track === target ? "showing" : "disabled";
    }
    this.emit("track-changed", { kind: "subtitle", id });
  }

  async selectQuality(_id: string | null): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    // A no-op rather than a rejection, as the interface specifies: a caller that
    // always calls this after load should not have to branch on the engine.
  }

  // --- Capture and presentation --------------------------------------------

  async captureFrame(): Promise<Blob | undefined> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const outcome = await captureElementFrame(this.element, this.canvasFactory, this.imageType);
    if (outcome.ok) {
      this.captureFailure = undefined;
      return outcome.blob;
    }
    this.captureFailure = captureDiagnostics(outcome.reason);
    return undefined;
  }

  async enterFullscreen(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const request = this.element.requestFullscreen;
    // Bound, not passed by reference: a DOM method detached from its element
    // throws `Illegal invocation`, which would surface as "fullscreen is broken"
    // for a browser that supports it perfectly well.
    await this.performElementAction(
      request === undefined ? undefined : request.bind(this.element),
      "This player cannot show the video fullscreen.",
    );
  }

  async exitFullscreen(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    const doc = documentOrUndefined();
    // Fullscreen exit lives on the document in the DOM, not on the element that
    // requested it, and the document may not be there at all in an embedded
    // WebView — hence both checks rather than a call through `document`.
    await this.performElementAction(
      doc === undefined ? undefined : () => doc.exitFullscreen(),
      "This player cannot leave fullscreen.",
    );
  }

  async enterPictureInPicture(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    if (!this.supportsPictureInPicture()) {
      throw unsupportedOperation("Picture in picture is not available for this media.");
    }
    const request = this.element.requestPictureInPicture;
    // Bound for the same reason as `requestFullscreen` above.
    await this.performElementAction(
      request === undefined ? undefined : request.bind(this.element),
      "Picture in picture could not be started.",
    );
  }

  async exitPictureInPicture(): Promise<void> {
    throwIfDestroyed(this.destroyed, this.engineId);
    // The element's exit and the document's exit are different calls: a browser
    // implements one or the other, and the document is absent entirely in an
    // embedded WebView.
    const onElement = this.element.exitPictureInPicture;
    const doc = documentOrUndefined();
    await this.performElementAction(
      onElement !== undefined
        ? () => onElement.call(this.element)
        : doc === undefined
          ? undefined
          : () => doc.exitPictureInPicture(),
      "Picture in picture could not be closed.",
    );
  }

  // --- Subscription and teardown -------------------------------------------

  subscribe(listener: PlaybackListener): () => void {
    // Subscribing to a destroyed engine is not an error the caller can act on —
    // a React effect cleanup may run after the player is gone — so it yields a
    // working unsubscribe that does nothing, rather than throwing from a
    // synchronous API that cannot reject.
    if (this.destroyed) return () => {};
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  async destroy(): Promise<void> {
    // Idempotent, and callable from inside a listener: the flag is set before
    // anything observable happens, so a second call — or a listener calling back
    // in during the final emit below — returns immediately.
    if (this.destroyed) return;
    this.destroyed = true;

    this.detachListeners();
    this.releaseElement();
    this.revokeObjectUrl();

    // The machine has no "unloaded" event: `stop` keeps the source loaded and
    // `idle` is reachable only by stopping during `loading`. Since the element
    // has been released, `idle` is the only truthful state, so it is set
    // directly and announced with a slug of this engine's own making — a
    // listener that renders the transport should end up showing "nothing
    // loaded", not a pause button for media that is gone.
    const previous = this.state;
    this.state = IDLE_PLAYBACK;
    if (previous.status !== "idle") {
      this.emitter.emit("state-changed", {
        state: IDLE_PLAYBACK,
        previous,
        reason: "engine-destroyed",
      });
    }

    this.subscribers.clear();
    this.emitter.removeAllListeners();
  }

  // --- Hooks for the streaming engines -------------------------------------

  /**
   * How a resolved URL reaches the element.
   *
   * The one seam the streaming engines need to intercept: hls.js and dash.js
   * both own the element's `src` (they attach a `MediaSource`), so a URL is
   * handed to them instead. Everything else — URL resolution, object URLs,
   * options, the state machine — stays in this class.
   */
  protected applySource(url: string): void {
    this.element.src = url;
    // `load()` and not just the assignment: assigning the same URL again is a
    // retry of the same source, and without an explicit load the element treats
    // it as a no-op and the retry silently does nothing.
    this.element.load();
  }

  /** Whether this element can play HLS on its own. Used by the HLS fallback. */
  protected canPlayNatively(mimeTypes: readonly string[]): boolean {
    return canPlayNatively(this.element, mimeTypes);
  }

  /** Tracks as the engine currently understands them. */
  protected collectTracks(): MediaTracks {
    return this.trackOverride ?? this.probeBrowser().tracks;
  }

  /** What the element alone can report. Streaming engines merge this upward. */
  protected probeBrowser(): ProbeResult {
    const duration = this.element.duration;
    return probeFromBrowser(
      {
        duration,
        ...(this.element.videoWidth === undefined ? {} : { videoWidth: this.element.videoWidth }),
        ...(this.element.videoHeight === undefined
          ? {}
          : { videoHeight: this.element.videoHeight }),
        textTracks: snapshotTracks(this.element.textTracks),
        audioTracks: snapshotTracks(this.element.audioTracks),
        isLive: !Number.isFinite(duration),
      },
      this.sourceName(),
    );
  }

  /**
   * What to call the current media in a probe.
   *
   * The display name and not the location: a probe's title is shown to the user,
   * and a signed URL or a local path is not something to put on screen. Shared
   * with the streaming engines so that every engine names the same media the
   * same way.
   */
  protected sourceName(): string {
    return this.source?.displayName ?? "Untitled";
  }

  /**
   * Report an error the element cannot: a fatal manifest failure, a decoder the
   * library gave up on. Streaming engines call this from their library's error
   * event, which no media event carries.
   */
  protected reportError(error: MediaError): void {
    const event: PlaybackEvent =
      this.state.status === "loading" ? { type: "load-failed", error } : { type: "error", error };
    const transition = this.drive(event);
    if (transition.outcome === "applied") {
      this.emit("error", { error, retryable: isRetryable(error) });
    }
  }

  // --- State machine -------------------------------------------------------

  /**
   * Feed one event to the machine and announce the result.
   *
   * `state-changed` fires only when the state actually moved. An `ignored` or
   * `rejected` event leaves an identical state object, and re-announcing it
   * would make every listener re-render for a redundant `pause`.
   */
  protected drive(event: PlaybackEvent): PlaybackTransition {
    if (this.destroyed) {
      return { state: this.state, outcome: "rejected", reason: "engine-destroyed" };
    }
    const previous = this.state;
    const transition = reducePlayback(previous, event);
    this.state = transition.state;
    if (transition.state !== previous) {
      this.emitter.emit("state-changed", {
        state: transition.state,
        previous,
        reason: transition.reason,
      });
    }
    return transition;
  }

  /** Emit a player event, honouring the coalescing rule from `events.ts`. */
  protected emit<K extends PlayerEventName>(type: K, payload: PlayerEvents[K]): void {
    if (this.destroyed) return;
    if (isCoalesced(type)) {
      this.emitter.emitCoalesced(type, payload);
      return;
    }
    this.emitter.emit(type, payload);
  }

  // --- Element event handlers ----------------------------------------------

  private onLoadStart(): void {
    // The element has begun (re)acquiring a resource, which resets its media
    // pipeline — `durationchange` included. Forgetting the announced duration
    // here is what keeps an element-initiated reload (a `src` written behind the
    // engine's back, a network recovery) from reporting the new media's length
    // as a *change* to the old one, which would leave the timeline labelled with
    // the duration of something that is no longer loaded.
    this.announcedDuration = undefined;
  }

  private onLoadedMetadata(): void {
    const source = this.source;
    const transition = this.drive({ type: "loaded", duration: this.element.duration });
    if (source === undefined || transition.outcome !== "applied") return;

    const state = this.state;
    const duration = isLoaded(state) ? state.duration : LIVE_DURATION;
    this.announcedDuration = duration;
    this.emit("media-loaded", { source, duration, tracks: this.getTracks() });
    this.applyPendingStart();
    this.reconcileElementTransport();
  }

  private onDurationChange(): void {
    const duration = reportedDuration(this.element.duration);
    // Keep the state machine's duration in sync whenever the element resolves a
    // real finite duration after `loadedmetadata` (common on WebKitGTK/GStreamer,
    // MKV, WebM, and WMV where initial metadata reports 0/NaN/Infinity).
    if (isLoaded(this.state)) {
      this.drive({ type: "duration", duration: this.element.duration });
    }
    // Before the first announcement this is the metadata arriving, and
    // `media-loaded` is the event for that. Afterwards it is a real change — the
    // named case being a live stream that ends and becomes seekable.
    if (this.announcedDuration === undefined || duration === this.announcedDuration) return;
    this.announcedDuration = duration;
    this.emit("duration-changed", { duration });
  }

  private onCanPlay(): void {
    // `canplay` is readyState reaching HAVE_FUTURE_DATA, i.e. the stall is over.
    // Mapped to `buffered` rather than ignored because it is the only signal
    // that arrives when a stalled player can resume: waiting for `playing`
    // would leave the spinner up until decoding actually restarts.
    const transition = this.drive({ type: "buffered" });
    if (transition.outcome === "applied") {
      this.emit("buffered", { position: playbackPosition(transition.state) });
    }
  }

  private onPlay(): void {
    const transition = this.drive({ type: "play" });
    if (transition.outcome === "applied") {
      this.emit("play", { position: playbackPosition(transition.state) });
    }
  }

  private onPlaying(): void {
    this.drive({ type: "playing" });
  }

  private onPause(): void {
    const transition = this.drive({ type: "pause" });
    if (transition.outcome === "applied") {
      this.emit("pause", { position: playbackPosition(transition.state) });
    }
  }

  private onWaiting(): void {
    const transition = this.drive({ type: "buffering" });
    if (transition.outcome === "applied") {
      this.emit("buffering", { position: playbackPosition(transition.state) });
    }
    // `stalled` is deliberately not subscribed. It fires when the network goes
    // quiet while the buffer still has data, so playback continues; `waiting`
    // is the event that means playback actually stopped, and mapping both would
    // flash a spinner over video that is still running.
  }

  private onSeeking(): void {
    // `stop()`'s own rewind is not a seek as far as the machine is concerned:
    // it has already been told to return to the start, and letting the element's
    // echo drive a second transition would turn the `ready` state that `stop`
    // produces into `seeking` → `paused`.
    if (this.rewinding) return;

    const at = this.element.currentTime;
    // The element is the authority on where a seek is going: this fires for
    // engine-issued seeks and for ones the element makes on its own (a live
    // edge snap, the native controls), and the machine holds the target.
    const transition = this.drive({ type: "seek", to: at });
    if (transition.outcome === "applied" || transition.outcome === "ignored") {
      this.emit("seeking", { target: at, position: playbackPosition(transition.state) });
    }
  }

  private onSeeked(): void {
    if (this.rewinding) {
      // The element confirms the rewind; the machine is already at `ready`,
      // positioned at 0. The flag is cleared here rather than in `stop()`
      // because `seeked` arrives as a task, long after `stop()` has returned.
      this.rewinding = false;
      return;
    }

    const at = this.element.currentTime;
    const transition = this.drive({ type: "seeked", at });
    if (transition.outcome === "applied") {
      this.emit("seeked", { position: playbackPosition(transition.state) });
    }
    // Reconcile transport state with the real media element once the seek
    // settles so UI play/pause state never diverges from `element.paused`.
    if (this.state.status === "playing" && this.element.paused) {
      this.drive({ type: "paused" });
    } else if (this.state.status === "paused" && !this.element.paused) {
      this.drive({ type: "playing" });
    }
    this.applyPendingStart();
  }

  private onTimeUpdate(): void {
    const position = this.element.currentTime;
    const transition = this.drive({ type: "time", position });
    const state = transition.state;
    if (isLoaded(state)) {
      this.emit("time-update", { position: state.position, duration: state.duration });
    }
  }

  private onProgress(): void {
    this.emit("progress", { buffered: this.getBuffered() });
  }

  private onEnded(): void {
    const transition = this.drive({ type: "ended" });
    if (transition.outcome === "applied") {
      this.emit("ended", { source: this.source });
    }
  }

  private onError(): void {
    const error = classifyMediaElementError(this.element.error, this.describeSource());
    this.reportError(error);
  }

  private onRateChange(): void {
    this.emit("rate-changed", { rate: this.element.playbackRate });
  }

  private onVolumeChange(): void {
    this.emit("volume-changed", { volume: this.element.volume, muted: this.element.muted });
  }

  // --- Internals -----------------------------------------------------------

  /**
   * Resolve a playable URL or the bytes granted by a web file picker.
   * The caller owns object URL creation and revocation.
   */
  private async resolveUrl(source: MediaSource): Promise<string | Blob> {
    const resolved = resolveTarget(source);
    switch (resolved.kind) {
      case "url":
        return resolved.url;
      case "blob":
        return resolved.blob;
      case "memory":
        return new Blob(
          [blobPart(resolved.data)],
          resolved.mimeType ? { type: resolved.mimeType } : {},
        );
      case "file": {
        const url = await this.resolveLocalSource?.(resolved);
        if (url !== undefined) return url;
        throw unsupportedOperation(
          "Luma cannot open a local file path without the desktop app. Drag the file in, or open it in the desktop app.",
          { sourceKind: "file" },
        );
      }
      case "handle": {
        const url = await this.resolveLocalSource?.(resolved);
        if (url !== undefined) return url;
        try {
          return await resolved.handle.getFile();
        } catch (error) {
          if (error instanceof Error && error.name === "NotAllowedError") {
            throw new MediaError(
              "permission",
              "File access expired. Select this file again to allow playback.",
            );
          }
          throw error;
        }
      }
    }
  }

  /**
   * Turn a blob into a URL the element can fetch, revoking the previous one.
   *
   * An object URL pins its blob in memory for the lifetime of the document, so
   * leaking one per track change would keep every file the user opened alive.
   */
  private createObjectUrl(blob: Blob): string {
    this.revokeObjectUrl();
    const url = URL.createObjectURL(blob);
    this.objectUrl = url;
    return url;
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl === undefined) return;
    URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = undefined;
  }

  private applyLoadOptions(options: EngineLoadOptions): void {
    if (options.rate !== undefined)
      this.element.playbackRate = clampRate(options.rate, this.rateRange);
    if (options.volume !== undefined) this.element.volume = clampVolume(options.volume);
    if (options.muted !== undefined) this.element.muted = options.muted;

    const start = options.startPosition;
    if (start !== undefined && Number.isFinite(start) && start > 0) {
      // Try setting immediately (for ready elements and mocks) AND remember
      // `pendingStart` whenever `readyState < HAVE_METADATA (1)` so engines
      // like WebKitGTK/GStreamer that silently reset `currentTime` to 0 on
      // `loadedmetadata` still land on the resume position.
      if (this.element.readyState < 1) {
        this.pendingStart = start;
      }
      try {
        this.element.currentTime = start;
      } catch (error) {
        log.debug("the element refused an early start position; deferring it", {
          error: message(error),
        });
        this.pendingStart = start;
      }
    }

    if (options.autoplay === true) this.startAutoplay();
  }

  /**
   * Start playback without awaiting it.
   *
   * Deliberately not part of `load()`'s promise: the source loaded fine and a
   * refused autoplay does not unload it. The user can press play, which is what
   * the message says — so the refusal is reported on the event stream, where a
   * UI with no promise to catch can act on it, and never by rejecting a load
   * that succeeded.
   */
  private startAutoplay(): void {
    const generation = this.loadGeneration;
    this.element.play().catch((error: unknown) => {
      if (this.destroyed || generation !== this.loadGeneration) return;
      if (isAbortError(error)) {
        if (this.element.paused) this.drive({ type: "paused" });
        return;
      }
      const mediaError = classifyPlayRefusal(error, this.describeSource());
      this.drive({ type: "paused" });
      this.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
    });
  }

  private resumeAfterEndSeek(): void {
    const generation = this.loadGeneration;
    this.element.play().catch((error: unknown) => {
      if (this.destroyed || generation !== this.loadGeneration) return;
      if (this.element.paused) this.drive({ type: "paused" });
    });
  }

  /**
   * Replay the element's transport state once metadata has arrived.
   *
   * An element accepts `play()` long before it has metadata, so an autoplay
   * started by `load()` reports `play` and `playing` while the machine is still
   * `loading` — where both are rejected, because a source that has not loaded
   * cannot be playing. The element does not become wrong just because the
   * machine could not listen yet: without this, `load(url, { autoplay: true })`
   * would leave the machine showing `ready` over a video that is already
   * running, and the transport button would offer to play something already
   * playing.
   */
  private reconcileElementTransport(): void {
    if (this.element.paused) return;
    this.drive({ type: "playing" });
  }

  private applyPendingStart(): void {
    const start = this.pendingStart;
    if (start === undefined) return;
    this.pendingStart = undefined;
    if (!Number.isFinite(start) || start <= 0) return;
    if (Math.abs(this.element.currentTime - start) < 0.001) return;
    this.moveElementTo(start);
  }

  /**
   * Seek the element, keeping the machine informed for the case the element will
   * not report on its own.
   *
   * Setting `currentTime` is expected to produce a `seeking` event; when the
   * position is unchanged the element performs no seek and fires nothing, which
   * is correct — nothing happened.
   */
  private moveElementTo(time: number): void {
    // An engine-issued seek supersedes any rewind still in flight: whatever the
    // element reports from here on belongs to the seek the user asked for.
    this.rewinding = false;
    try {
      this.element.currentTime = time;
    } catch (error) {
      throw asMediaError(error, "This position could not be reached");
    }
  }

  /**
   * Why a seek on this stream is impossible, or `undefined` if it is possible.
   *
   * The element's own duration decides, not the machine's: a live stream that
   * has just ended reports a finite duration here before the machine has any
   * event that could tell it so, and refusing a seek that would now work would
   * be a bug the state machine cannot see.
   *
   * A live stream with a DVR window is seekable — that is what the window is for
   * — so the refusal is bounded by the element's seekable range rather than by
   * "is it live".
   */
  private liveSeekRefusal(time: number): MediaError | undefined {
    if (Number.isFinite(this.element.duration)) return undefined;
    if (rangesContain(this.element.seekable, time)) return undefined;
    return unsupportedOperation(
      "This is a live stream, and the part being asked for is not available to replay.",
      { live: true, requested: time },
    );
  }

  private rewindElement(): void {
    if (this.element.readyState <= HAVE_NOTHING) return;
    // Already at the start: the seek would change nothing for the user, and
    // skipping it keeps `stop()` from depending on a `seeked` event that a
    // position-unchanged assignment may not produce.
    if (!(this.element.currentTime > 0)) return;
    this.rewinding = true;
    try {
      this.element.currentTime = 0;
    } catch (error) {
      this.rewinding = false;
      log.debug("could not rewind the element", { error: message(error) });
    }
  }

  /** Pause, detach the source and abort the fetch. */
  private releaseElement(): void {
    try {
      this.element.pause();
      this.element.removeAttribute("src");
      // Without an explicit load the element keeps downloading a resource whose
      // `src` was removed, which on a long video means megabytes of wasted
      // traffic on every navigation away from the player.
      this.element.load();
    } catch (error) {
      // Nothing left to break: the listeners are off and the object URL is
      // revoked. Logged rather than thrown, because `destroy()` runs from React
      // unmount paths where a throw takes the tree down with it.
      log.debug("the media element did not release cleanly", { error: message(error) });
    }
  }

  private detachListeners(): void {
    for (const [type, handler] of this.handlers) {
      this.element.removeEventListener(type, handler);
    }
  }

  /** Refresh the id-to-live-track mapping selection needs. See `getTracks`. */
  private collectTracksWithTargets(): MediaTracks {
    const tracks = this.collectTracks();
    const text = this.element.textTracks;
    const audio = this.element.audioTracks;

    this.subtitleTargets.clear();
    this.audioTargets.clear();
    if (text) {
      for (const track of tracks.subtitle) {
        const live = text[track.index];
        if (live !== undefined) this.subtitleTargets.set(track.id, live);
      }
    }
    if (audio) {
      for (const track of tracks.audio) {
        const live = audio[track.index];
        if (live !== undefined) this.audioTargets.set(track.id, live);
      }
    }
    return tracks;
  }

  private supportsPictureInPicture(): boolean {
    if (this.element.disablePictureInPicture === true) return false;
    // Structural, not name-based: an `<audio>` element has no
    // `requestPictureInPicture` member at all, which is precisely the rule the
    // capabilities are expected to report.
    return typeof this.element.requestPictureInPicture === "function";
  }

  /**
   * Run an element method that may not exist, wrapping whatever it throws.
   *
   * Every one of these rejects with a DOM exception of its own invention
   * (`NotAllowedError` from a fullscreen gesture check, `InvalidStateError` from
   * a PiP conflict), and the engine's contract is that callers only ever see a
   * `MediaError`.
   */
  private async performElementAction(
    action: (() => Promise<unknown>) | undefined,
    description: string,
  ): Promise<void> {
    if (typeof action !== "function") throw unsupportedOperation(description);
    try {
      await action();
    } catch (error) {
      throw asMediaError(error, description);
    }
  }

  /**
   * A `source` field for an error: a URL, or the name the user was shown.
   *
   * Protected because the streaming engines classify their own failures — a
   * manifest that never loaded produces no element event — and `source` is the
   * field that tells a user which of two open streams went wrong.
   */
  protected describeSource(): string | undefined {
    const source = this.source;
    if (source === undefined) return undefined;
    // A local file's path is user data; remote URLs are stripped of userinfo,
    // query strings and hashes so signed tokens never leak into error UIs.
    return isRemoteSource(source) ? redactUrlForError(sourceLocation(source)) : source.displayName;
  }

  private reportListenerFailure(error: unknown, event: string): void {
    log.warn("a playback listener threw", { event, error: message(error) });
  }
}

// --- Module helpers --------------------------------------------------------

/**
 * A copy of an in-memory source as something a `Blob` accepts.
 *
 * `Uint8Array<ArrayBufferLike>` is not a `BlobPart`: its backing buffer may be a
 * `SharedArrayBuffer`, which `Blob` refuses. Copying into a fresh `ArrayBuffer`
 * satisfies the type and, more usefully, decouples the blob from a buffer the
 * producer may still be writing into — a decoded PCM buffer is a normal
 * `MemorySource`, and a blob that shares its storage would play whatever was
 * written after the load.
 */
function blobPart(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof Uint8Array) {
    const copy = new ArrayBuffer(data.byteLength);
    new Uint8Array(copy).set(data);
    return copy;
  }
  return data;
}

/**
 * The player's duration for a value an element reported.
 *
 * The same rule `reducePlayback` applies when it accepts `loaded`. It is
 * restated because the machine does not export it and `duration-changed` has to
 * carry the new value before any state exists to read it from; the state remains
 * the authority wherever it has one.
 */
function reportedDuration(value: number): number {
  if (value === LIVE_DURATION) return LIVE_DURATION;
  return Number.isFinite(value) && value > 0 ? value : LIVE_DURATION;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/**
 * Classify a rejected `play()`.
 *
 * `NotAllowedError` is the autoplay policy, and it is `permission` rather than
 * `unknown` on purpose: the error taxonomy's own description of `permission` is
 * "the runtime refused access", which is exactly what a policy block is, and
 * `retryable: false` is right because calling `play()` again without a user
 * gesture fails identically. The message is written to be shown, because this is
 * the case where the user pressed play and nothing happened.
 */
function classifyPlayRefusal(error: unknown, source: string | undefined): MediaError {
  const name =
    typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;

  if (name === "NotAllowedError") {
    return new MediaError(
      "permission",
      "The browser blocked playback until you interact with the page. Press play to start.",
      { cause: error, retryable: false, source, details: { reason: "autoplay" } },
    );
  }
  if (name === "NotSupportedError") {
    return unsupportedFormatError("This media cannot be played in this browser.", {
      reason: "play",
    });
  }
  return asMediaError(error, "Playback could not be started");
}

/** Wrap anything thrown into the package's one error type, preserving one. */
function asMediaError(error: unknown, description: string): MediaError {
  if (isMediaError(error)) return error;
  if (error instanceof Error && error.message !== "") {
    return toMediaError(error, "unknown", description);
  }
  return unsupportedOperation(description);
}

/** Strip userinfo, query strings and fragments from a URL before surfacing it in an error. */
export function redactUrlForError(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const withoutQuery = raw.split(/[?#]/)[0] ?? raw;
    return withoutQuery.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, "$1");
  }
}

/** A short string for a log field. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
