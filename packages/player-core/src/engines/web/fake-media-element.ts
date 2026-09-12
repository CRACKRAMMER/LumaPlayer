/**
 * A media element that exists only in memory, so the engines can be exercised
 * in Node.
 *
 * ## Why this is a real double and not a mock library's
 *
 * The engines' whole job is to translate element events into state-machine
 * transitions. A mock that asserts *"`addEventListener("waiting")` was called"*
 * tests the call, not the translation, and would pass with every handler wired
 * to the wrong event. This double is therefore built from the other end: it has
 * the behaviour of a media element (setting `currentTime` starts a seek, calling
 * `play()` begins playback, setting `volume` fires `volumechange`), and the
 * tests drive *it* — so the assertions are about the state the player ends up
 * in, which is the only thing a user can observe.
 *
 * The three asynchronous behaviours are deliberately asynchronous here too,
 * because they are the ones that hide ordering bugs:
 *
 *  - `seeked` arrives on a microtask, not during the assignment, so a caller
 *    cannot observe a settled seek before its own `seek()` promise resolves.
 *  - `play()` resolves on a microtask, like the real promise does.
 *  - `time-update` and `progress` are emitted coalesced by the engine, so a test
 *    that asserts on them must let the microtask queue drain — see `settle`.
 *
 * ## Why it lives beside the engine
 *
 * The package's `exports` map names exact subpaths, so this module is reachable
 * from the package's own tests and from nothing else. It is not re-exported by
 * `engines/web/index.ts` and no consumer of `@luma/player-core` can import it —
 * which is what keeps a test double out of the public surface while still
 * letting the HLS and DASH suites reuse the same element.
 */

import { HAVE_ENOUGH_DATA, HAVE_METADATA, HAVE_NOTHING } from "./element";
import type {
  AudioTrackLike,
  HTMLCanvasElementLike,
  HTMLMediaElementLike,
  MediaErrorLike,
  MediaElementListener,
  TextTrackLike,
  TimeRangesLike,
  TrackListLike,
} from "./element";

/**
 * Let everything queued behind a media operation run.
 *
 * A macrotask rather than `await Promise.resolve()`: the engine's coalesced
 * events and the double's deferred `seeked` are separate microtasks, and one
 * `await` only guarantees that *one* of them has run. A timer cannot fire until
 * the microtask queue is empty, so this is the whole queue, every time.
 */
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** `TimeRanges`, built from plain spans. */
export function timeRanges(
  spans: readonly { readonly start: number; readonly end: number }[],
): TimeRangesLike {
  return {
    length: spans.length,
    start: (index: number) => spans[index]?.start ?? Number.NaN,
    end: (index: number) => spans[index]?.end ?? Number.NaN,
  };
}

const EMPTY_RANGES: TimeRangesLike = timeRanges([]);

/**
 * A track list, rebuilt on every read.
 *
 * Rebuilt rather than mutated so that the engine cannot accidentally hold a live
 * list across a change — which is the bug `snapshotTracks` exists to prevent,
 * and a double that handed out one stable object would hide it.
 */
export function trackList<T>(items: readonly T[]): TrackListLike<T> {
  const list = { length: items.length } as { length: number } & Record<number, T | undefined>;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item !== undefined) list[index] = item;
  }
  return list;
}

/** The `MediaError` an element reports on failure: a code and nothing more. */
export function mediaElementError(code: number, message?: string): MediaErrorLike {
  return message === undefined ? { code } : { code, message };
}

/**
 * The refusal an autoplay policy produces.
 *
 * A plain object rather than `new DOMException(...)`: the engine reads `name`,
 * which is what the specification fixes and what survives crossing a realm
 * boundary. Using the real class here would test the runtime's `DOMException`,
 * not the engine.
 */
export function notAllowedError(message = "play() failed because the user did not interact"): {
  name: string;
  message: string;
} {
  return { name: "NotAllowedError", message };
}

/** The error a media element raises for an operation it is not ready for. */
export function invalidStateError(message: string): Error {
  return Object.assign(new Error(message), { name: "InvalidStateError" });
}

/** The error a canvas throws when its pixels are cross-origin. */
export function securityError(
  message = "The canvas has been tainted by cross-origin data",
): unknown {
  return typeof DOMException === "function"
    ? new DOMException(message, "SecurityError")
    : { name: "SecurityError", message };
}

// --- Track doubles ---------------------------------------------------------

