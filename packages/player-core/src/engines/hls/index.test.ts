import { urlSource } from "@luma/media-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, PlayerEventName, PlayerEvents } from "../../events";
import { LIVE_DURATION, playbackDuration } from "../../state";
import {
  AUTO_QUALITY_ID,
  HlsPlaybackEngine,
  createHlsEngine,
  type HlsConfigLike,
  type HlsEngineOptions,
  type HlsInstanceLike,
  type HlsLevelLike,
  type HlsListenerLike,
  type HlsRenditionLike,
} from ".";
import type { HTMLMediaElementLike } from "../web/element";
import { FakeCanvas, type FakeVideoElement, fakeVideoElement } from "../web/fake-media-element";

const STREAM = "https://example.com/live/master.m3u8";
const NATIVE_HLS = "application/vnd.apple.mpegurl";

// --- The injected library --------------------------------------------------

/**
 * hls.js, as far as this engine can tell.
 *
 * A class rather than a stub object because that is what the engine is handed:
 * it reads `Hls.isSupported` and `Hls.Events` off the constructor and calls
 * `new`, so a double that were merely an instance would not exercise the same
 * code path — the statics are half of the seam.
 *
 * Everything the engine does to an instance is recorded rather than simulated:
 * the assertions are about which calls the engine makes, because the library's
 * own behaviour is not this package's to test.
 */
class FakeHls implements HlsInstanceLike {
  static supported = true;
  static throwOnSupportCheck = false;
  static instances: FakeHls[] = [];
  static configs: (HlsConfigLike | undefined)[] = [];

  static isSupported(): boolean {
    if (FakeHls.throwOnSupportCheck) throw new Error("no MediaSource in this runtime");
    return FakeHls.supported;
  }

  static readonly Events = { ERROR: "hlsError" };

  static reset(): void {
    FakeHls.supported = true;
    FakeHls.throwOnSupportCheck = false;
    FakeHls.instances = [];
    FakeHls.configs = [];
  }

  /** The instance the engine is most recently working with. */
  static latest(): FakeHls {
    const instance = FakeHls.instances.at(-1);
    if (instance === undefined) throw new Error("no hls instance was created");
    return instance;
  }

  readonly listeners = new Map<string, HlsListenerLike[]>();
  attached: HTMLMediaElementLike | undefined;
  readonly sources: string[] = [];
  readonly startCalls: (number | undefined)[] = [];
  destroyCalls = 0;
  recoveryCalls = 0;

  levels: HlsLevelLike[] = [];
  currentLevel = -1;
  audioTracks: HlsRenditionLike[] = [];
  audioTrack = -1;
  subtitleTracks: HlsRenditionLike[] = [];
  subtitleTrack = -1;
  subtitleDisplay = false;

  constructor(config?: HlsConfigLike) {
    FakeHls.instances.push(this);
    FakeHls.configs.push(config);
  }

  attachMedia(element: HTMLMediaElementLike): void {
    this.attached = element;
  }

  loadSource(url: string): void {
    this.sources.push(url);
  }

  startLoad(startPosition?: number): void {
    this.startCalls.push(startPosition);
  }

  recoverMediaError(): void {
    this.recoveryCalls += 1;
  }

  destroy(): void {
    this.destroyCalls += 1;
  }

  on(event: string, listener: HlsListenerLike): void {
    const set = this.listeners.get(event) ?? [];
    set.push(listener);
    this.listeners.set(event, set);
  }

  /**
   * Report a failure, the way the library's event emitter does.
   *
   * The event name is a parameter because it is not always `"hlsError"`: the
   * engine reads the name off the namespace it was handed, and a build that
   * publishes a different one must still be listened to.
   */
  fail(data: unknown, event = "hlsError"): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(event, data);
    }
  }
}

/** The payload of a fatal failure, with the fields the library actually sets. */
function fatal(data: {
  readonly type: string;
  readonly details: string;
  readonly reason?: string;
}): Record<string, unknown> {
  return {
    fatal: true,
    type: data.type,
    details: data.details,
    error: new Error(data.details),
    ...(data.reason === undefined ? {} : { reason: data.reason }),
  };
}

