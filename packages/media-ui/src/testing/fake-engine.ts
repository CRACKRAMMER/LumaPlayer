/**
 * A `PlaybackEngine` for testing the UI against.
 *
 * Written from the interface, not from `player-core`'s own test double, and
 * deliberately not imported from there: this package tests the *UI*, and the
 * moment its tests depend on another package's fake, a change to that fake
 * becomes a change to what this package's tests mean.
 *
 * ## What makes it a fake rather than a mock
 *
 * It runs the real state machine. `reducePlayback` is a public export of a
 * frozen package, it is pure, and it is what the web engine drives — so the
 * states these tests assert against are the states a browser produces, not a
 * script that agrees with the test. A fake that hand-rolled `{status: "playing"}`
 * would pass every test here while the real machine rejected the transition.
 *
 * What it does not do is decode. There is no element, no clock and no network;
 * position advances only when a test calls `tick`, which is the point — a UI
 * test that depended on real time would be a test that fails on a loaded CI box.
 *
 * ## The three modes a seek can be in
 *
 * The timeline's whole design rests on what happens between "the user released
 * the handle" and "the player confirmed the position", and that window cannot be
 * observed if seeks are instantaneous:
 *
 *  - `"auto"` — `seek` enters `seeking` and completes inside the call, which is
 *    what a test about something else wants. Real engines are one task slower
 *    than this; the difference is not one any of those tests can see.
 *  - `"deferred"` — `seek` records the target and tells the machine nothing.
 *    This is the window `WebPlaybackEngine` really has: it assigns
 *    `element.currentTime` and waits for the element's `seeking` event, so for a
 *    frame the state still says "playing, at the old position". `beginSeek()`
 *    and `finishSeek()` then walk it forward one step at a time.
 */

import {
  EMPTY_TRACKS,
  MediaError,
  memorySource,
  type MediaSource,
  type MediaTracks,
} from "@luma/media-core";
import {
  IDLE_PLAYBACK,
  captureDiagnostics,
  clampRate,
  clampVolume,
  destroyedError,
  playerEvent,
  reducePlayback,
  type BufferedRange,
  type CaptureDiagnostics,
  type CaptureFailureReason,
  type EngineCapabilities,
  type EngineLoadOptions,
  type EngineQuality,
  type PlaybackEngine,
  type PlaybackEvent,
  type PlaybackListener,
  type PlaybackState,
  type PlayerEventName,
  type PlayerEvents,
} from "@luma/player-core";

/** The capabilities a web-like engine reports, overridable per test. */
export const DEFAULT_CAPABILITIES: EngineCapabilities = {
  id: "fake",
  frameStep: "supported",
  frameAccurate: "unknown",
  screenshot: "supported",
  pictureInPicture: "supported",
  fullscreen: "supported",
  audioTrackSelection: "supported",
  subtitleTrackSelection: "supported",
  qualitySelection: "supported",
  rateRange: { min: 0.25, max: 4 },
  localFileAccess: "supported",
};

export type SeekMode = "auto" | "deferred";

export interface FakeEngineOptions {
  readonly capabilities?: Partial<EngineCapabilities>;
  /** Frame rate for `stepFrames`. Unknown — and so a refusal — when omitted. */
  readonly frameRate?: number;
  /** What `captureFrame` produces. Defaults to a one-byte blob. */
  readonly capture?: "image" | "refused";
  readonly captureFailure?: CaptureFailureReason;
  readonly seekMode?: SeekMode;
}

export class FakeEngine implements PlaybackEngine {
  readonly capabilities: EngineCapabilities;

  private state: PlaybackState = IDLE_PLAYBACK;
  private readonly listeners = new Set<PlaybackListener>();
  private destroyed = false;

  private currentTracks: MediaTracks = EMPTY_TRACKS;
  private bufferedRanges: readonly BufferedRange[] = [];
  private qualities: readonly EngineQuality[] = [];
  private captureFailure: CaptureDiagnostics | undefined;

  private volume = 1;
  private muted = false;
  private rate = 1;
  private duration = 0;

