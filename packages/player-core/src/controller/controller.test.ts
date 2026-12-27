import { describe, expect, it } from "vitest";

import {
  MediaError,
  isRetryable,
  urlSource,
  type MediaSource,
  type MediaTracks,
} from "@luma/media-core";
import {
  DEFAULT_RATE_RANGE,
  type CaptureDiagnostics,
  type EngineCapabilities,
  type EngineLoadOptions,
  type EngineQuality,
  type PlaybackEngine,
} from "../engine";
import {
  playerEvent,
  type BufferedRange,
  type PlaybackListener,
  type PlayerEvent,
  type PlayerEventName,
  type PlayerEvents,
} from "../events";
import {
  IDLE_PLAYBACK,
  LIVE_DURATION,
  reducePlayback,
  type PlaybackEvent,
  type PlaybackState,
} from "../state";
import type { QueueEntry } from "../queue";
import { DEFAULT_HISTORY_CAPACITY } from "./history";
import { PlayerController, RESTART_THRESHOLD_SECONDS } from "./index";
import type { ProgressStore, WatchProgress } from "./resume";

/* -------------------------------------------------------------------------
 * A fake engine that runs the real state machine.
 *
 * Deliberately not a stub returning canned states: the controller's job is
 * deciding *what to ask the engine for*, and most of its rules depend on the
 * state that results. Reducing real events through `reducePlayback` means a
 * test that breaks the controller's assumptions fails here rather than in a
 * browser, and the engine's own vocabulary stays honest.
 * ---------------------------------------------------------------------- */

const EMPTY_TRACKS: MediaTracks = { video: [], audio: [], subtitle: [], chapters: [] };

class FakeEngine implements PlaybackEngine {
  private state: PlaybackState = IDLE_PLAYBACK;
  private readonly listeners = new Set<PlaybackListener>();
  private readonly capabilities: EngineCapabilities;
  private volume = 1;
  private muted = false;

  /** Every `load` call, in order, for asserting on resume positions. */
  readonly loads: { source: MediaSource; options: EngineLoadOptions | undefined }[] = [];
  readonly seeks: number[] = [];
  readonly calls: string[] = [];

  /** Set to make the next `load` fail, for the failure path. */
  failNextLoad: MediaError | undefined;
  /** Duration reported on load. `LIVE_DURATION` for a stream with no end. */
  duration = 100;
  /**
   * Hold seeks open instead of completing them.
   *
   * The guard against a seek storm around the A-B loop point only exists
   * because `seek` is asynchronous; a fake that completed it synchronously
   * would never exercise the guard.
   */
  deferSeeks = false;
  /** Load without reporting a duration — a container whose length is in the trailer. */
  deferMediaLoaded = false;

  constructor(capabilities: Partial<EngineCapabilities> = {}) {
    this.capabilities = {
      id: "fake",
      frameStep: "supported",
      frameAccurate: "unknown",
      screenshot: "supported",
      pictureInPicture: "supported",
      fullscreen: "supported",
      audioTrackSelection: "supported",
      subtitleTrackSelection: "supported",
      qualitySelection: "unsupported",
      rateRange: DEFAULT_RATE_RANGE,
      localFileAccess: "supported",
      ...capabilities,
    };
  }

  getCapabilities(): EngineCapabilities {
    return this.capabilities;
  }

  getState(): PlaybackState {
    return this.state;
  }

  getTracks(): MediaTracks {
    return EMPTY_TRACKS;
  }

  getBuffered(): readonly BufferedRange[] {
    return [];
  }

  async load(source: MediaSource, options: EngineLoadOptions = {}): Promise<void> {
    this.calls.push("load");
    this.loads.push({ source, options });

    if (this.failNextLoad !== undefined) {
      const error = this.failNextLoad;
      this.failNextLoad = undefined;
      this.reduce({ type: "load", source });
      this.reduce({ type: "load-failed", error });
      // No `error` event: a failed load is reported to the state machine, and
      // surfacing it to the UI is the controller's job.
      throw error;
    }

    this.reduce({ type: "load", source });
    this.reduce({ type: "loaded", duration: this.duration });

    const start = options.startPosition ?? 0;
    if (start > 0) await this.seek(start);

    if (!this.deferMediaLoaded) this.reportMediaLoaded(this.duration);

    if (options.autoplay ?? true) await this.play();
  }

  async play(): Promise<void> {
    this.calls.push("play");
    this.reduce({ type: "play" });
    this.reduce({ type: "playing" });
  }

  async pause(): Promise<void> {
    this.calls.push("pause");
    this.reduce({ type: "pause" });
    this.reduce({ type: "paused" });
  }

  async stop(): Promise<void> {
    this.calls.push("stop");
    this.reduce({ type: "stop" });
  }

  async seek(time: number): Promise<void> {
    this.calls.push("seek");
    this.seeks.push(time);
    this.reduce({ type: "seek", to: time });
    if (!this.deferSeeks) this.completeSeek();
  }

  async stepFrames(count: number): Promise<void> {
    this.calls.push(`step:${String(count)}`);
    const position = "position" in this.state ? this.state.position : 0;
    await this.seek(position + count / 25);
  }

  async setVolume(volume: number): Promise<void> {
    this.calls.push("setVolume");
    this.volume = volume;
    this.emit("volume-changed", { volume, muted: this.muted });
  }

  async setMuted(muted: boolean): Promise<void> {
    this.calls.push("setMuted");
    this.muted = muted;
    this.emit("volume-changed", { volume: this.volume, muted });
  }

  async setRate(rate: number): Promise<void> {
    this.calls.push("setRate");
    this.emit("rate-changed", { rate });
  }

  async selectAudioTrack(id: string): Promise<void> {
    this.calls.push(`audio:${id}`);
    this.emit("track-changed", { kind: "audio", id });
  }

  async selectSubtitleTrack(id: string | null): Promise<void> {
    this.calls.push(`subtitle:${String(id)}`);
    this.emit("track-changed", { kind: "subtitle", id });
  }