// --- Harness ---------------------------------------------------------------

interface Harness {
  readonly element: FakeVideoElement;
  readonly canvas: FakeCanvas;
  readonly engine: HlsPlaybackEngine;
  readonly events: PlayerEvent[];
}

function harness(
  options: {
    readonly supported?: boolean;
    /** Whether reading the library's support flag throws, as a bare runtime's does. */
    readonly supportThrows?: boolean;
    readonly playable?: readonly string[];
    readonly engine?: Partial<Omit<HlsEngineOptions, "hls" | "element">>;
  } = {},
): Harness {
  FakeHls.supported = options.supported ?? true;
  // Set before the engine is built, because the support check is read once in
  // its constructor — a test that flipped it afterwards would be testing a
  // second read that does not happen.
  FakeHls.throwOnSupportCheck = options.supportThrows ?? false;
  const element = fakeVideoElement(
    options.playable === undefined ? {} : { playableTypes: options.playable },
  );
  const canvas = new FakeCanvas();
  const engine = createHlsEngine({
    hls: FakeHls,
    element,
    createCanvas: () => canvas,
    ...options.engine,
  });
  const events: PlayerEvent[] = [];
  engine.subscribe((event) => {
    events.push(event);
  });
  return { element, canvas, engine, events };
}

/** The library instance the engine created, once it has loaded a stream. */
function library(h: Harness): FakeHls {
  return FakeHls.latest();
}

function types(events: readonly PlayerEvent[]): readonly PlayerEventName[] {
  return events.map((event) => event.type);
}

function payloadOf<K extends PlayerEventName>(
  events: readonly PlayerEvent[],
  type: K,
): PlayerEvents[K] | undefined {
  const found = events.find((event) => event.type === type);
  return found === undefined ? undefined : (found.payload as PlayerEvents[K]);
}

/**
 * The most recent payload of a kind.
 *
 * Separate from `payloadOf` because a sequence of selections produces a
 * sequence of events, and the one that matters is the last — asserting on the
 * first would pass for an engine that never emitted the second.
 */
function lastPayloadOf<K extends PlayerEventName>(
  events: readonly PlayerEvent[],
  type: K,
): PlayerEvents[K] | undefined {
  const found = [...events].reverse().find((event) => event.type === type);
  return found === undefined ? undefined : (found.payload as PlayerEvents[K]);
}

function errorOf(events: readonly PlayerEvent[]): PlayerEvents["error"] | undefined {
  return payloadOf(events, "error");
}

/**
 * Load and settle, without assuming a library instance exists.
 *
 * The fallback branch produces no instance at all, so a helper that reached for
 * one would make every fallback test fail for a reason unrelated to what it is
 * asserting.
 */
async function play(h: Harness, duration = 300): Promise<void> {
  await h.engine.load(urlSource(STREAM, { origin: "url" }));
  h.element.emitMetadata({ duration, width: 1920, height: 1080 });
}

/** Load and settle, and hand back the library instance the engine built. */
async function stream(h: Harness, duration = 300): Promise<FakeHls> {
  await play(h, duration);
  return library(h);
}