  /** The frame rate `stepFrames` needs, or `undefined` for a refusal. */
  readonly frameRate: number | undefined;
  /**
   * Whether `captureFrame` produces an image or the documented refusal.
   *
   * Mutable, like `seekMode`: a test about what the UI does when a capture
   * starts working has to be able to change the engine's mind between two
   * presses of the same button.
   */
  captureKind: "image" | "refused";
  private readonly captureFailureReason: CaptureFailureReason;
  seekMode: SeekMode;

  // --- Observations, for assertions ---------------------------------------

  /** Every position passed to `seek`, in order, including refused ones. */
  readonly seeks: number[] = [];
  readonly calls: {
    play: number;
    pause: number;
    stop: number;
    stepFrames: number;
    setVolume: number;
    setMuted: number;
    setRate: number;
    enterFullscreen: number;
    exitFullscreen: number;
    enterPictureInPicture: number;
    exitPictureInPicture: number;
    captureFrame: number;
    selectQuality: number;
  } = {
    play: 0,
    pause: 0,
    stop: 0,
    stepFrames: 0,
    setVolume: 0,
    setMuted: 0,
    setRate: 0,
    enterFullscreen: 0,
    exitFullscreen: 0,
    enterPictureInPicture: 0,
    exitPictureInPicture: 0,
    captureFrame: 0,
    selectQuality: 0,
  };

  private seekQueue: number[] = [];

  constructor(options: FakeEngineOptions = {}) {
    this.capabilities = { ...DEFAULT_CAPABILITIES, ...options.capabilities };
    this.frameRate = options.frameRate;
    this.captureKind = options.capture ?? "image";
    this.captureFailureReason = options.captureFailure ?? "cross-origin";
    this.seekMode = options.seekMode ?? "auto";
  }

  // --- The interface -------------------------------------------------------

  getCapabilities(): EngineCapabilities {
    return this.capabilities;
  }

  getState(): PlaybackState {
    return this.state;
  }

  getTracks(): MediaTracks {
    return this.currentTracks;
  }

  getBuffered(): readonly BufferedRange[] {
    return this.bufferedRanges;
  }

  async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    this.assertAlive();
    this.loadedSource = source;
    this.drive({ type: "load", source });
    this.emit("source-changed", { source });

    // The controller passes the position to start at, which is where a resume
    // lands. Recorded before metadata because there is no seekable range yet —
    // `finishLoad` applies it, exactly as the web engine does.
    if (options.startPosition !== undefined && options.startPosition > 0) {
      this.pendingStart = options.startPosition;
    }

    // A real engine resolves `load` once the element has accepted the source,
    // which is before metadata. Tests that want the loaded state either let
    // `autoLoad` finish it or call `finishLoad` themselves.
    if (this.autoLoad) this.finishLoad(this.loadDuration ?? this.duration ?? 300);