  async selectQuality(id: string | null): Promise<void> {
    this.calls.push(`quality:${String(id)}`);
  }

  /** Empty by default; `qualities` stands in for a streaming ladder. */
  qualities: readonly EngineQuality[] = [];

  getQualities(): readonly EngineQuality[] {
    return this.qualities;
  }

  async captureFrame(): Promise<Blob | undefined> {
    return undefined;
  }

  /** `undefined` unless a test sets it, which is what a successful capture gives. */
  captureFailure: CaptureDiagnostics | undefined;

  describeCaptureFailure(): CaptureDiagnostics | undefined {
    return this.captureFailure;
  }

  async enterFullscreen(): Promise<void> {
    this.calls.push("fullscreen:on");
  }

  async exitFullscreen(): Promise<void> {
    this.calls.push("fullscreen:off");
  }

  async enterPictureInPicture(): Promise<void> {
    this.calls.push("pip:on");
  }

  async exitPictureInPicture(): Promise<void> {
    this.calls.push("pip:off");
  }

  /**
   * How many times `subscribe` has been called, ever.
   *
   * Counted rather than read off `listeners`, which `destroy` clears: a test
   * asking "was this engine ever adopted?" needs an answer that survives the
   * teardown it is asking about.
   */
  subscribeCount = 0;

  subscribe(listener: PlaybackListener): () => void {
    this.subscribeCount += 1;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async destroy(): Promise<void> {
    this.calls.push("destroy");
    this.listeners.clear();
  }

  // --- Driving the engine from a test --------------------------------------

  /** Let a held seek land, releasing the controller's in-flight guard. */
  settleSeeks(): void {
    this.deferSeeks = false;
    this.completeSeek();
  }

  /** Report a duration after a load that deferred it. */
  reportMediaLoaded(duration: number = this.duration): void {
    this.emit("media-loaded", {
      source: this.lastSource(),
      duration,
      tracks: EMPTY_TRACKS,
    });
  }

  /** Report a position, as the media element would. */
  timeUpdate(position: number): void {
    this.reduce({ type: "time", position });
    this.emit("time-update", { position, duration: durationOf(this.state) });
  }

  /** Report that the item finished. */
  end(): void {
    this.reduce({ type: "ended" });
    this.emit("ended", { source: this.lastSource() });
  }

  /** Report a mid-playback failure. */
  fail(error: MediaError): void {
    this.reduce({ type: "error", error });
    this.emit("error", { error, retryable: isRetryable(error) });
  }

  private completeSeek(): void {
    if (this.state.status !== "seeking") return;
    this.reduce({ type: "seeked", at: this.state.target });
  }

  private lastSource(): MediaSource {
    return (
      this.loads.at(-1)?.source ?? urlSource("https://example.test/none.mp4", { origin: "url" })
    );
  }

  /**
   * Report an event to every subscriber.
   *
   * One path, so the engine cannot emit something to one registry and not the
   * other. Events are synchronous and uncoalesced: coalescing `time-update` is
   * the controller's job, and a fake that pre-collapsed them would hide whether
   * the controller does it.
   */
  private emit<K extends PlayerEventName>(type: K, payload: PlayerEvents[K]): void {
    const event: PlayerEvent = playerEvent(type, payload);
    for (const listener of [...this.listeners]) listener(event);
  }

  private reduce(event: PlaybackEvent): PlaybackState {
    const transition = reducePlayback(this.state, event);
    const previous = this.state;
    this.state = transition.state;
    if (transition.outcome === "applied") {
      this.emit("state-changed", {
        state: this.state,
        previous,
        reason: transition.reason,
      });
    }
    return this.state;
  }
}

function durationOf(state: PlaybackState): number {
  return "duration" in state ? state.duration : 0;
}

/* ------------------------------------------------------------------------- */

class FakeStore implements ProgressStore {
  readonly saved: WatchProgress[] = [];
  private readonly entries = new Map<string, WatchProgress>();
  /** Set to make every read reject, for the storage-failure path. */
  failReads = false;
  failWrites = false;

  seed(progress: WatchProgress): void {
    this.entries.set(progress.sourceId, progress);
  }

  get(sourceId: string): Promise<WatchProgress | undefined> {
    if (this.failReads) return Promise.reject(new Error("storage unavailable"));
    return Promise.resolve(this.entries.get(sourceId));
  }

  set(progress: WatchProgress): Promise<void> {
    if (this.failWrites) return Promise.reject(new Error("quota exceeded"));
    this.saved.push(progress);
    this.entries.set(progress.sourceId, progress);
    return Promise.resolve();
  }
}

function source(name: string): MediaSource {
  return urlSource(`https://example.test/${name}.mp4`, { origin: "playlist" });
}

function entry(name: string): QueueEntry {
  return { id: name, source: source(name), title: name };
}

function progressFor(name: string, progress: Partial<WatchProgress>): WatchProgress {
  return { sourceId: source(name).id, position: 0, updatedAt: 0, completed: false, ...progress };
}

/** A controller plus the fakes it was built from. */
function setup(
  options: {
    capabilities?: Partial<EngineCapabilities>;
    store?: FakeStore;
    autoplay?: boolean;
    historyCapacity?: number;
  } = {},
) {
  const engine = new FakeEngine(options.capabilities ?? {});
  const { store } = options;
  let clock = 1_700_000_000_000;

  const controller = new PlayerController({
    engine,
    ...(store === undefined ? {} : { progressStore: store }),
    now: () => (clock += 1_000),
    ...(options.autoplay === undefined ? {} : { autoplay: options.autoplay }),
    ...(options.historyCapacity === undefined ? {} : { historyCapacity: options.historyCapacity }),
  });

  return { engine, controller, store };
}

/** Let the controller's microtask-coalesced emissions and awaits settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/* ------------------------------------------------------------------------- */

describe("loading a queue", () => {
  it("plays the first entry", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);

    expect(engine.loads).toHaveLength(1);
    expect(engine.loads[0]?.source.id).toBe(source("a").id);
    expect(controller.getState().status).toBe("playing");
  });