beforeEach(() => {
  FakeHls.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// --- Which path runs ------------------------------------------------------

describe("HlsPlaybackEngine library selection", () => {
  it("drives the element through hls.js rather than pointing it at the manifest", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    const instance = library(h);
    expect(FakeHls.instances).toHaveLength(1);
    expect(instance.attached).toBe(h.element);
    expect(instance.sources).toEqual([STREAM]);
    // The whole point of the library: the element is fed a `MediaSource` by
    // hls.js, so the engine must not *also* point it at the playlist URL.
    expect(h.element.src).toBe("");
  });

  it("attaches the media before loading the source", async () => {
    const h = harness();
    const order: string[] = [];
    const element = h.element;
    // Recorded from the library's side, so the assertion is about the order the
    // engine chose rather than about two calls that both happen.
    const originalAttach = FakeHls.prototype.attachMedia;
    const originalLoad = FakeHls.prototype.loadSource;
    FakeHls.prototype.attachMedia = function (target: HTMLMediaElementLike): void {
      order.push("attach");
      originalAttach.call(this, target);
    };
    FakeHls.prototype.loadSource = function (url: string): void {
      order.push("load");
      originalLoad.call(this, url);
    };

    try {
      await h.engine.load(urlSource(STREAM, { origin: "url" }));
    } finally {
      FakeHls.prototype.attachMedia = originalAttach;
      FakeHls.prototype.loadSource = originalLoad;
    }

    expect(element.src).toBe("");
    expect(order).toEqual(["attach", "load"]);
  });

  it("tears the previous instance down before attaching a new one", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // Two clients on one element both claim its `MediaSource`, and the second
    // one wins at random.
    expect(FakeHls.instances).toHaveLength(2);
    expect(FakeHls.instances[0]?.destroyCalls).toBe(1);
    expect(FakeHls.instances[1]?.destroyCalls).toBe(0);
    expect(FakeHls.instances[1]?.attached).toBe(h.element);
  });

  it("rejects a missing hls.js namespace where the wiring was made", () => {
    expect(() =>
      createHlsEngine({
        hls: {} as unknown as HlsEngineOptions["hls"],
        element: fakeVideoElement(),
      }),
    ).toThrow(TypeError);
  });

  it("subscribes to the failure event name the namespace publishes", async () => {
    class Renamed extends FakeHls {}
    Object.defineProperty(Renamed, "Events", { value: { ERROR: "customError" } });

    const element = fakeVideoElement();
    const engine = createHlsEngine({ hls: Renamed, element });
    const events: PlayerEvent[] = [];
    engine.subscribe((event) => {
      events.push(event);
    });

    await engine.load(urlSource(STREAM, { origin: "url" }));
    const instance = Renamed.latest();
    instance.fail(fatal({ type: "mediaError", details: "manifestParsingError" }), "customError");

    // A build that renames the event must still be heard. Hard-coding
    // `"hlsError"` would leave every failure silent rather than loud.
    expect(instance.listeners.has("customError")).toBe(true);
    expect(errorOf(events)?.error.kind).toBe("unsupported-format");
  });

  it("falls back to the conventional name when the namespace carries none", async () => {
    class Bare extends FakeHls {}
    // A wrapped or bundled build may hand over a namespace without the statics.
    Object.defineProperty(Bare, "Events", { value: undefined });

    const element = fakeVideoElement();
    const engine = createHlsEngine({ hls: Bare, element });
    const events: PlayerEvent[] = [];
    engine.subscribe((event) => {
      events.push(event);
    });

    await engine.load(urlSource(STREAM, { origin: "url" }));
    Bare.latest().fail(fatal({ type: "mediaError", details: "manifestParsingError" }));

    expect(errorOf(events)?.error.kind).toBe("unsupported-format");
  });
});

// --- The native fallback --------------------------------------------------

describe("HlsPlaybackEngine native fallback", () => {
  it("lets the element play the manifest where the library will not run", async () => {
    const h = harness({ supported: false, playable: [NATIVE_HLS] });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // Safari: no Media Source Extensions, but an HLS implementation of its own.
    expect(FakeHls.instances).toHaveLength(0);
    expect(h.element.src).toBe(STREAM);
    expect(h.element.loadCalls).toBe(1);
  });

  it("treats a namespace that throws as one that cannot run", async () => {
    // hls.js builds a `MediaSource` inside `isSupported()`, so a WebView without
    // one answers by throwing rather than by returning false.
    const h = harness({ playable: [NATIVE_HLS], supportThrows: true });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    expect(FakeHls.instances).toHaveLength(0);
    expect(h.element.src).toBe(STREAM);
  });

  it("the same throwing namespace refuses a stream the element cannot play either", async () => {
    const h = harness({ playable: [], supportThrows: true });

    await expect(h.engine.load(urlSource(STREAM, { origin: "url" }))).rejects.toMatchObject({
      kind: "unsupported-format",
    });
  });

  it("refuses a stream that neither path can play", async () => {
    const h = harness({ supported: false, playable: [] });

    await expect(h.engine.load(urlSource(STREAM, { origin: "url" }))).rejects.toMatchObject({
      name: "MediaError",
      kind: "unsupported-format",
      retryable: false,
    });

    // And the rejection is also on the event stream, where a UI with no promise
    // to catch can act on it.
    expect(errorOf(h.events)?.error.kind).toBe("unsupported-format");
    expect(h.engine.getState().status).toBe("error");
  });

  it("reports no variants in the fallback, and treats selection as a no-op", async () => {
    const h = harness({ supported: false, playable: [NATIVE_HLS] });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    expect(h.engine.getQualities()).toEqual([]);
    // A caller that always calls `selectQuality` after load must not have to
    // branch on the engine first.
    await expect(h.engine.selectQuality("0")).resolves.toBeUndefined();
  });

  it("keeps the element's own track lists selectable in the fallback", async () => {
    const h = harness({ supported: false, playable: [NATIVE_HLS] });
    await play(h);
    // Safari exposes the manifest's subtitle renditions as native text tracks.
    h.element.setTextTracks([
      { id: "sub-0", kind: "subtitles", label: "English", language: "en", mode: "disabled" },
    ]);

    const id = h.engine.getTracks().subtitle[0]?.id;
    expect(id).toBeDefined();
    await h.engine.selectSubtitleTrack(id ?? null);

    expect(h.element.textTrackAt(0)?.mode).toBe("showing");
  });
});