export function textTrack(init: {
  id?: string;
  kind?: string;
  label?: string;
  language?: string;
  mode?: string;
}): TextTrackLike {
  return {
    ...(init.id === undefined ? {} : { id: init.id }),
    ...(init.kind === undefined ? {} : { kind: init.kind }),
    ...(init.label === undefined ? {} : { label: init.label }),
    ...(init.language === undefined ? {} : { language: init.language }),
    mode: init.mode ?? "disabled",
  };
}

export function audioTrack(init: {
  id?: string;
  label?: string;
  language?: string;
  enabled?: boolean;
}): AudioTrackLike {
  return {
    ...(init.id === undefined ? {} : { id: init.id }),
    ...(init.label === undefined ? {} : { label: init.label }),
    ...(init.language === undefined ? {} : { language: init.language }),
    enabled: init.enabled ?? false,
  };
}

// --- Element ---------------------------------------------------------------

export interface FakeElementOptions {
  /**
   * Types `canPlayType` answers for.
   *
   * Empty by default, i.e. a Chrome-like element that plays no manifest format
   * natively. Setting `["application/vnd.apple.mpegurl"]` models Safari, which
   * is the whole point of the HLS engine's fallback branch.
   */
  readonly playableTypes?: readonly string[];
  readonly textTracks?: readonly TextTrackLike[];
  readonly audioTracks?: readonly AudioTrackLike[];
  /** Rejection for `play()`, e.g. `notAllowedError()`. Unset means it succeeds. */
  readonly playRejection?: unknown;
}

/**
 * The parts of a media element every engine uses.
 *
 * Deliberately *not* declared as `implements HTMLMediaElementLike`: the
 * video-only members (`videoWidth`, picture-in-picture) belong on the subclass,
 * because their absence on an audio element is load-bearing — it is exactly how
 * the engine decides there is no screenshot to take and no PiP to enter.
 */
export class FakeMediaElement {
  /** Every listener registered, by event type. */
  private readonly listeners = new Map<string, Set<MediaElementListener>>();
  /** Every event dispatched, in order. Lets a test assert on ordering. */
  readonly dispatched: string[] = [];
  /** Counts `load()` calls: a real element restarts fetching on each one. */
  loadCalls = 0;
  readonly removedAttributes: string[] = [];

  src = "";
  duration = Number.NaN;
  paused = true;
  ended = false;
  readyState = 0;
  error: MediaErrorLike | null = null;
  crossOrigin: string | null = null;
  buffered: TimeRangesLike = EMPTY_RANGES;
  seekable: TimeRangesLike = EMPTY_RANGES;

  /**
   * The audio track list.
   *
   * Absent unless the test supplies one — which models the browser that matters
   * here: Chromium exposes no `audioTracks` on a media element at all, and the
   * engine's capability answer for that case is `"unknown"`, not
   * `"unsupported"`. Safari and Firefox do expose it, and a test that wants
   * them passes a list.
   */
  audioTracks: TrackListLike<AudioTrackLike> | undefined = undefined;

  playRejection: unknown = undefined;
  requestFullscreenResult: "resolve" | "reject" = "resolve";
  /** Whether writing a position before metadata throws, as some engines do. */
  refuseEarlySeek = false;

  private time = 0;
  private text = [] as TextTrackLike[];
  private audio = [] as AudioTrackLike[];
  private rate = 1;
  private level = 1;
  private silent = false;
  private readonly playable: readonly string[];

  constructor(options: FakeElementOptions = {}) {
    this.playable = options.playableTypes ?? [];
    this.text = [...(options.textTracks ?? [])];
    this.audio = [...(options.audioTracks ?? [])];
    this.playRejection = options.playRejection;
    if (options.audioTracks !== undefined) this.audioTracks = trackList(this.audio);
  }

  // --- The DOM surface the engine uses ---

  /**
   * The playback position.
   *
   * Assigning is a seek, so it fires `seeking` at once and `seeked` on a
   * microtask — the order a real element produces, and the reason a caller
   * cannot observe a settled seek before its own promise resolves.
   *
   * A same-value assignment fires nothing, which is a deliberate divergence: the
   * engine advances the position by assigning during `timeupdate` handling (see
   * `emitTimeUpdate`), and a double that treated every position write as a seek
   * would make it impossible to move a test's position without also starting a
   * seek the test did not ask for.
   */
  get currentTime(): number {
    return this.time;
  }