  it("starts at an explicit entry", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")], { startAtId: "b" });
    expect(engine.loads[0]?.source.id).toBe(source("b").id);
  });

  it("emits source-changed before the load reaches the engine", async () => {
    const { engine, controller } = setup();
    const order: string[] = [];
    controller.on("source-changed", () => order.push("source-changed"));
    engine.loads.length = 0;

    await controller.loadQueue([entry("a")]);
    order.push("loaded");

    expect(order).toEqual(["source-changed", "loaded"]);
  });

  it("does not autoplay when autoplay is off", async () => {
    const { engine, controller } = setup({ autoplay: false });
    await controller.loadQueue([entry("a")]);
    expect(engine.calls).not.toContain("play");
    expect(controller.getState().status).toBe("ready");
  });

  it("stops the engine when the queue is emptied", async () => {
    // The queue is the player's model of what is playing. Leaving the engine
    // running an entry the queue no longer holds would make `getState()` and
    // `getQueue()` contradict each other.
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.calls.length = 0;

    controller.clearQueue();
    await settle();

    expect(engine.calls).toContain("stop");
    expect(controller.getQueue().currentId).toBeNull();
  });

  it("keeps repeat and shuffle across a queue replacement", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    controller.setRepeat("all");
    controller.setShuffle(true, 5);

    await controller.loadQueue([entry("b"), entry("c")]);

    expect(controller.getQueue().repeat).toBe("all");
    expect(controller.getQueue().shuffle.enabled).toBe(true);
    expect(controller.getQueue().shuffle.seed).toBe(5);
  });
});

describe("queue editing", () => {
  it("enqueue does not interrupt what is playing", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.calls.length = 0;

    controller.enqueue(entry("b"));
    await settle();

    expect(engine.calls).not.toContain("load");
    expect(controller.getQueue().entries.map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("enqueue into an empty queue starts playing it", async () => {
    const { engine, controller } = setup();
    controller.enqueue(entry("a"));
    await settle();
    expect(engine.loads).toHaveLength(1);
  });

  it("enqueueNext inserts after the current entry without playing it", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.calls.length = 0;

    controller.enqueueNext(entry("x"));
    await settle();

    expect(controller.getQueue().entries.map((e) => e.id)).toEqual(["a", "x", "b"]);
    expect(engine.calls).not.toContain("load");
  });

  it("removing the current entry plays its successor", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b"), entry("c")]);
    engine.loads.length = 0;

    controller.removeFromQueue("a");
    await settle();

    expect(engine.loads[0]?.source.id).toBe(source("b").id);
  });

  it("removing another entry leaves playback alone", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.loads.length = 0;

    controller.removeFromQueue("b");
    await settle();

    expect(engine.loads).toHaveLength(0);
  });

  it("jumpTo plays the entry", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.loads.length = 0;

    await controller.jumpTo("b");

    expect(engine.loads[0]?.source.id).toBe(source("b").id);
  });

  it("reports what is coming up", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a"), entry("b"), entry("c")]);
    expect(controller.setUpcoming().map((e) => e.id)).toEqual(["b", "c"]);
  });
});

describe("next and previous", () => {
  it("next advances and plays", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.loads.length = 0;

    await controller.next();

    expect(engine.loads[0]?.source.id).toBe(source("b").id);
    expect(controller.getQueue().currentId).toBe("b");
  });

  it("next at the end with repeat off does nothing", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.loads.length = 0;
    engine.calls.length = 0;

    await controller.next();

    expect(engine.loads).toHaveLength(0);
    expect(controller.getQueue().currentId).toBe("a");
  });

  it("next at the end with repeat all wraps", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    controller.setRepeat("all");
    await controller.jumpTo("b");
    engine.loads.length = 0;

    await controller.next();

    expect(engine.loads[0]?.source.id).toBe(source("a").id);
  });

  it("previous steps back when near the start", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    await controller.jumpTo("b");
    engine.timeUpdate(1);
    engine.loads.length = 0;

    await controller.previous();

    expect(engine.loads[0]?.source.id).toBe(source("a").id);
  });

  it("previous restarts the item when past the threshold", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    await controller.jumpTo("b");
    engine.timeUpdate(RESTART_THRESHOLD_SECONDS + 5);
    engine.loads.length = 0;
    engine.seeks.length = 0;

    await controller.previous();

    expect(engine.loads).toHaveLength(0);
    expect(engine.seeks).toEqual([0]);
    expect(controller.getQueue().currentId).toBe("b");
  });

  it("previous at the very start restarts the item", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.seeks.length = 0;

    await controller.previous();

    expect(engine.seeks).toEqual([0]);
  });
});

describe("auto-advance when an item ends", () => {
  it("plays the next entry", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.loads.length = 0;

    engine.end();
    await settle();

    expect(engine.loads[0]?.source.id).toBe(source("b").id);
  });

  it("emits ended at the end of the queue and stays put", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    const ended: unknown[] = [];
    controller.on("ended", (payload) => ended.push(payload));
    engine.loads.length = 0;

    engine.end();
    await settle();

    expect(ended).toHaveLength(1);
    expect(engine.loads).toHaveLength(0);
    expect(controller.getQueue().currentId).toBe("a");
  });

  it("wraps with repeat all", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    controller.setRepeat("all");
    await controller.jumpTo("b");
    engine.loads.length = 0;

    engine.end();
    await settle();

    expect(engine.loads[0]?.source.id).toBe(source("a").id);
  });

  it("seeks and plays for repeat-one of a finite item", async () => {
    // Not a reload: the bytes are already decoded, and reloading a large local
    // file flashes black while the container is re-read.
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    controller.setRepeat("one");
    engine.loads.length = 0;
    engine.seeks.length = 0;

    engine.end();
    await settle();

    expect(engine.loads).toHaveLength(0);
    expect(engine.seeks).toEqual([0]);
    expect(engine.calls).toContain("play");
  });

  it("reloads for repeat-one of a live stream", async () => {
    // A live stream has no start to seek to, so the seek-and-play shortcut is
    // wrong there and the item has to be re-opened.
    const { engine, controller } = setup();
    engine.duration = LIVE_DURATION;
    await controller.loadQueue([entry("a")]);
    controller.setRepeat("one");
    engine.loads.length = 0;

    engine.end();
    await settle();

    expect(engine.loads).toHaveLength(1);
  });
});