// --- Configuration the engine hands the library ---------------------------

describe("HlsPlaybackEngine library configuration", () => {
  it("bounds every retry the library is allowed", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    const config = FakeHls.configs[0];
    expect(config).toBeDefined();

    // hls.js's own defaults are finite but generous — six fragment retries behind
    // a backoff that doubles to eight seconds is most of a minute of spinner
    // before this engine is told the CDN is gone.
    expect(config?.manifestLoadPolicy?.default.errorRetry).toEqual({
      maxNumRetry: 2,
      retryDelayMs: 500,
      maxRetryDelayMs: 4_000,
    });
    expect(config?.playlistLoadPolicy?.default.errorRetry).toEqual({
      maxNumRetry: 2,
      retryDelayMs: 1_000,
      maxRetryDelayMs: 4_000,
    });
    expect(config?.fragLoadPolicy?.default.errorRetry).toEqual({
      maxNumRetry: 3,
      retryDelayMs: 1_000,
      maxRetryDelayMs: 4_000,
    });
  });

  it("sends complete policies, including the timeouts", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    const config = FakeHls.configs[0];
    // `mergeConfig` in hls.js merges one level deep, so a supplied policy
    // *replaces* the library's own. A policy without these would leave every
    // request with an undefined deadline.
    for (const policy of [
      config?.manifestLoadPolicy?.default,
      config?.playlistLoadPolicy?.default,
      config?.fragLoadPolicy?.default,
    ]) {
      expect(typeof policy?.maxLoadTimeMs).toBe("number");
      expect(typeof policy?.maxTimeToFirstByteMs).toBe("number");
      expect(policy?.timeoutRetry).not.toBeNull();
    }
  });

  it("lets the caller's own settings through", async () => {
    const h = harness({ engine: { config: { lowLatencyMode: true, backBufferLength: 90 } } });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    expect(FakeHls.configs[0]?.lowLatencyMode).toBe(true);
    expect(FakeHls.configs[0]?.backBufferLength).toBe(90);
  });

  it("gives the library the start position instead of seeking the element", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }), { startPosition: 42 });
    h.element.emitMetadata({ duration: 300 });

    // The library positions the `MediaSource` itself; a seek on an element whose
    // source has had nothing appended is refused by some browsers and fights the
    // library's positioning in the rest.
    expect(FakeHls.configs[0]?.startPosition).toBe(42);
    expect(h.element.currentTime).toBe(0);
  });

  it("omits the start position when there is none, leaving the library's default", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // `-1` in hls.js means "from the top, or the live edge" — an explicit 0 would
    // be a different instruction.
    expect("startPosition" in (FakeHls.configs[0] ?? {})).toBe(false);
  });

  it("prefers the load's start position over one baked into the app's config", async () => {
    const h = harness({ engine: { config: { startPosition: 10 } } });

    await h.engine.load(urlSource(STREAM, { origin: "url" }), { startPosition: 90 });

    expect(FakeHls.configs[0]?.startPosition).toBe(90);
  });
});