  set currentTime(next: number) {
    if (this.refuseEarlySeek && this.readyState <= HAVE_NOTHING) {
      // What Chrome used to raise, and what some WebViews still raise, for a
      // position written before the element knows anything about the media. A
      // resume position that hits this must be kept, not dropped.
      throw invalidStateError("Failed to set the 'currentTime' property");
    }
    if (next === this.time) return;
    this.time = next;
    this.fire("seeking");
    queueMicrotask(() => {
      this.fire("seeked");
    });
  }

  /**
   * The playback rate.
   *
   * Assigning fires `ratechange` on change — the engine reports what the element
   * says, never what it asked for, so a double that swallowed the event would
   * make `setRate` untestable.
   */
  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(next: number) {
    if (next === this.rate) return;
    this.rate = next;
    this.fire("ratechange");
  }

  get volume(): number {
    return this.level;
  }

  set volume(next: number) {
    if (next === this.level) return;
    this.level = next;
    this.fire("volumechange");
  }

  get muted(): boolean {
    return this.silent;
  }

  set muted(next: boolean) {
    if (next === this.silent) return;
    this.silent = next;
    this.fire("volumechange");
  }

  /** Text tracks are always present: every browser implements `<track>`. */
  get textTracks(): TrackListLike<TextTrackLike> {
    return trackList(this.text);
  }

  addEventListener(type: string, listener: MediaElementListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: MediaElementListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** How many listeners remain for an event. Used to assert teardown. */
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  /** Total listeners across every event, for "destroy removed all of them". */
  get totalListeners(): number {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  play(): Promise<void> {
    if (this.playRejection !== undefined) return Promise.reject(this.playRejection);
    this.paused = false;
    this.ended = false;
    // Both events, in the order a real element fires them: `play` when the
    // request is accepted, `playing` when frames start. An engine that mapped
    // only one of them would show a paused transport for a playing video.
    this.fire("play");
    this.fire("playing");
    return Promise.resolve();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.fire("pause");
  }

  load(): void {
    this.loadCalls += 1;
    this.fire("loadstart");
  }

  canPlayType(type: string): string {
    return this.playable.includes(type) ? "probably" : "";
  }

  removeAttribute(name: string): void {
    this.removedAttributes.push(name);
    if (name === "src") this.src = "";
  }

  requestFullscreen(): Promise<void> {
    return this.requestFullscreenResult === "resolve"
      ? Promise.resolve()
      : Promise.reject(new Error("fullscreen was refused"));
  }

  // --- Test control ---

  /** Dispatch an event to the listeners registered for it. */
  fire(type: string): void {
    this.dispatched.push(type);
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) listener();
  }

  /** Set the buffered spans, as a download would. */
  setBuffered(spans: readonly { readonly start: number; readonly end: number }[]): void {
    this.buffered = timeRanges(spans);
  }

  /** Set the seekable spans. A live stream with a DVR window has some. */
  setSeekable(spans: readonly { readonly start: number; readonly end: number }[]): void {
    this.seekable = timeRanges(spans);
  }

  setTextTracks(tracks: readonly TextTrackLike[]): void {
    this.text = [...tracks];
  }

  setAudioTracks(tracks: readonly AudioTrackLike[]): void {
    this.audio = [...tracks];
    this.audioTracks = trackList(this.audio);
  }

  /** The live track object an id was mapped to, for selection assertions. */
  textTrackAt(index: number): TextTrackLike | undefined {
    return this.text[index];
  }

  audioTrackAt(index: number): AudioTrackLike | undefined {
    return this.audio[index];
  }

  /** Metadata arrived: the element is loaded enough to know its shape. */
  emitMetadata(init: { duration?: number; width?: number; height?: number } = {}): void {
    if (init.duration !== undefined) this.duration = init.duration;
    if (init.width !== undefined) this.setVideoSize(init.width, init.height ?? 0);
    this.readyState = HAVE_METADATA;
    this.fire("durationchange");
    this.fire("loadedmetadata");
  }

  /** Enough data to play: the element leaves a stall. */
  emitCanPlay(): void {
    this.readyState = HAVE_ENOUGH_DATA;
    this.fire("canplay");
  }

  /** The element ran out of data mid-playback. */
  emitWaiting(): void {
    this.fire("waiting");
  }

  /** The position advanced without a seek, as playback does. */
  emitTimeUpdate(position: number): void {
    this.time = position;
    this.fire("timeupdate");
  }

  /** The element failed. Set `error` first for a classified failure. */
  emitError(error?: MediaErrorLike): void {
    if (error !== undefined) this.error = error;
    this.fire("error");
  }

  emitEnded(): void {
    this.paused = true;
    this.ended = true;
    this.fire("ended");
  }

  /** Overridden by the video subclass, so an audio double has no pixel size. */
  protected setVideoSize(_width: number, _height: number): void {
    // An audio element has no intrinsic size to set. Nothing to do.
  }

  /**
   * Move the position without seeking, for building a state by hand.
   *
   * Used by the tests that need a loaded player at a position *before* asserting
   * on a command — a `seek` tested from `ready` at 0 exercises a different path
   * than one tested mid-playback. Assigning `currentTime` would be a seek and
   * would drive the machine, which is the opposite of what a setup helper should
   * do.
   */
  place(position: number): void {
    this.time = position;
  }
}

/**
 * A `<video>`: everything the base has, plus the video-only members.
 *
 * The base class exists so that "has video" is a *structural* difference rather
 * than a flag. `captureFrame` and the picture-in-picture capability both branch
 * on the absence of these members, and a boolean would let a test set a state
 * the platform cannot produce.
 */
export class FakeVideoElement extends FakeMediaElement implements HTMLMediaElementLike {
  videoWidth: number | undefined = undefined;
  videoHeight: number | undefined = undefined;
  disablePictureInPicture = false;
  pictureInPictureResult: "resolve" | "reject" = "resolve";
  pictureInPictureCalls = 0;
  exitPictureInPictureCalls = 0;