describe("A-B repeat", () => {
  it("marks a section and loops within it", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);

    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();

    expect(controller.getAbRepeat()).toEqual({ a: 10, b: 20 });

    engine.seeks.length = 0;
    engine.timeUpdate(20.5);
    await settle();

    expect(engine.seeks).toEqual([10]);
  });

  it("does not loop before B", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();
    engine.seeks.length = 0;

    engine.timeUpdate(15);
    await settle();

    expect(engine.seeks).toHaveLength(0);
  });

  it("does not issue a seek storm while one is in flight", async () => {
    // The defect this guards: the time updates arriving between issuing the
    // loop seek and its landing report positions past B, and without the guard
    // each one issues another seek — so the player spends the section seeking
    // instead of playing it.
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();
    engine.seeks.length = 0;
    engine.deferSeeks = true;

    engine.timeUpdate(21);
    engine.timeUpdate(22);
    engine.timeUpdate(23);
    await settle();

    expect(engine.seeks).toHaveLength(1);

    // And once it lands, the next pass loops again rather than latching off.
    engine.settleSeeks();
    engine.timeUpdate(24);
    await settle();

    expect(engine.seeks).toHaveLength(2);
  });

  it("ignores B before A", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(30);
    controller.markAbStart();
    engine.timeUpdate(10);
    controller.markAbEnd();

    expect(controller.getAbRepeat()).toEqual({ a: 30, b: undefined });
  });

  it("ignores a section shorter than the minimum gap", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(10.05);
    controller.markAbEnd();

    expect(controller.getAbRepeat().b).toBeUndefined();
  });

  it("drops B when A is re-marked", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();

    // By seek rather than by playing on: an armed section loops, so a time
    // update past B lands back on A and would never reach 40.
    await controller.seek(40);
    controller.markAbStart();

    expect(controller.getAbRepeat()).toEqual({ a: 40, b: undefined });
  });

  it("clears when the item ends, so the section does not leak to the next", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();

    engine.end();
    await settle();

    expect(controller.getAbRepeat()).toEqual({ a: undefined, b: undefined });
  });

  it("emits ab-repeat-changed on each change", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    const changes: { a: number | undefined; b: number | undefined }[] = [];
    controller.on("ab-repeat-changed", (payload) => changes.push(payload));

    engine.timeUpdate(10);
    controller.markAbStart();
    engine.timeUpdate(20);
    controller.markAbEnd();
    controller.clearAbRepeat();

    expect(changes).toEqual([
      { a: 10, b: undefined },
      { a: 10, b: 20 },
      { a: undefined, b: undefined },
    ]);
  });
});

describe("volume and mute", () => {
  it("restores the volume on unmute", async () => {
    const { controller } = setup();
    await controller.setVolume(0.4);
    await controller.setMuted(true);
    await controller.setMuted(false);

    expect(controller.getSnapshot().volume).toBeCloseTo(0.4);
    expect(controller.getSnapshot().muted).toBe(false);
  });

  it("unmutes when the volume is raised from zero", async () => {
    // The classic "the volume slider does nothing" bug.
    const { controller } = setup();
    await controller.setVolume(0);
    await controller.setMuted(true);
    await controller.setVolume(0.7);

    expect(controller.getSnapshot().muted).toBe(false);
    expect(controller.getSnapshot().volume).toBeCloseTo(0.7);
  });

  it("restores something audible when unmuting at zero", async () => {
    const { controller } = setup();
    await controller.setVolume(0.6);
    await controller.setVolume(0);
    await controller.setMuted(true);
    await controller.setMuted(false);

    expect(controller.getSnapshot().volume).toBeCloseTo(0.6);
  });

  it("clamps a volume outside 0-1", async () => {
    const { controller } = setup();
    await controller.setVolume(5);
    expect(controller.getSnapshot().volume).toBe(1);
    await controller.setVolume(-2);
    expect(controller.getSnapshot().volume).toBe(0);
  });

  it("follows the engine's report rather than its own record", async () => {
    const { engine, controller } = setup();
    await settle();
    // Something outside the controller changes the volume — a system mute.
    await engine.setVolume(0.25);
    expect(controller.getSnapshot().volume).toBe(0.25);
  });

  it("emits one event per command, not one per report", async () => {
    const { controller } = setup();
    const volumes: number[] = [];
    controller.on("volume-changed", (payload) => volumes.push(payload.volume));

    await controller.setVolume(0.5);

    expect(volumes).toEqual([0.5]);
  });

  it("emits when the change came from outside", async () => {
    const { engine, controller } = setup();
    const volumes: number[] = [];
    controller.on("volume-changed", (payload) => volumes.push(payload.volume));

    await engine.setVolume(0.25);

    expect(volumes).toEqual([0.25]);
  });

  it("clamps the rate to the engine's range", async () => {
    const { controller } = setup();
    await controller.setRate(1000);
    expect(controller.getSnapshot().rate).toBe(DEFAULT_RATE_RANGE.max);
    await controller.setRate(Number.NaN);
    expect(controller.getSnapshot().rate).toBe(1);
  });
});