// --- Fatal failures -------------------------------------------------------

describe("HlsPlaybackEngine fatal errors", () => {
  it("classifies a manifest that could not be fetched as a network failure", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    // Three failures, because the first two are recovered: the classification is
    // only observable once the budget is spent.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      library(h).fail(
        fatal({ type: "networkError", details: "manifestLoadError", reason: "404 Not Found" }),
      );
    }

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("network");
    expect(reported?.retryable).toBe(true);
    expect(reported?.error.source).toBe(STREAM);
    expect(reported?.error.message).toContain("playlist");
    // The slug survives into the details, because the loader's own text is a
    // status line nobody can search for.
    expect(reported?.error.details.hlsDetail).toBe("manifestLoadError");
  });

  it("recovers in place from a transient failure rather than reporting it", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    library(h).fail(fatal({ type: "networkError", details: "fragLoadError" }));

    // Resuming, not restarting: a bare `startLoad` picks up where it stopped.
    expect(library(h).startCalls).toEqual([undefined]);
    expect(types(h.events)).not.toContain("error");
  });

  it("gives up after the retry budget and reports what happened", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      library(h).fail(fatal({ type: "networkError", details: "fragLoadError" }));
    }

    // Two recoveries, then the fourth failure is the user's to see.
    expect(library(h).startCalls).toHaveLength(2);
    expect(errorOf(h.events)?.error.message).toContain("segment");
    // Still retryable, so the UI can offer the manual retry the engine stopped
    // performing. The budget bounds the engine's loop, not the user's patience.
    expect(errorOf(h.events)?.retryable).toBe(true);
  });

  it("honours a caller's smaller budget", async () => {
    const h = harness({ engine: { recoveryAttempts: 1 } });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    library(h).fail(fatal({ type: "networkError", details: "fragLoadError" }));
    library(h).fail(fatal({ type: "networkError", details: "fragLoadError" }));

    expect(library(h).startCalls).toHaveLength(1);
    expect(errorOf(h.events)).toBeDefined();
  });

  it("does not recover at all when the budget is zero", async () => {
    const h = harness({ engine: { recoveryAttempts: 0 } });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    library(h).fail(fatal({ type: "networkError", details: "fragLoadError" }));

    expect(library(h).startCalls).toEqual([]);
    expect(errorOf(h.events)).toBeDefined();
  });

  it("never retries a codec the browser does not have", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    library(h).fail(fatal({ type: "mediaError", details: "bufferIncompatibleCodecsError" }));
    library(h).fail(fatal({ type: "mediaError", details: "bufferIncompatibleCodecsError" }));

    expect(library(h).recoveryCalls).toBe(0);
    expect(library(h).startCalls).toEqual([]);
    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("unsupported-format");
    expect(reported?.retryable).toBe(false);
  });

  it("never retries an unreadable playlist", async () => {
    const h = harness({ engine: { recoveryAttempts: 5 } });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    library(h).fail(fatal({ type: "mediaError", details: "fragParsingError" }));

    expect(library(h).recoveryCalls).toBe(0);
    expect(errorOf(h.events)?.error.kind).toBe("unsupported-format");
  });

  it("uses the library's own remedy for a buffer that stopped progressing", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    library(h).fail(fatal({ type: "mediaError", details: "bufferStalledError" }));

    expect(library(h).recoveryCalls).toBe(1);
    expect(types(h.events)).not.toContain("error");
  });

  it("treats a licence refusal as permanent", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    library(h).fail(fatal({ type: "keySystemError", details: "keySystemNoKeys" }));

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("permission");
    expect(reported?.retryable).toBe(false);
    expect(reported?.error.message).toContain("licence");
  });

  it("ignores the failures the library has already dealt with", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    library(h).fail({ fatal: false, type: "networkError", details: "fragLoadError" });

    expect(types(h.events)).not.toContain("error");
    expect(library(h).startCalls).toEqual([]);
  });

  it("survives a payload that is not an error at all", async () => {
    const h = harness();
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // A library the app supplies is not this package's to trust.
    library(h).fail(undefined);
    library(h).fail("hlsError");

    expect(types(h.events)).not.toContain("error");
  });

  it("leaves the error state carrying the stream that failed", async () => {
    const h = harness();
    h.events.length = 0;
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    library(h).fail(fatal({ type: "mediaError", details: "manifestParsingError" }));

    expect(h.engine.getState().status).toBe("error");
    // The source is what lets the UI offer to retry the thing the user chose.
    expect(payloadOf(h.events, "source-changed")?.source?.displayName).toBeTruthy();
  });

  it("spends a fresh budget on a new load", async () => {
    const h = harness({ engine: { recoveryAttempts: 1 } });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    const first = library(h);
    first.fail(fatal({ type: "networkError", details: "fragLoadError" }));
    first.fail(fatal({ type: "networkError", details: "fragLoadError" }));
    expect(first.startCalls).toHaveLength(1);

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    const second = library(h);
    second.fail(fatal({ type: "networkError", details: "fragLoadError" }));

    // The user asking for the stream again is a fresh intent.
    expect(second.startCalls).toHaveLength(1);
  });
});