    if (options.autoplay === true) this.pendingAutoplay = true;
    if (this.pendingAutoplay && this.state.status === "ready") {
      this.pendingAutoplay = false;
      this.drive({ type: "play" });
      this.emit("play", { position: positionOf(this.state) });
    }
  }

  async play(): Promise<void> {
    this.assertAlive();
    this.calls.play += 1;
    this.drive({ type: "play" });
    this.emit("play", { position: positionOf(this.state) });
  }

  async pause(): Promise<void> {
    this.assertAlive();
    this.calls.pause += 1;
    this.drive({ type: "pause" });
    this.emit("pause", { position: positionOf(this.state) });
  }

  async stop(): Promise<void> {
    this.assertAlive();
    this.calls.stop += 1;
    this.drive({ type: "stop" });
  }

  async seek(time: number): Promise<void> {
    this.assertAlive();
    this.seeks.push(time);

    if (this.state.status === "idle" || this.state.status === "error") {
      // The same refusal `WebPlaybackEngine` makes, with the same kind and the
      // same details: a fake that refused differently would let the UI pass a
      // test against a contract no real engine keeps.
      throw new MediaError("unknown", "There is nothing loaded to seek in.", {
        retryable: false,
        details: { status: this.state.status },
      });
    }
    if (this.state.status === "loading") {
      this.pendingStart = time;
      return;
    }

    this.seekQueue.push(time);
    // In `deferred` mode the element has been told and has not answered: the
    // state machine is not moved here on purpose, because in a browser it is not
    // moved until the element reports.
    if (this.seekMode === "deferred") return;

    this.beginSeek();
    this.finishSeek();
  }

  async stepFrames(count: number): Promise<void> {
    this.assertAlive();
    this.calls.stepFrames += 1;
    if (this.frameRate === undefined || !(this.frameRate > 0)) {
      throw new MediaError("unsupported-format", "This video's frame rate is not known.", {
        details: { frames: count },
      });
    }
    await this.seek(positionOf(this.state) + count / this.frameRate);
  }

  async setVolume(volume: number): Promise<void> {
    this.assertAlive();
    this.calls.setVolume += 1;
    this.volume = clampVolume(volume);
    this.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async setMuted(muted: boolean): Promise<void> {
    this.assertAlive();
    this.calls.setMuted += 1;
    this.muted = muted;
    this.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async setRate(rate: number): Promise<void> {
    this.assertAlive();
    this.calls.setRate += 1;
    this.rate = clampRate(rate, this.capabilities.rateRange);
    this.emit("rate-changed", { rate: this.rate });
  }

  async selectAudioTrack(id: string): Promise<void> {
    this.assertAlive();
    this.emit("track-changed", { kind: "audio", id });
  }

  async selectSubtitleTrack(id: string | null): Promise<void> {
    this.assertAlive();
    this.emit("track-changed", { kind: "subtitle", id });
  }

  async selectQuality(id: string | null): Promise<void> {
    this.assertAlive();
    this.calls.selectQuality += 1;
    this.qualityId = id;
  }

  getQualities(): readonly EngineQuality[] {
    return this.qualities;
  }

  async captureFrame(): Promise<Blob | undefined> {
    this.assertAlive();
    this.calls.captureFrame += 1;
    if (this.captureKind === "refused") {
      this.captureFailure = captureDiagnostics(this.captureFailureReason);
      return undefined;
    }
    this.captureFailure = undefined;
    return new Blob(["fake"], { type: "image/png" });
  }

  describeCaptureFailure(): CaptureDiagnostics | undefined {
    return this.captureFailure;
  }

  async enterFullscreen(): Promise<void> {
    this.assertAlive();
    this.calls.enterFullscreen += 1;
  }

  async exitFullscreen(): Promise<void> {
    this.assertAlive();
    this.calls.exitFullscreen += 1;
  }

  async enterPictureInPicture(): Promise<void> {
    this.assertAlive();
    this.calls.enterPictureInPicture += 1;
  }

  async exitPictureInPicture(): Promise<void> {
    this.assertAlive();
    this.calls.exitPictureInPicture += 1;
  }

  subscribe(listener: PlaybackListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.listeners.clear();
  }

  // --- Test controls -------------------------------------------------------

  /** Whether `load` walks all the way to `ready` on its own. Defaults to true. */
  autoLoad = true;
  /** The duration `autoLoad` gives the media. */
  loadDuration: number | undefined;

  private loadedSource: MediaSource | undefined;
  private pendingAutoplay = false;
  private pendingStart: number | undefined;
  private qualityId: string | null = null;

  /** The source most recently passed to `load`. */
  get source(): MediaSource | undefined {
    return this.loadedSource;
  }

  get volumeValue(): number {
    return this.volume;
  }

  get mutedValue(): boolean {
    return this.muted;
  }

  /** Metadata arrived. The browser's `loadedmetadata`. */
  finishLoad(duration: number): void {
    this.duration = duration;
    this.drive({ type: "loaded", duration });
    this.emit("media-loaded", {
      source: this.loadedSource ?? testSource(),
      duration,
      tracks: this.currentTracks,
    });

    if (this.pendingStart !== undefined) {
      const start = this.pendingStart;
      this.pendingStart = undefined;
      this.seekQueue.push(start);
      if (this.seekMode === "auto") {
        this.beginSeek();
        this.finishSeek();
      }
    }
  }

  /** The element began the next queued seek. */
  beginSeek(): void {
    const target = this.seekQueue.shift();
    if (target === undefined) return;
    const before = this.state;
    this.drive({ type: "seek", to: target });
    if (this.state !== before) {
      this.emit("seeking", { target, position: positionOf(before) });
    }
  }

  /**
   * The element arrived.
   *
   * `landed` defaults to the seek's target; a test can pass a different value to
   * model the keyframe snapping every real seek does.
   */
  finishSeek(landed?: number): void {
    const at = landed ?? this.seekTarget();
    this.drive({ type: "seeked", at });
    this.emit("seeked", { position: positionOf(this.state) });
  }

  /** A `timeupdate`: playback advanced. */
  tick(position: number): void {
    this.drive({ type: "time", position });
    this.emit("time-update", { position, duration: this.duration });
  }

  /** Buffered spans changed. */
  setBuffered(ranges: readonly BufferedRange[]): void {
    this.bufferedRanges = ranges;
    this.emit("progress", { buffered: ranges });
  }

  /** The probe's track list arrived. */
  setTracks(tracks: MediaTracks): void {
    this.currentTracks = tracks;
    this.emit("track-changed", { kind: "audio", id: null });
  }

  setQualities(qualities: readonly EngineQuality[]): void {
    this.qualities = qualities;
  }

  /** Playback stalled. */
  stall(): void {
    this.drive({ type: "buffering" });
    this.emit("buffering", { position: positionOf(this.state) });
  }

  /** The buffer filled. */
  refill(): void {
    this.drive({ type: "buffered" });
    this.emit("buffered", { position: positionOf(this.state) });
  }

  /** The media reached its end. */
  endOfMedia(): void {
    this.drive({ type: "ended" });
    this.emit("ended", { source: this.loadedSource });
  }

  /** The element paused on its own — an autoplay refusal, a device change. */
  reportPaused(): void {
    this.drive({ type: "paused" });
    this.emit("pause", { position: positionOf(this.state) });
  }

  /** The element reports playback began, after the fact. */
  reportPlaying(): void {
    this.drive({ type: "playing" });
    this.emit("play", { position: positionOf(this.state) });
  }

  /** A failure. */
  failWith(error: MediaError): void {
    this.drive({ type: "error", error });
    this.emit("error", { error, retryable: error.retryable });
  }

  /** How many seeks the element has been asked for and not yet completed. */
  get pendingSeeks(): number {
    return this.seekQueue.length;
  }

  private seekTarget(): number {
    return "target" in this.state ? this.state.target : positionOf(this.state);
  }

  // --- Internals -----------------------------------------------------------

  /**
   * Feed an event to the real machine and report the transition.
   *
   * Written once, for the same reason the web engine writes it once: an engine
   * that emitted `state-changed` from some call sites and not others would leave
   * the UI rendering a state the machine had already left.
   */
  private drive(event: PlaybackEvent): void {
    const previous = this.state;
    const transition = reducePlayback(previous, event);
    this.state = transition.state;
    if (transition.state === previous) return;
    this.emit("state-changed", {
      state: transition.state,
      previous,
      reason: transition.reason,
    });
  }

  private emit<K extends PlayerEventName>(type: K, payload: PlayerEvents[K]): void {
    const event = playerEvent(type, payload);
    for (const listener of [...this.listeners]) listener(event);
  }

  private assertAlive(): void {
    if (this.destroyed) throw destroyedError(this.capabilities.id);
  }
}

function positionOf(state: PlaybackState): number {
  return "position" in state ? state.position : 0;
}

/** A source for the tests that do not care which one. */
export function testSource(name = "fixture.mp4"): MediaSource {
  return memorySource(new Uint8Array([0, 1, 2, 3]), {
    origin: "picker",
    displayName: name,
  });
}