describe("resume", () => {
  it("resumes from a stored position", async () => {
    const store = new FakeStore();
    store.seed(progressFor("movie", { position: 120 }));
    const { engine, controller } = setup({ store });
    engine.duration = 300;

    await controller.loadQueue([entry("movie")]);

    expect(engine.loads[0]?.options?.startPosition).toBe(120);
  });

  it("does not resume from the first few seconds", async () => {
    const store = new FakeStore();
    store.seed(progressFor("short", { position: 3 }));
    const { engine, controller } = setup({ store });

    await controller.loadQueue([entry("short")]);

    expect(engine.loads[0]?.options?.startPosition).toBe(0);
  });

  it("does not resume into the credits", async () => {
    const store = new FakeStore();
    store.seed(progressFor("film", { position: 90, duration: 100 }));
    const { engine, controller } = setup({ store });

    await controller.loadQueue([entry("film")]);

    expect(engine.loads[0]?.options?.startPosition).toBe(0);
  });

  it("does not resume a completed item", async () => {
    const store = new FakeStore();
    store.seed(progressFor("watched", { position: 50, completed: true }));
    const { engine, controller } = setup({ store });

    await controller.loadQueue([entry("watched")]);

    expect(engine.loads[0]?.options?.startPosition).toBe(0);
  });

  it("starts over when storage cannot be read", async () => {
    // A player that refuses to play because it could not read a timestamp is
    // worse than one that forgets where you were.
    const store = new FakeStore();
    store.failReads = true;
    const { engine, controller } = setup({ store });

    await controller.loadQueue([entry("a")]);

    expect(engine.loads[0]?.options?.startPosition).toBe(0);
    expect(controller.getState().status).toBe("playing");
  });

  it("plays on when the progress write fails", async () => {
    const store = new FakeStore();
    store.failWrites = true;
    const { engine, controller } = setup({ store });

    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(20);
    await settle();

    expect(controller.getState().status).toBe("playing");
  });

  it("writes progress as playback moves", async () => {
    const store = new FakeStore();
    const { engine, controller } = setup({ store });
    await controller.loadQueue([entry("a")]);

    engine.timeUpdate(20);
    await settle();

    expect(store.saved.at(-1)?.position).toBe(20);
  });

  it("does not write progress on every update", async () => {
    // A time update arrives at display rate; writing on each one would be
    // hundreds of storage transactions a minute.
    const store = new FakeStore();
    const { engine, controller } = setup({ store });
    await controller.loadQueue([entry("a")]);
    store.saved.length = 0;

    for (let seconds = 1; seconds <= 20; seconds++) {
      engine.timeUpdate(seconds);
      await settle();
    }

    expect(store.saved.length).toBeGreaterThan(1);
    expect(store.saved.length).toBeLessThan(6);
  });

  it("marks the item completed when it ends", async () => {
    const store = new FakeStore();
    const { engine, controller } = setup({ store });
    await controller.loadQueue([entry("a")]);

    engine.end();
    await settle();

    expect(store.saved.some((progress) => progress.completed)).toBe(true);
  });

  it("corrects a resume that turns out to be in the credits", async () => {
    // The resume decision happens before loading, when a container whose
    // duration lives in the trailer still has none. Once the duration arrives,
    // a position inside the tail has to become "start over", or the item opens,
    // plays ten seconds of credits, and is marked finished.
    const store = new FakeStore();
    store.seed(progressFor("trailer", { position: 120 }));
    const { engine, controller } = setup({ store });
    engine.duration = 130;

    await controller.loadQueue([entry("trailer")]);
    await settle();

    expect(engine.seeks).toContain(0);
  });

  it("does not bounce a user who has already chosen a position", async () => {
    const store = new FakeStore();
    store.seed(progressFor("trailer", { position: 120 }));
    const { engine, controller } = setup({ store });
    engine.duration = 130;
    engine.deferMediaLoaded = true;

    await controller.loadQueue([entry("trailer")]);
    await controller.seek(10);
    engine.seeks.length = 0;

    // The duration finally arrives, long after the user took over.
    engine.reportMediaLoaded(130);
    await settle();

    expect(engine.seeks).toHaveLength(0);
  });

  it("waits for in-flight writes before finishing destroy", async () => {
    const store = new FakeStore();
    const { engine, controller } = setup({ store });
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(30);

    await controller.destroy();

    expect(store.saved.some((progress) => progress.position === 30)).toBe(true);
  });
});

describe("history", () => {
  it("records an opened source", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    expect(controller.getHistory().entries.map((e) => e.source.id)).toEqual([source("a").id]);
  });

  it("goes back to the previous source at the position it was left", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(42);

    await controller.openSource(source("b"));
    engine.loads.length = 0;

    expect(await controller.goBack()).toBe(true);
    expect(engine.loads[0]?.source.id).toBe(source("a").id);
    expect(engine.loads[0]?.options?.startPosition).toBe(42);
  });

  it("does not go back past the start of the history", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    expect(controller.canGoBack()).toBe(false);
    expect(await controller.goBack()).toBe(false);
  });

  it("goes forward again after going back", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    await controller.openSource(source("b"));
    await controller.goBack();
    engine.loads.length = 0;

    expect(await controller.goForward()).toBe(true);
    expect(engine.loads[0]?.source.id).toBe(source("b").id);
  });

  it("does not record the item it is already on twice", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    await controller.openSource(source("a"));
    expect(controller.getHistory().entries).toHaveLength(1);
  });

  it("drops the abandoned future when a new source is opened mid-history", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    await controller.openSource(source("b"));
    await controller.goBack();

    await controller.openSource(source("c"));

    expect(controller.getHistory().entries.map((e) => e.source.id)).toEqual([
      source("a").id,
      source("c").id,
    ]);
    expect(controller.canGoForward()).toBe(false);
  });

  it("is bounded", async () => {
    const { controller } = setup({ historyCapacity: 3 });
    await controller.loadQueue([entry("1")]);
    for (const name of ["2", "3", "4", "5"]) await controller.openSource(source(name));

    expect(controller.getHistory().entries).toHaveLength(3);
    expect(controller.getHistory().entries.at(-1)?.source.id).toBe(source("5").id);
  });

  it("leaves the queue alone when a source is opened directly", async () => {
    // "Open this file now" must not throw away what the user had queued up.
    const { controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);

    await controller.openSource(source("z"));

    expect(controller.getQueue().entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(controller.getQueue().currentId).toBe("a");
  });

  it("has a default capacity", () => {
    expect(DEFAULT_HISTORY_CAPACITY).toBeGreaterThan(0);
  });
});