// --- Variants -------------------------------------------------------------

const LADDER: readonly HlsLevelLike[] = [
  { width: 1920, height: 1080, bitrate: 5_000_000, frameRate: 25, url: ["https://cdn/1080.m3u8"] },
  { width: 1280, height: 720, bitrate: 2_500_000, url: ["https://cdn/720.m3u8"] },
];

describe("HlsPlaybackEngine qualities", () => {
  it("lists the ladder with the automatic entry first", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];

    const qualities = h.engine.getQualities();

    // Automatic is the state a fresh load is in, so it is the row the menu has
    // to be showing.
    expect(qualities[0]).toEqual({ id: AUTO_QUALITY_ID, label: "Auto", isAuto: true });
    expect(qualities.slice(1).map((quality) => quality.label)).toEqual(["1080p", "720p"]);
    expect(qualities[1]?.width).toBe(1920);
    expect(qualities[1]?.bitrate).toBe(5_000_000);
  });

  it("has nothing to list before a manifest has arrived", async () => {
    const h = harness();

    expect(h.engine.getQualities()).toEqual([]);

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    expect(h.engine.getQualities()).toEqual([]);
  });

  it("selects a variant by the id it published", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];

    await h.engine.selectQuality(h.engine.getQualities()[2]?.id ?? "");

    expect(instance.currentLevel).toBe(1);
  });

  it("restores automatic selection from either spelling", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];
    await h.engine.selectQuality("1");

    await h.engine.selectQuality(null);
    expect(instance.currentLevel).toBe(-1);

    await h.engine.selectQuality("1");
    await h.engine.selectQuality(AUTO_QUALITY_ID);
    expect(instance.currentLevel).toBe(-1);
  });

  it("ignores an id that names no variant", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];
    await h.engine.selectQuality("1");

    for (const bad of ["2", "9", "abc", "1abc", ""]) {
      await h.engine.selectQuality(bad);
    }

    // `parseInt` would read "1abc" as variant 1 and `Number("")` as variant 0,
    // which is how a stale id silently selects the wrong thing.
    expect(instance.currentLevel).toBe(1);
  });
});

// --- Tracks ---------------------------------------------------------------

const AUDIO_RENDITIONS: readonly HlsRenditionLike[] = [
  { id: 0, name: "English", lang: "en", default: true, groupId: "audio" },
  { id: 1, name: "Japanese", lang: "ja", groupId: "audio" },
];

const SUBTITLE_RENDITIONS: readonly HlsRenditionLike[] = [
  { id: 0, name: "English", lang: "en", default: true, url: "https://cdn/en.vtt" },
  { id: 1, name: "Forced", lang: "en", forced: true, url: "https://cdn/forced.vtt" },
];