  constructor(options: FakeElementOptions = {}) {
    super(options);
    // A video element is not usable until it knows its size, which is what
    // `videoWidth` being present means to the engine.
    this.videoWidth = 0;
    this.videoHeight = 0;
  }

  requestPictureInPicture(): Promise<unknown> {
    this.pictureInPictureCalls += 1;
    return this.pictureInPictureResult === "resolve"
      ? Promise.resolve({})
      : Promise.reject(new Error("picture in picture was refused"));
  }

  exitPictureInPicture(): Promise<void> {
    this.exitPictureInPictureCalls += 1;
    return Promise.resolve();
  }

  protected override setVideoSize(width: number, height: number): void {
    this.videoWidth = width;
    this.videoHeight = height;
  }
}

/** Build a video element. The common case. */
export function fakeVideoElement(options: FakeElementOptions = {}): FakeVideoElement {
  return new FakeVideoElement(options);
}

/** Build an audio element, which has no pixel size and no picture-in-picture. */
export function fakeAudioElement(options: FakeElementOptions = {}): FakeMediaElement {
  return new FakeMediaElement(options);
}

// --- Canvas ----------------------------------------------------------------

export interface FakeCanvasOptions {
  /** What `toBlob` hands back. `null` models an encoder that produced nothing. */
  readonly blob?: Blob | null;
  /** Thrown synchronously from `toBlob`, as a tainted canvas does. */
  readonly error?: unknown;
  /** Whether `getContext("2d")` returns a context at all. */
  readonly context?: boolean;
}

/** A canvas that records what was drawn and can be told to fail. */
export class FakeCanvas implements HTMLCanvasElementLike {
  width = 0;
  height = 0;
  /** Every `drawImage` call, as `[image, dx, dy, dw, dh]`. */
  readonly draws: unknown[][] = [];
  /** Every `toBlob` MIME type asked for, so a caller's choice is visible. */
  readonly requestedTypes: (string | undefined)[] = [];
  blob: Blob | null;
  error: unknown;
  private readonly hasContext: boolean;

  constructor(options: FakeCanvasOptions = {}) {
    this.blob =
      options.blob === undefined ? new Blob(["frame"], { type: "image/png" }) : options.blob;
    this.error = options.error;
    this.hasContext = options.context ?? true;
  }

  getContext(
    contextId: "2d",
  ): {
    drawImage: (image: unknown, dx: number, dy: number, dw: number, dh: number) => void;
  } | null {
    if (contextId !== "2d" || !this.hasContext) return null;
    return {
      drawImage: (image: unknown, dx: number, dy: number, dw: number, dh: number) => {
        this.draws.push([image, dx, dy, dw, dh]);
      },
    };
  }

  toBlob(callback: (blob: Blob | null) => void, type?: string, _quality?: number): void {
    this.requestedTypes.push(type);
    // Synchronous, like the real one: a tainted canvas does not report through
    // the callback, it throws where it stands.
    if (this.error !== undefined) throw this.error;
    callback(this.blob);
  }
}