describe("tracks", () => {
  it("selects an audio track", async () => {
    const { engine, controller } = setup();
    await controller.selectAudioTrack("a2");
    expect(engine.calls).toContain("audio:a2");
    expect(controller.getSnapshot().audioTrackId).toBe("a2");
  });

  it("does not call the engine for an automatic audio choice", async () => {
    // There is no "no audio" track to select; `null` means "stop overriding",
    // and the engine interface cannot express that.
    const { engine, controller } = setup();
    await controller.selectAudioTrack("a2");
    engine.calls.length = 0;

    await controller.selectAudioTrack(null);

    expect(engine.calls).not.toContain("audio:null");
    expect(controller.getSnapshot().audioTrackId).toBeNull();
  });

  it("sends only the primary subtitle slot to the engine", async () => {
    // A `<video>` has one text-track selection; sending both would have the
    // second silently undo the first.
    const { engine, controller } = setup();
    await controller.selectSubtitleTrack("en", "primary");
    await controller.selectSubtitleTrack("fr", "secondary");

    expect(engine.calls.filter((call) => call.startsWith("subtitle:"))).toEqual(["subtitle:en"]);
    expect(controller.getSnapshot().subtitles).toEqual({ primary: "en", secondary: "fr" });
  });

  it("turns a subtitle slot off", async () => {
    const { controller } = setup();
    await controller.selectSubtitleTrack("en", "primary");
    await controller.selectSubtitleTrack(null, "primary");
    expect(controller.getSnapshot().subtitles.primary).toBeNull();
  });

  it("emits once per selection", async () => {
    const { controller } = setup();
    const ids: (string | null)[] = [];
    controller.on("track-changed", (payload) => ids.push(payload.id));

    await controller.selectAudioTrack("a2");

    expect(ids).toEqual(["a2"]);
  });
});

describe("frame stepping", () => {
  it("steps when the engine supports it", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    await controller.stepFrames(1);
    expect(engine.calls).toContain("step:1");
  });

  it("rejects with unsupported-format when the engine cannot step", async () => {
    // A frame-step button that appears to work and moves the picture by nothing
    // is worse than one that explains itself.
    const { controller } = setup({ capabilities: { frameStep: "unsupported" } });
    await controller.loadQueue([entry("a")]);

    await expect(controller.stepFrames(1)).rejects.toThrow(MediaError);
    expect(controller.canStepFrames()).toBe(false);
  });

  it("treats unknown accuracy as unknown rather than as no", async () => {
    const { controller } = setup({ capabilities: { frameAccurate: "unknown" } });
    expect(controller.frameStepAccuracy()).toBe("unknown");
  });
});

describe("seeking", () => {
  it("seeks by a delta", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(30);
    engine.seeks.length = 0;

    await controller.seekBy(10);

    expect(engine.seeks).toEqual([40]);
  });

  it("clamps a delta past the end instead of rejecting", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(90);
    engine.seeks.length = 0;

    await controller.seekBy(30);

    expect(engine.seeks).toEqual([100]);
  });

  it("clamps a negative delta at the start", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(5);
    engine.seeks.length = 0;

    await controller.seekBy(-30);

    expect(engine.seeks).toEqual([0]);
  });

  it("does nothing when nothing is loaded", async () => {
    const { engine, controller } = setup();
    await controller.seekBy(10);
    expect(engine.seeks).toHaveLength(0);
  });
});

describe("fullscreen and picture-in-picture", () => {
  it("delegates both", async () => {
    const { engine, controller } = setup();
    await controller.enterFullscreen();
    await controller.exitFullscreen();
    await controller.enterPictureInPicture();
    await controller.exitPictureInPicture();

    expect(engine.calls).toEqual(["fullscreen:on", "fullscreen:off", "pip:on", "pip:off"]);
  });

  it("toggles fullscreen from the current state", async () => {
    const { engine, controller } = setup();
    await controller.toggleFullscreen(false);
    await controller.toggleFullscreen(true);
    expect(engine.calls).toEqual(["fullscreen:on", "fullscreen:off"]);
  });
});

describe("failures", () => {
  it("reports a load failure instead of rejecting the caller", async () => {
    const { engine, controller } = setup();
    const errors: string[] = [];
    controller.on("error", (payload) => errors.push(payload.error.kind));
    engine.failNextLoad = new MediaError("unsupported-format", "no decoder for this file");

    await expect(controller.loadQueue([entry("a")])).resolves.toBeUndefined();

    expect(errors).toEqual(["unsupported-format"]);
    expect(controller.getState().status).toBe("error");
  });

  it("does not reject when an auto-advance fails to load", async () => {
    // Nothing awaits an auto-advance, so a rejection there would be an
    // unhandled promise rejection — a console error the user cannot act on.
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    engine.failNextLoad = new MediaError("network", "the network went away");

    engine.end();
    await settle();

    expect(controller.getState().status).toBe("error");
  });

  it("keeps a failure outside the taxonomy inside it", async () => {
    // An engine is contracted to reject with a `MediaError`, but a caller
    // switching on `kind` must not be handed `undefined` because one threw
    // something else.
    const { engine, controller } = setup();
    const kinds: string[] = [];
    controller.on("error", (payload) => kinds.push(payload.error.kind));
    engine.failNextLoad = new Error("boom") as unknown as MediaError;

    await controller.loadQueue([entry("a")]);

    expect(kinds).toEqual(["unknown"]);
  });

  it("emits error with the kind and retryability from the taxonomy", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    const errors: { retryable: boolean; kind: string }[] = [];
    controller.on("error", (payload) =>
      errors.push({ retryable: payload.retryable, kind: payload.error.kind }),
    );

    engine.fail(new MediaError("unsupported-format", "no codec"));

    expect(errors).toEqual([{ retryable: false, kind: "unsupported-format" }]);
  });
});