describe("HlsPlaybackEngine tracks", () => {
  it("reports the ladder's best variant, frame rate and all", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];

    const video = h.engine.getTracks().video[0];

    expect(video?.width).toBe(1920);
    expect(video?.height).toBe(1080);
    // The manifest is the only place a browser-side probe can learn this, and it
    // is what makes frame stepping possible on a stream.
    expect(video?.frameRate).toBe(25);
    expect(video?.bitrate).toBe(5_000_000);
  });

  it("numbers audio and subtitle renditions separately from zero", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.audioTracks = [...AUDIO_RENDITIONS];
    instance.subtitleTracks = [...SUBTITLE_RENDITIONS];

    const tracks = h.engine.getTracks();

    // The index is the value the library's `audioTrack` / `subtitleTrack` take,
    // so each kind numbers its own list. A single combined numbering would put
    // the subtitles at 2 and 3 and select the wrong rendition.
    expect(tracks.audio.map((track) => track.index)).toEqual([0, 1]);
    expect(tracks.subtitle.map((track) => track.index)).toEqual([0, 1]);
    expect(tracks.audio[1]?.label).toBe("Japanese");
    expect(tracks.audio[1]?.language).toBe("ja");
    expect(tracks.subtitle[1]?.isForced).toBe(true);
  });

  it("selects an audio rendition through the library", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.audioTracks = [...AUDIO_RENDITIONS];
    h.events.length = 0;

    const japanese = h.engine.getTracks().audio[1]?.id ?? "";
    await h.engine.selectAudioTrack(japanese);

    expect(instance.audioTrack).toBe(1);
    expect(payloadOf(h.events, "track-changed")).toEqual({ kind: "audio", id: japanese });
  });

  it("selects a subtitle rendition and turns it back off", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.subtitleTracks = [...SUBTITLE_RENDITIONS];
    h.events.length = 0;

    const english = h.engine.getTracks().subtitle[0]?.id ?? "";
    await h.engine.selectSubtitleTrack(english);

    expect(instance.subtitleTrack).toBe(0);
    // Display is set *after* the track: the library ignores it while no track is
    // selected, so the reverse order would leave the subtitles hidden.
    expect(instance.subtitleDisplay).toBe(true);

    await h.engine.selectSubtitleTrack(null);

    expect(instance.subtitleTrack).toBe(-1);
    // The last event, not the first: an engine that reported the old track as
    // still selected would leave the menu showing subtitles that are off.
    expect(lastPayloadOf(h.events, "track-changed")).toEqual({ kind: "subtitle", id: null });
  });

  it("ignores an id that names no track", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.audioTracks = [...AUDIO_RENDITIONS];
    instance.subtitleTracks = [...SUBTITLE_RENDITIONS];
    await h.engine.selectAudioTrack(h.engine.getTracks().audio[1]?.id ?? "");
    h.events.length = 0;

    await h.engine.selectAudioTrack("audio:9:nope");
    await h.engine.selectSubtitleTrack("subtitle:9:nope");

    expect(instance.audioTrack).toBe(1);
    expect(instance.subtitleTrack).toBe(-1);
    expect(h.events).toEqual([]);
  });

  it("falls back to the browser's own tracks where the manifest lists none", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.audioTracks = [];
    h.element.setTextTracks([
      { id: "sidecar", kind: "subtitles", label: "Commentary", mode: "disabled" },
    ]);

    expect(h.engine.getTracks().audio).toEqual([]);
    expect(h.engine.getTracks().subtitle[0]?.label).toBe("Commentary");
  });

  it("lets a probe over the real bytes outrank the manifest", async () => {
    const h = harness();
    const instance = await stream(h);
    instance.levels = [...LADDER];

    h.engine.setTracks({
      video: [],
      audio: [
        {
          id: "audio:0:probed",
          type: "audio",
          index: 0,
          isDefault: true,
          isForced: false,
          codec: "FLAC",
        },
      ],
      subtitle: [],
      chapters: [],
    });

    const tracks = h.engine.getTracks();
    expect(tracks.audio[0]?.codec).toBe("FLAC");
    expect(tracks.video).toEqual([]);
  });
});

// --- Live -----------------------------------------------------------------