describe("events", () => {
  it("delivers a typed event to a single-event listener", async () => {
    const { engine, controller } = setup();
    const reasons: string[] = [];
    controller.on("state-changed", (payload) => reasons.push(payload.reason));

    await controller.loadQueue([entry("a")]);
    engine.timeUpdate(5);

    expect(reasons).toContain("source-loading");
  });

  it("delivers everything to one subscribe listener", async () => {
    const { controller } = setup();
    const seen: string[] = [];
    controller.subscribe((event) => seen.push(event.type));

    await controller.loadQueue([entry("a")]);
    await settle();

    expect(seen).toContain("source-changed");
    expect(seen).toContain("state-changed");
    expect(seen).toContain("media-loaded");
  });

  it("stops delivering after unsubscribe", async () => {
    const { engine, controller } = setup();
    const seen: string[] = [];
    const off = controller.subscribe((event) => seen.push(event.type));
    await controller.loadQueue([entry("a")]);
    off();
    const count = seen.length;

    engine.timeUpdate(10);
    await settle();

    expect(seen).toHaveLength(count);
  });

  it("coalesces time updates", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    const positions: number[] = [];
    controller.on("time-update", (payload) => positions.push(payload.position));

    engine.timeUpdate(1);
    engine.timeUpdate(2);
    engine.timeUpdate(3);
    await settle();

    expect(positions).toEqual([3]);
  });

  it("reports the queue length and index", async () => {
    const { controller } = setup();
    const changes: { length: number; index: number }[] = [];
    controller.on("queue-changed", (payload) => changes.push(payload));

    await controller.loadQueue([entry("a"), entry("b")]);
    await controller.jumpTo("b");

    expect(changes.at(-1)).toEqual({ length: 2, index: 1 });
  });
});

describe("lifecycle", () => {
  it("destroys the engine and is idempotent", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);

    await controller.destroy();
    await controller.destroy();

    expect(engine.calls.filter((call) => call === "destroy")).toHaveLength(1);
  });

  it("rejects commands after destroy", async () => {
    const { controller } = setup();
    await controller.destroy();

    await expect(controller.play()).rejects.toThrow(MediaError);
    await expect(controller.seek(1)).rejects.toThrow(MediaError);
  });

  it("stops delivering events after destroy", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);
    const seen: string[] = [];
    controller.subscribe((event) => seen.push(event.type));

    await controller.destroy();
    engine.timeUpdate(5);
    await settle();

    expect(seen).toHaveLength(0);
  });
});

describe("replacing the engine", () => {
  it("keeps everything the controller owns", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a"), entry("b")]);
    await controller.next();
    await controller.seek(30);
    await controller.setVolume(0.4);
    await controller.setRate(1.5);
    await controller.markAbStart();

    const replacement = new FakeEngine();
    await controller.replaceEngine(() => Promise.resolve(replacement));

    expect(controller.getQueue().entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(controller.getQueue().currentId).toBe("b");
    expect(controller.canGoBack()).toBe(true);
    expect(controller.getSnapshot().volume).toBe(0.4);
    expect(controller.getSnapshot().rate).toBe(1.5);
    expect(controller.getAbRepeat().a).toBe(30);
    expect(engine.calls).toContain("destroy");
  });

  it("reads through to the new engine", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);

    const replacement = new FakeEngine();
    replacement.qualities = [{ id: "1080", label: "1080p" }];
    await controller.replaceEngine(() => Promise.resolve(replacement));

    // The old engine still held a loaded, playing source; the new one is idle
    // and empty, and every read has to say so rather than report what the
    // retired engine last knew.
    expect(controller.getState().status).toBe("idle");
    expect(controller.getQualities().map((q) => q.id)).toEqual(["1080"]);
    expect(controller.getTracks().video).toEqual([]);
  });

  it("delivers the old engine's events no more", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);

    const replacement = new FakeEngine();
    await controller.replaceEngine(() => Promise.resolve(replacement));

    const seen: string[] = [];
    controller.subscribe((event) => seen.push(event.type));
    engine.timeUpdate(50);
    await settle();

    expect(seen).toEqual([]);
  });

  it("announces the state the new engine is actually in", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);
    expect(controller.getState().status).toBe("playing");

    const reasons: string[] = [];
    const statuses: string[] = [];
    controller.on("state-changed", (payload) => {
      reasons.push(payload.reason);
      statuses.push(payload.state.status);
    });

    await controller.replaceEngine(() => Promise.resolve(new FakeEngine()));

    // Without this the UI keeps rendering "playing" over an element that is not
    // doing anything, until the next load happens to correct it.
    expect(reasons).toEqual(["engine-replaced"]);
    expect(statuses).toEqual(["idle"]);
  });

  it("loads nothing, and the next open uses the new engine", async () => {
    const { engine, controller } = setup();
    await controller.loadQueue([entry("a")]);

    const replacement = new FakeEngine();
    await controller.replaceEngine(() => Promise.resolve(replacement));

    // Loading the previous source into the new engine would fetch it only to
    // have the caller's own `openSource` replace it a moment later.
    expect(replacement.loads).toHaveLength(0);
    expect(engine.loads).toHaveLength(1);

    await controller.openSource(source("b"));
    expect(replacement.loads.map((l) => l.source.id)).toEqual([source("b").id]);
  });

  it("destroys an engine built after the controller died", async () => {
    const { controller } = setup();
    await controller.loadQueue([entry("a")]);

    const replacement = new FakeEngine();
    let release = (_: PlaybackEngine): void => {};
    const replacing = controller.replaceEngine(
      () =>
        new Promise<PlaybackEngine>((resolve) => {
          release = resolve;
        }),
    );

    // A dynamic `import()` of a streaming library is not instant, and the user
    // can navigate away while it resolves.
    await controller.destroy();
    release(replacement);
    await replacing;

    // Destroyed, not adopted: the controller stayed on the engine it had
    // already released rather than taking one that nothing would release.
    expect(replacement.calls).toEqual(["destroy"]);
    expect(replacement.subscribeCount).toBe(0);
  });

  it("refuses once destroyed", async () => {
    const { controller } = setup();
    await controller.destroy();

    await expect(controller.replaceEngine(() => Promise.resolve(new FakeEngine()))).rejects.toThrow(
      /destroyed/,
    );
  });
});