describe("HlsPlaybackEngine live streams", () => {
  it("reports a stream with no end as live and refuses a seek outside its window", async () => {
    const h = harness();
    await stream(h, Number.POSITIVE_INFINITY);

    expect(playbackDuration(h.engine.getState())).toBe(LIVE_DURATION);
    await expect(h.engine.seek(50)).rejects.toMatchObject({
      name: "MediaError",
      retryable: false,
    });
  });

  it("still allows a seek inside the DVR window the stream keeps", async () => {
    const h = harness();
    await stream(h, Number.POSITIVE_INFINITY);
    h.element.setSeekable([{ start: 100, end: 200 }]);

    await h.engine.seek(150);

    expect(h.element.currentTime).toBe(150);
  });

  it("announces the duration when a live stream ends and becomes seekable", async () => {
    const h = harness();
    await stream(h, Number.POSITIVE_INFINITY);
    h.events.length = 0;

    h.element.duration = 3600;
    h.element.fire("durationchange");

    expect(payloadOf(h.events, "duration-changed")).toEqual({ duration: 3600 });
  });
});

// --- Capabilities and teardown --------------------------------------------

describe("HlsPlaybackEngine capabilities", () => {
  it("names itself hls and keeps the base's answers", () => {
    const h = harness();
    const capabilities = h.engine.getCapabilities();

    expect(capabilities.id).toBe("hls");
    expect(capabilities.screenshot).toBe("supported");
    expect(capabilities.fullscreen).toBe("supported");
    expect(capabilities.rateRange).toEqual({ min: 0.0625, max: 16 });
  });

  it("offers track selection the element itself cannot report", async () => {
    const h = harness();
    await stream(h);

    // Chromium exposes no `audioTracks` on an element at all, so the base's
    // answer would be "unknown" — but the renditions are selected through the
    // library, which is why this engine can say yes.
    expect(h.element.audioTracks).toBeUndefined();
    expect(h.engine.getCapabilities().audioTrackSelection).toBe("supported");
    expect(h.engine.getCapabilities().subtitleTrackSelection).toBe("supported");
  });

  it("promises no variant selection where there is no library to select with", () => {
    const h = harness({ supported: false, playable: [NATIVE_HLS] });

    const capabilities = h.engine.getCapabilities();
    expect(capabilities.qualitySelection).toBe("unsupported");
    // The element's own lists are still selectable through the base engine.
    expect(capabilities.subtitleTrackSelection).toBe("supported");
  });
});

describe("HlsPlaybackEngine teardown", () => {
  it("destroys the library instance along with the engine", async () => {
    const h = harness();
    await stream(h);
    const instance = library(h);

    await h.engine.destroy();

    expect(instance.destroyCalls).toBe(1);
    expect(h.element.totalListeners).toBe(0);
  });

  it("is idempotent, library included", async () => {
    const h = harness();
    await stream(h);
    const instance = library(h);

    await h.engine.destroy();
    await h.engine.destroy();

    expect(instance.destroyCalls).toBe(1);
  });

  it("takes the library off the element before it is released", async () => {
    const h = harness();
    await stream(h);
    const instance = library(h);

    await h.engine.destroy();

    // Whatever the library fires on its way out cannot reach a state machine
    // that is being dismantled.
    expect(h.element.src).toBe("");
    expect(instance.destroyCalls).toBe(1);
  });

  it("names itself when a call arrives after destroy", async () => {
    const h = harness();
    await stream(h);
    await h.engine.destroy();

    // The engine wraps a web engine internally, so a leaked "web" here would
    // name the wrong object in a log from a Tauri session.
    await expect(h.engine.selectQuality("0")).rejects.toMatchObject({
      name: "MediaError",
      kind: "aborted",
      message: expect.stringContaining("hls"),
    });
    await expect(h.engine.selectSubtitleTrack(null)).rejects.toMatchObject({ kind: "aborted" });
    await expect(h.engine.load(urlSource(STREAM, { origin: "url" }))).rejects.toMatchObject({
      kind: "aborted",
    });
  });

  it("survives a library that throws on the way out", async () => {
    const h = harness();
    await stream(h);
    library(h).destroy = () => {
      throw new Error("the library was already gone");
    };

    // `destroy()` runs from unmount paths, where a throw takes the tree with it.
    await expect(h.engine.destroy()).resolves.toBeUndefined();
  });
});