describe("per-source engine preparation", () => {
  it("discards late preparations and reselects on history navigation", async () => {
    const engine = new FakeEngine();
    const seen: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new PlayerController({
      engine,
      prepareEngine: async (item) => {
        seen.push(item.id);
        if (item.id === source("slow").id) await blocked;
      },
    });
    await controller.openSource(source("a"));
    const slow = controller.openSource(source("slow"));
    await Promise.resolve();
    await controller.openSource(source("b"));
    release();
    await slow;
    expect(engine.loads.map((l) => l.source.id)).toEqual([source("a").id, source("b").id]);
    await controller.goBack();
    expect(seen).toEqual(["a", "slow", "b", "a"].map((name) => source(name).id));
    await controller.destroy();
  });
  it("exposes a failed preparation and allows the next source to recover", async () => {
    const engine = new FakeEngine();
    const controller = new PlayerController({
      engine,
      prepareEngine: (item) =>
        item.id === source("b").id
          ? Promise.reject(new Error("engine unavailable"))
          : Promise.resolve(),
    });
    await controller.openSource(source("b"));
    expect(controller.getState().status).toBe("error");
    expect(engine.loads).toHaveLength(0);
    await controller.openSource(source("a"), { autoplay: false });
    expect(controller.getState().status).toBe("ready");
    await controller.destroy();
  });

  it("loads the source after prepareEngine swaps the engine via replaceEngine", async () => {
    const initial = new FakeEngine();
    const audioEngine = new FakeEngine();
    const controller = new PlayerController({
      engine: initial,
      prepareEngine: async () => {
        await controller.replaceEngine(async () => audioEngine);
      },
    });
    await controller.loadQueue([entry("track-1")], { autoplay: true });
    expect(initial.loads).toHaveLength(0);
    expect(audioEngine.loads.map((l) => l.source.id)).toEqual([source("track-1").id]);
    expect(controller.getState().status).toBe("playing");
    await controller.destroy();
  });
});

describe("queue and resume transitions", () => {
  it("keeps a single open current when the user appends a track, including a retry", async () => {
    const { controller, engine } = setup();
    await controller.openEntry(entry("a"));
    controller.enqueue(entry("b"));
    await settle();
    expect(engine.loads.map(({ source }) => source.id)).toEqual([source("a").id]);
    await controller.openEntry(entry("a"));
    expect(controller.getQueue().entries.map((row) => row.id)).toEqual(["a", "b"]);
    await controller.openEntry(entry("c"));
    expect(controller.getQueue().currentId).toBe("c");
    expect(controller.setUpcoming().map((row) => row.id)).toEqual(["b"]);
  });

  it("clearing a queue cancels a pending resume read and clears the active source", async () => {
    const store = new FakeStore();
    const { controller, engine } = setup({ store });
    const changes: (string | undefined)[] = [];
    controller.on("source-changed", ({ source }) => changes.push(source?.id));
    const opening = controller.loadQueue([entry("a")]);
    controller.clearQueue();
    await opening;
    expect(engine.loads).toHaveLength(0);
    expect(changes).toEqual([undefined]);
    controller.enqueueNext(entry("b"));
    await settle();
    controller.removeFromQueue("b");
    await settle();
    expect(changes).toEqual([undefined, source("b").id, undefined]);
  });

  it("records a direct open against the playing source, never the old queue cursor", async () => {
    const store = new FakeStore();
    const { controller, engine } = setup({ store });
    await controller.loadQueue([entry("a"), entry("b")]);
    await controller.openSource(source("direct"));
    engine.timeUpdate(20);
    engine.end();
    await settle();
    expect(store.saved.map((row) => row.sourceId)).toEqual([
      source("direct").id,
      source("direct").id,
    ]);
    expect(engine.loads.at(-1)?.source.id).toBe(source("direct").id);
  });

  it("keeps the library's resume offer even when metadata arrives in the final 30 seconds", async () => {
    const store = Object.assign(new FakeStore(), { usesResumeOffers: true });
    store.seed(progressFor("clip", { position: 80 }));
    const { controller, engine } = setup({ store });
    engine.duration = 100;
    await controller.loadQueue([entry("clip")]);
    expect(engine.seeks).toEqual([80]);
  });

  it("does not transfer an unfinished loop marker to the next track", async () => {
    const { controller, engine } = setup();
    await controller.loadQueue([entry("a"), entry("b")], { autoplay: false });
    expect(controller.getState().status).toBe("ready");
    engine.timeUpdate(15);
    controller.markAbStart();
    await controller.next();
    expect(controller.getState().status).toBe("playing");
    expect(controller.getAbRepeat().a).toBeUndefined();
  });

  it("togglePlay respects resumeTo while seeking", async () => {
    const { controller, engine } = setup();
    await controller.loadQueue([entry("a")], { autoplay: true });
    engine.deferSeeks = true;

    // Seek while playing -> seeking(resumeTo="playing") -> togglePlay pauses.
    await controller.seek(50);
    expect(controller.getState()).toMatchObject({ status: "seeking", resumeTo: "playing" });
    engine.calls.length = 0;
    await controller.togglePlay();
    expect(engine.calls).toEqual(["pause"]);

    // Seek while paused -> seeking(resumeTo="paused") -> togglePlay resumes.
    await controller.seek(70);
    expect(controller.getState()).toMatchObject({ status: "seeking", resumeTo: "paused" });
    engine.calls.length = 0;
    await controller.togglePlay();
    expect(engine.calls).toEqual(["play"]);
  });
});
