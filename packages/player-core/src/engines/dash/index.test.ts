import { blobSource, filePathSource, urlSource } from "@luma/media-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, PlayerEventName, PlayerEvents } from "../../events";
import { LIVE_DURATION, playbackDuration } from "../../state";
import {
  DashPlaybackEngine,
  createDashEngine,
  type DashEngineOptions,
  type DashErrorCodesLike,
  type DashFactoryLike,
  type DashListenerLike,
  type DashMediaPlayerLike,
  type DashPlayerLike,
  type DashRepresentationLike,
  type DashSettingsLike,
  type DashTrackLike,
} from ".";
import type { HTMLMediaElementLike } from "../web/element";
import { FakeCanvas, type FakeVideoElement, fakeVideoElement } from "../web/fake-media-element";

const STREAM = "https://example.com/stream/manifest.mpd";

// --- The injected library --------------------------------------------------

/**
 * The error codes, with the numbers dash.js 5.2 actually uses.
 *
 * Real numbers rather than invented ones: the engine is supposed to classify by
 * *reading* this table, so a fixture with made-up values would leave a
 * hard-coded constant passing every test. One test renumbers a code to prove the
 * read.
 */
const ERROR_CODES: DashErrorCodesLike = {
  MANIFEST_LOADER_LOADING_FAILURE_ERROR_CODE: 11,
  MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE: 10,
  MANIFEST_ERROR_ID_PARSE_CODE: 31,
  MANIFEST_ERROR_ID_NOSTREAMS_CODE: 32,
  MANIFEST_ERROR_ID_MULTIPLEXED_CODE: 34,
  XLINK_LOADER_LOADING_FAILURE_ERROR_CODE: 12,
  SEGMENT_BASE_LOADER_ERROR_CODE: 15,
  FRAGMENT_LOADER_LOADING_FAILURE_ERROR_CODE: 17,
  FRAGMENT_LOADER_NULL_REQUEST_ERROR_CODE: 18,
  URL_RESOLUTION_FAILED_GENERIC_ERROR_CODE: 19,
  TIME_SYNC_FAILED_ERROR_CODE: 16,
  DOWNLOAD_ERROR_ID_MANIFEST_CODE: 25,
  DOWNLOAD_ERROR_ID_CONTENT_CODE: 27,
  DOWNLOAD_ERROR_ID_INITIALIZATION_CODE: 28,
  DOWNLOAD_ERROR_ID_SIDX_CODE: 26,
  DOWNLOAD_ERROR_ID_XLINK_CODE: 29,
  TIMED_TEXT_ERROR_ID_PARSE_CODE: 33,
  CAPABILITY_MEDIASOURCE_ERROR_CODE: 23,
  MEDIASOURCE_TYPE_UNSUPPORTED_CODE: 35,
  MSS_UNSUPPORTED_CODEC_CODE: 201,
  MSS_NO_TFRF_CODE: 200,
  CAPABILITY_MEDIAKEYS_ERROR_CODE: 24,
  MEDIA_KEYERR_CODE: 100,
  MEDIA_KEY_MESSAGE_LICENSER_ERROR_CODE: 114,
  KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE: 112,
  APPEND_ERROR_CODE: 20,
  REMOVE_ERROR_CODE: 21,
  DATA_UPDATE_FAILED_ERROR_CODE: 22,
};

/** One call to `initialize`, recorded with the argument count it was made with. */
interface InitializeCall {
  readonly view: unknown;
  readonly source: string;
  readonly autoPlay: boolean;
  readonly startTime: number | string | undefined;
  /**
   * How many arguments were passed.
   *
   * Recorded because "no start time" and "start time 0" are different
   * instructions to the library — the first means "from the beginning or the
   * live edge", the second is a request to seek to zero, which a live stream
   * cannot honour — and only the count tells them apart.
   */
  readonly arity: number;
}

/**
 * A dash.js `MediaPlayerClass`, as far as this engine can tell.
 *
 * The commands are recorded rather than simulated: the library's own behaviour
 * is not this package's to test. The two *queries* are different — they model
 * the library's real guard, because the engine's handling of a query that throws
 * is engine behaviour.
 */
class FakeDashPlayer implements DashPlayerLike {
  /** Every call the engine made, in order. Cleared by tests that assert order. */
  readonly calls: string[] = [];
  readonly listeners = new Map<string, DashListenerLike[]>();
  readonly initializations: InitializeCall[] = [];
  /** Every settings object the engine wrote, in order. */
  readonly settings: DashSettingsLike[] = [];

  /** The video ladder, as the manifest declared it. */
  ladder: DashRepresentationLike[] = [];
  audioTracks: DashTrackLike[] = [];
  textTracks: DashTrackLike[] = [];

  /** The library's own track objects handed to `setCurrentTrack`, in order. */
  readonly selected: DashTrackLike[] = [];
  /** Every `enableText` argument, in order. */
  readonly textEnabled: boolean[] = [];
  /** Every manual representation selection, in order. */
  readonly chosen: { readonly type: string; readonly id: string }[] = [];

  destroyCalls = 0;

  /**
   * Force the queries to throw.
   *
   * The library's do, both before `initialize` and after `destroy`, and they
   * throw a *bare string* rather than an `Error` — which is the whole reason the
   * engine's guard catches anything at all instead of narrowing to `Error`.
   */
  queryThrows = false;
  private initialized = false;

  initialize(
    view: HTMLMediaElementLike,
    source: string,
    autoPlay: boolean,
    ...start: readonly (number | string)[]
  ): void {
    this.initialized = true;
    this.calls.push("initialize");
    this.initializations.push({
      view,
      source,
      autoPlay,
      startTime: start[0],
      arity: 3 + start.length,
    });
  }

  destroy(): void {
    this.destroyCalls += 1;
    this.calls.push("destroy");
    // As the real one leaves matters: everything that reads the manifest is
    // unavailable afterwards.
    this.initialized = false;
  }

  on(event: string, listener: DashListenerLike): void {
    const set = this.listeners.get(event) ?? [];
    set.push(listener);
    this.listeners.set(event, set);
  }

  updateSettings(settings: DashSettingsLike): void {
    this.calls.push("updateSettings");
    this.settings.push(settings);
  }

  getRepresentationsByType(type: string): readonly DashRepresentationLike[] {
    this.guard();
    this.calls.push(`getRepresentationsByType:${type}`);
    return type === "video" ? this.ladder : [];
  }

  setRepresentationForTypeById(type: string, id: string, _forceReplace?: boolean): void {
    this.calls.push(`setRepresentationForTypeById:${id}`);
    this.chosen.push({ type, id });
  }

  getTracksFor(type: string): readonly DashTrackLike[] {
    this.guard();
    this.calls.push(`getTracksFor:${type}`);
    if (type === "audio") return this.audioTracks;
    if (type === "text") return this.textTracks;
    return [];
  }

  setCurrentTrack(track: DashTrackLike): void {
    this.calls.push(`setCurrentTrack:${String(track.id)}`);
    this.selected.push(track);
  }

  enableText(enable: boolean): boolean {
    this.calls.push(`enableText:${String(enable)}`);
    this.textEnabled.push(enable);
    return enable;
  }

  /** Report a failure, the way the library's emitter does. */
  fail(payload: unknown, event = "error"): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(payload);
  }

  private guard(): void {
    if (!this.initialized || this.queryThrows) {
      throw "You must first call initialize() function before calling this function.";
    }
  }
}

/**
 * `MediaPlayer`, which is a function carrying statics rather than a class.
 *
 * Built as one because that is what the app injects: `MediaPlayer()` returns the
 * factory and `create()` makes the player, so a double that were merely an
 * object would not exercise the same call path — the callability is half of the
 * seam, as are the `events` and `errors` tables hanging off it.
 */
interface FakeDashNamespace {
  (): DashFactoryLike;
  events: { ERROR: string } | undefined;
  errors: DashErrorCodesLike | undefined;
  readonly instances: FakeDashPlayer[];
}

const FakeDash: FakeDashNamespace = Object.assign(
  function mediaPlayer(): DashFactoryLike {
    return {
      create: () => {
        const player = new FakeDashPlayer();
        // Registered here rather than in the constructor, because this is where
        // the library's own factory makes one and the engine's call to `create`
        // is the thing under test.
        FakeDash.instances.push(player);
        return player;
      },
    };
  },
  {
    events: { ERROR: "error" } as { ERROR: string } | undefined,
    errors: ERROR_CODES as DashErrorCodesLike | undefined,
    instances: [] as FakeDashPlayer[],
  },
);

/** The player the engine is most recently working with. */
function library(h: Harness): FakeDashPlayer {
  const player = FakeDash.instances.at(-1);
  if (player === undefined) throw new Error("no dash player was created");
  return player;
}

/**
 * A namespace carrying only what a test cares about.
 *
 * Used for the cases where the library is not the double above: a build that
 * renamed its failure event, one that publishes no event table at all, and one
 * whose error codes have moved — the last of which is how a hard-coded constant
 * would be caught.
 */
function namespaceWith(parts: {
  readonly events?: { readonly ERROR?: string };
  readonly errors?: DashErrorCodesLike;
}): { readonly dash: DashMediaPlayerLike; readonly player: () => FakeDashPlayer } {
  let created: FakeDashPlayer | undefined;
  const dash = Object.assign(
    (): DashFactoryLike => ({
      create: () => {
        created = new FakeDashPlayer();
        return created;
      },
    }),
    parts.events === undefined ? {} : { events: parts.events },
    parts.errors === undefined ? {} : { errors: parts.errors },
  );

  return {
    dash,
    player: () => {
      if (created === undefined) throw new Error("no dash player was created");
      return created;
    },
  };
}

// --- Harness ---------------------------------------------------------------

interface Harness {
  readonly element: FakeVideoElement;
  readonly engine: DashPlaybackEngine;
  readonly events: PlayerEvent[];
}

function harness(
  options: {
    readonly dash?: DashMediaPlayerLike;
    readonly engine?: Partial<Omit<DashEngineOptions, "dash" | "element">>;
  } = {},
): Harness {
  const element = fakeVideoElement();
  const engine = createDashEngine({
    dash: options.dash ?? FakeDash,
    element,
    // Without this the capabilities answer for screenshots is "unsupported":
    // the base engine only claims it when it has a canvas factory, and Node has
    // no `document` to build one from.
    createCanvas: () => new FakeCanvas(),
    ...options.engine,
  });
  const events: PlayerEvent[] = [];
  engine.subscribe((event) => {
    events.push(event);
  });
  return { element, engine, events };
}

/** Load a stream, bring its metadata in, and hand back the library player. */
async function stream(h: Harness, duration = 300): Promise<FakeDashPlayer> {
  await h.engine.load(urlSource(STREAM, { origin: "url" }));
  h.element.emitMetadata({ duration, width: 1920, height: 1080 });
  return library(h);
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
 * Separate from `payloadOf` because a sequence of selections produces a sequence
 * of events, and the one that matters is the last — asserting on the first would
 * pass for an engine that never emitted the second.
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

beforeEach(() => {
  FakeDash.events = { ERROR: "error" };
  FakeDash.errors = ERROR_CODES;
  FakeDash.instances.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

// --- How the library is driven ---------------------------------------------

describe("DashPlaybackEngine library selection", () => {
  it("drives the element through dash.js rather than pointing it at the manifest", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    const player = library(h);
    expect(FakeDash.instances).toHaveLength(1);
    expect(player.initializations[0]?.view).toBe(h.element);
    expect(player.initializations[0]?.source).toBe(STREAM);
    // The whole point of the library: it owns the element's `MediaSource`, so
    // the engine must not *also* point the element at the manifest URL.
    expect(h.element.src).toBe("");
  });

  it("never asks the library to autoplay", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }), { autoplay: false });
    expect(library(h).initializations[0]?.autoPlay).toBe(false);

    // Even when the caller asked for autoplay: `play()` on the element is what
    // starts this engine, and it is where the autoplay-policy refusal is handled.
    // A player told to autoplay would call `play()` itself, out of order and
    // without that handling.
    const second = harness();
    await second.engine.load(urlSource(STREAM, { origin: "url" }), { autoplay: true });
    expect(library(second).initializations[0]?.autoPlay).toBe(false);
  });

  it("creates one player per element, tearing the previous one down", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // Two players on one element both claim its `MediaSource`, and the loser
    // keeps fetching segments nothing will ever play.
    expect(FakeDash.instances).toHaveLength(2);
    expect(FakeDash.instances[0]?.destroyCalls).toBe(1);
    expect(FakeDash.instances[1]?.destroyCalls).toBe(0);
  });

  it("hands the library a URL, including for a source that had none", async () => {
    const h = harness();

    await h.engine.load(blobSource(new Blob(["mpd"]), { origin: "drop", displayName: "film.mpd" }));

    // A blob has no URL of its own; the base engine turns it into an object URL
    // and the library fetches from that like any other.
    expect(library(h).initializations[0]?.source).toMatch(/^blob:/);
  });

  it("refuses a source no browser can fetch, before the library sees it", async () => {
    const h = harness();

    await expect(
      h.engine.load(filePathSource("/movies/film.mpd", { origin: "picker" })),
    ).rejects.toMatchObject({ name: "MediaError" });

    // No player at all: handing the library a path it cannot resolve would turn
    // a wiring problem into a stream that mysteriously fails to load.
    expect(FakeDash.instances).toHaveLength(0);
    expect(h.engine.getState().status).toBe("error");
  });

  it("rejects a missing MediaPlayer factory where the wiring was made", () => {
    expect(() =>
      createDashEngine({
        dash: {} as unknown as DashEngineOptions["dash"],
        element: fakeVideoElement(),
      }),
    ).toThrow(TypeError);
  });

  it("subscribes to the failure event name the namespace publishes", async () => {
    const custom = namespaceWith({ events: { ERROR: "customError" } });
    const h = harness({ dash: custom.dash });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    custom.player().fail({ error: "capability" }, "customError");

    expect(custom.player().listeners.has("customError")).toBe(true);
    expect(errorOf(h.events)?.error.kind).toBe("unsupported-format");
  });

  it("falls back to the conventional name when the namespace carries none", async () => {
    // A wrapped or bundled build may hand over a namespace without the statics.
    const bare = namespaceWith({ errors: ERROR_CODES });
    const h = harness({ dash: bare.dash });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    bare.player().fail({ error: "capability" });

    expect(errorOf(h.events)?.error.kind).toBe("unsupported-format");
  });

  it("subscribes to failures and to nothing else", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // dash.js emits a long list of progress events — manifest parsed, fragment
    // buffered, buffer level updated — and every one of them has an element
    // event that means the same thing to a user. The element stays the only
    // source of transport truth; the library is heard from for failures.
    expect([...library(h).listeners.keys()]).toEqual(["error"]);
  });

  it("gives back the element the caller supplied", async () => {
    const h = harness();

    expect(h.engine.getElement()).toBe(h.element);
  });

  it("stops listening to a player it has replaced", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    const first = library(h);
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.events.length = 0;

    // The first player is gone; a failure it reports on its way out is about the
    // stream the user has left, and reporting it would put an error over the one
    // that is loading perfectly well.
    first.fail({ error: "capability" });

    expect(types(h.events)).not.toContain("error");
    expect(h.engine.getState().status).not.toBe("error");
  });
});

// --- What the library is told to do ----------------------------------------

describe("DashPlaybackEngine library configuration", () => {
  it("bounds every retry the library is allowed, before it starts loading", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    const player = library(h);
    // Settings first: the manifest fetch `initialize` is about to start is the
    // request most likely to fail, and a policy applied afterwards would cover
    // every request except that one.
    expect(player.calls).toEqual(["updateSettings", "initialize"]);

    // dash.js's own defaults are three attempts at the manifest and three at
    // every segment, which is most of a minute of spinner before this engine
    // hears about a CDN that has gone away. The brief requires a bounded wait
    // ending in a visible failure.
    expect(player.settings[0]).toMatchObject({
      streaming: {
        retryAttempts: {
          MPD: 2,
          MediaSegment: 3,
          InitializationSegment: 3,
          license: 1,
          other: 2,
        },
        retryIntervals: {
          MPD: 500,
          MediaSegment: 1_000,
          license: 1_000,
        },
      },
    });
  });

  it("merges rather than replaces, so a partial object is enough", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // hls.js's `mergeConfig` is one level deep and forced that engine to restate
    // a whole load policy; dash.js's `updateSettings` updates only what it is
    // given, so the retry table can be narrowed without naming the timeouts.
    const settings = library(h).settings[0];
    expect(settings?.streaming).not.toHaveProperty("buffer");
    expect(settings?.streaming).not.toHaveProperty("liveDelay");
  });

  it("lets the caller's own settings through", async () => {
    const h = harness({
      engine: { config: { streaming: { liveDelay: 6 }, debug: { logLevel: 0 } } },
    });

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    expect(library(h).settings[0]).toMatchObject({
      streaming: { liveDelay: 6, retryAttempts: { MPD: 2 } },
      debug: { logLevel: 0 },
    });
  });

  it("gives the library the start position instead of seeking the element", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }), { startPosition: 42.5 });
    h.element.emitMetadata({ duration: 300 });

    // The player positions the stream itself; a seek on an element whose source
    // has had nothing appended is refused by some browsers and fights the
    // player's positioning in the rest.
    expect(library(h).initializations[0]?.startTime).toBe(42.5);
    expect(h.element.currentTime).toBe(0);
  });

  it("omits the start position when there is none, rather than passing zero", async () => {
    const h = harness();

    await h.engine.load(urlSource(STREAM, { origin: "url" }));

    // An absent start means "from the beginning, or the live edge"; a literal 0
    // is a request to seek to zero, which a live stream cannot honour.
    expect(library(h).initializations[0]?.arity).toBe(3);

    const zeroed = harness();
    await zeroed.engine.load(urlSource(STREAM, { origin: "url" }), { startPosition: 0 });
    expect(library(zeroed).initializations[0]?.arity).toBe(3);
  });
});

// --- Failures --------------------------------------------------------------

describe("DashPlaybackEngine failures", () => {
  it("classifies a capability failure as a format the runtime cannot play", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: "capability" });

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("unsupported-format");
    // Permanent by policy: the same browser gives the same answer about the same
    // manifest, so asking again only wastes the user's time.
    expect(reported?.retryable).toBe(false);
    expect(reported?.error.message).toContain("browser");
    expect(reported?.error.details.dash).toBe("capability");
  });

  it("classifies a download failure through the network classifier", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({
      error: "download",
      event: { id: "frag-7", url: "https://cdn.example.com/seg-7.m4s" },
    });

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("network");
    // Transient, so the UI can offer the retry this engine has chosen not to
    // perform silently — see the next test.
    expect(reported?.retryable).toBe(true);
    expect(reported?.error.source).toBe(STREAM);
    expect(reported?.error.details.dashUrl).toBe("https://cdn.example.com/seg-7.m4s");
  });

  it("reports a transient failure rather than restarting the stream", async () => {
    const h = harness();
    const player = await stream(h);
    h.events.length = 0;

    player.fail({ error: "download", event: { url: "https://cdn/seg.m4s" } });

    // The HLS engine recovers in place because hls.js offers two cheap, narrow
    // remedies. dash.js has none: re-attaching the source re-runs manifest
    // loading, rebuilds every buffer and re-seeks — a restart behind a spinner,
    // not a retry. The failure is surfaced instead, with `retryable` set.
    expect(player.initializations).toHaveLength(1);
    expect(player.calls).not.toContain("destroy");
    expect(errorOf(h.events)?.retryable).toBe(true);
  });

  it("classifies a manifest it could not read as a permanent failure", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: { code: 10 } });

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("unsupported-format");
    expect(reported?.retryable).toBe(false);
    // The number survives into the details: it is what a bug report can carry.
    expect(reported?.error.details.dashCode).toBe(10);
  });

  it("reads the codes off the library rather than hard-coding them", async () => {
    const renumbered = namespaceWith({
      errors: { ...ERROR_CODES, MANIFEST_LOADER_PARSING_FAILURE_ERROR_CODE: 777 },
    });
    const h = harness({ dash: renumbered.dash });
    await h.engine.load(urlSource(STREAM, { origin: "url" }));
    h.element.emitMetadata({ duration: 300 });

    renumbered.player().fail({ error: { code: 777 } });

    expect(errorOf(h.events)?.error.kind).toBe("unsupported-format");
  });

  it("classifies a network code as a transport failure", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: { code: 11 } });

    expect(errorOf(h.events)?.error.kind).toBe("network");
    expect(errorOf(h.events)?.retryable).toBe(true);
  });

  it("classifies a failed buffer append as a decode failure", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: { code: 20, message: "Failed to execute appendBuffer" } });

    const reported = errorOf(h.events);
    // The bytes arrived and the browser accepted the format, so this is the one
    // media failure a retry can genuinely fix.
    expect(reported?.error.kind).toBe("decode");
    expect(reported?.error.message).toBe("Failed to execute appendBuffer");
  });

  it("classifies an unreadable subtitle track as a subtitle failure", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: "cc" });

    expect(errorOf(h.events)?.error.kind).toBe("subtitle-parse");
  });

  it("tells the user the stream is protected when the licence is refused", async () => {
    const h = harness();
    await stream(h);

    // Both spellings: the tag, which names the family, and a numbered code,
    // which does not — and there are fifteen of those.
    library(h).fail({ error: { code: 114 } });
    expect(errorOf(h.events)?.error.kind).toBe("permission");
    expect(errorOf(h.events)?.error.message).toContain("licence");
    expect(errorOf(h.events)?.retryable).toBe(false);

    h.events.length = 0;
    library(h).fail({ error: "key_message" });
    expect(errorOf(h.events)?.error.message).toContain("licence");
  });

  it("never retries a licence the provider refused", async () => {
    const h = harness();
    await stream(h);
    h.events.length = 0;

    library(h).fail({ error: { code: 100 } });

    expect(errorOf(h.events)?.retryable).toBe(false);
  });

  it("does not guess at a failure it cannot classify", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: { code: 999_999 } });

    const reported = errorOf(h.events);
    expect(reported?.error.kind).toBe("unknown");
    // An unclassified failure is not retried: the library does not know what
    // went wrong either, so a second attempt is a guess.
    expect(reported?.retryable).toBe(false);
    // And the number is still in the message, because a diagnosable error is
    // worth more than a vague one.
    expect(reported?.error.message).toContain("999999");
  });

  it("ignores a payload that carries no failure at all", async () => {
    const h = harness();
    await stream(h);
    h.events.length = 0;

    // A library the app supplies is not this package's to trust.
    library(h).fail(undefined);
    library(h).fail("error");
    library(h).fail({ event: {} });

    expect(types(h.events)).not.toContain("error");
  });

  it("keeps the URL of a failure that names nothing else", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ event: { url: "https://cdn/segment.m4s" } });

    // A payload with only a URL is still diagnosable, which is the point of
    // keeping it.
    expect(errorOf(h.events)?.error.details.dashUrl).toBe("https://cdn/segment.m4s");
  });

  it("leaves the error state carrying the stream that failed", async () => {
    const h = harness();
    await stream(h);

    library(h).fail({ error: "manifestError" });

    expect(h.engine.getState().status).toBe("error");
    // The source is what lets the UI offer to retry the thing the user chose.
    expect(payloadOf(h.events, "source-changed")?.source?.displayName).toBeTruthy();
  });
});

// --- The ladder ------------------------------------------------------------

const LADDER: readonly DashRepresentationLike[] = [
  {
    id: "v-1080",
    bandwidth: 5_000_000,
    width: 1920,
    height: 1080,
    frameRate: 25,
    codecs: "avc1.640028",
  },
  { id: "v-720", bandwidth: 2_500_000, width: 1280, height: 720, codecs: "avc1.4d401f" },
];

describe("DashPlaybackEngine qualities", () => {
  it("lists the ladder with the automatic entry first", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    const qualities = h.engine.getQualities();

    expect(qualities[0]).toEqual({ id: "auto", label: "Auto", isAuto: true });
    expect(qualities.slice(1).map((quality) => quality.label)).toEqual(["1080p", "720p"]);
    expect(qualities[1]?.width).toBe(1920);
    expect(qualities[1]?.bitrate).toBe(5_000_000);
  });

  it("keys the ladder by the library's own representation id", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    // Not a position: an MPD is refreshed periodically, and a position is only
    // meaningful within one revision of it. The id survives a refresh, which is
    // what makes a stored preference worth storing.
    expect(h.engine.getQualities()[1]?.id).toBe("v-1080");
  });

  it("falls back to the bitrate where a representation declares no size", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [{ id: "a-128", bandwidth: 128_000 }];

    // An audio-only ladder has no resolution at all, and "Variant 1" is not a
    // menu entry a person can choose between.
    expect(h.engine.getQualities()[1]?.label).toBe("0.1 Mbps");
  });

  it("has nothing to list before a manifest has arrived", async () => {
    const h = harness();

    expect(h.engine.getQualities()).toEqual([]);

    const player = await stream(h);
    expect(h.engine.getQualities()).toEqual([]);

    player.ladder = [...LADDER];
    expect(h.engine.getQualities()).toHaveLength(3);
  });

  it("switches automatic selection off before choosing manually", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];
    player.calls.length = 0;

    await h.engine.selectQuality("v-720");

    // This order, and only this order: dash.js documents that a manually chosen
    // representation "will be overwritten by the ABR rules unless
    // autoSwitchBitrate is set to false", so switching the ABR off *after* the
    // choice hands the controller a free tick to undo it. The ladder query that
    // validates the id precedes both.
    expect(player.calls.slice(-2)).toEqual([
      "updateSettings",
      "setRepresentationForTypeById:v-720",
    ]);
    expect(player.settings.at(-1)).toEqual({
      streaming: { abr: { autoSwitchBitrate: { video: false } } },
    });
    expect(player.chosen).toEqual([{ type: "video", id: "v-720" }]);
  });

  it("restores automatic selection from either spelling", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    for (const spelling of [null, "auto"]) {
      player.calls.length = 0;
      await h.engine.selectQuality(spelling);

      expect(player.settings.at(-1)).toEqual({
        streaming: { abr: { autoSwitchBitrate: { video: true } } },
      });
      // Only the switch: the library keeps its own last choice and returns to it
      // when automatic selection resumes, so clearing the representation would
      // be a second, contradictory instruction.
      expect(player.calls).toEqual(["updateSettings"]);
      expect(player.chosen).toEqual([]);
    }
  });

  it("ignores an id that names no representation, without touching the ABR", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];
    player.calls.length = 0;
    player.settings.length = 0;

    await h.engine.selectQuality("v-4320");
    await h.engine.selectQuality("");

    // Nothing was written: a stale id validated *after* the ABR switch would
    // leave automatic selection off and the user pinned to whatever the last
    // stream chose.
    expect(player.settings).toEqual([]);
    expect(player.chosen).toEqual([]);
  });

  it("keeps working with a player whose queries refuse to answer", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];
    player.queryThrows = true;
    player.calls.length = 0;

    // dash.js throws a bare string from its queries before a manifest is
    // initialized and after teardown; a menu that rendered through `getQualities`
    // must not take the view down with it.
    expect(h.engine.getQualities()).toEqual([]);
    await expect(h.engine.selectQuality("v-720")).resolves.toBeUndefined();
    expect(player.calls).toEqual([]);
  });
});

// --- Tracks ----------------------------------------------------------------

const AUDIO: readonly DashTrackLike[] = [
  {
    id: "aud-en",
    type: "audio",
    lang: "en",
    labels: [{ text: "English" }],
    roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "main" }],
  },
  { id: "aud-ja", type: "audio", lang: "ja", labels: [{ text: "Japanese" }] },
];

const TEXT: readonly DashTrackLike[] = [
  {
    id: "sub-en",
    type: "text",
    lang: "en",
    labels: [{ text: "English" }],
    roles: [{ value: "main" }],
  },
  {
    id: "sub-forced",
    type: "text",
    lang: "en",
    labels: [{ text: "Forced" }],
    roles: [{ value: "forced-subtitle" }],
  },
];

describe("DashPlaybackEngine tracks", () => {
  it("reports the ladder's best representation, frame rate and all", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    const video = h.engine.getTracks().video[0];

    expect(video?.width).toBe(1920);
    expect(video?.height).toBe(1080);
    // The manifest is the only place a browser-side probe can learn this, and it
    // is what makes frame stepping possible on a stream.
    expect(video?.frameRate).toBe(25);
    expect(video?.bitrate).toBe(5_000_000);
  });

  it("numbers audio and subtitle tracks separately from zero", async () => {
    const h = harness();
    const player = await stream(h);
    player.audioTracks = [...AUDIO];
    player.textTracks = [...TEXT];

    const tracks = h.engine.getTracks();

    expect(tracks.audio.map((track) => track.index)).toEqual([0, 1]);
    expect(tracks.subtitle.map((track) => track.index)).toEqual([0, 1]);
    expect(tracks.audio[1]?.label).toBe("Japanese");
    expect(tracks.audio[1]?.language).toBe("ja");
  });

  it("takes the default and forced flags from the manifest's roles", async () => {
    const h = harness();
    const player = await stream(h);
    player.audioTracks = [...AUDIO];
    player.textTracks = [...TEXT];

    const tracks = h.engine.getTracks();

    // DASH expresses both with `<Role>`, and reading them is the only way to
    // know which track a player should start on.
    expect(tracks.audio[0]?.isDefault).toBe(true);
    expect(tracks.subtitle[0]?.isDefault).toBe(true);
    expect(tracks.subtitle[1]?.isForced).toBe(true);
  });

  it("hands the library back its own track object", async () => {
    const h = harness();
    const player = await stream(h);
    player.audioTracks = [...AUDIO];
    player.calls.length = 0;

    // The id a caller holds is the published one, built by the shared probe; the
    // library indexes its state by its *own* ids, so selection has to cross
    // between the two rather than pass one off as the other.
    const published = h.engine.getTracks().audio[1]?.id ?? "";
    expect(published).toContain(":1:");

    await h.engine.selectAudioTrack(published);

    expect(player.selected).toHaveLength(1);
    expect(player.selected[0]).toBe(player.audioTracks[1]);
    expect(payloadOf(h.events, "track-changed")).toEqual({ kind: "audio", id: published });
  });

  it("enables text before selecting a subtitle track", async () => {
    const h = harness();
    const player = await stream(h);
    player.textTracks = [...TEXT];
    const published = h.engine.getTracks().subtitle[1]?.id ?? "";
    player.calls.length = 0;

    await h.engine.selectSubtitleTrack(published);

    // This order: rendering requires text to be enabled at all, so selecting
    // first and enabling second would leave the menu showing a subtitle track
    // the renderer has not been told to draw. The trailing query is `trackBy`
    // resolving the published id to the library's own track.
    expect(player.calls.slice(-2)).toEqual(["enableText:true", "setCurrentTrack:sub-forced"]);
    expect(player.selected[0]).toBe(player.textTracks[1]);
  });

  it("turns subtitles off through the enable switch", async () => {
    const h = harness();
    const player = await stream(h);
    player.textTracks = [...TEXT];
    await h.engine.selectSubtitleTrack(h.engine.getTracks().subtitle[0]?.id ?? "");
    player.calls.length = 0;

    await h.engine.selectSubtitleTrack(null);

    // The API has an "enable text" switch rather than an "off" track, and a
    // track selection is not a substitute for it.
    expect(player.calls).toEqual(["enableText:false"]);
    expect(player.selected).toHaveLength(1);
    expect(lastPayloadOf(h.events, "track-changed")).toEqual({ kind: "subtitle", id: null });
  });

  it("ignores an id that names no track", async () => {
    const h = harness();
    const player = await stream(h);
    player.audioTracks = [...AUDIO];
    player.textTracks = [...TEXT];
    await h.engine.selectAudioTrack(h.engine.getTracks().audio[1]?.id ?? "");
    h.events.length = 0;
    player.calls.length = 0;

    await h.engine.selectAudioTrack("audio:9:nope");
    await h.engine.selectSubtitleTrack("subtitle:9:nope");

    expect(player.selected).toHaveLength(1);
    expect(h.events).toEqual([]);
    // Queries only, and no command: an id that matches nothing must not reach
    // the library as an instruction.
    expect(player.calls.filter((call) => !call.startsWith("get"))).toEqual([]);
  });

  it("falls back to the browser's own tracks where the manifest lists none", async () => {
    const h = harness();
    const player = await stream(h);
    player.audioTracks = [];
    player.textTracks = [];
    h.element.setTextTracks([
      { id: "sidecar", kind: "subtitles", label: "Commentary", mode: "disabled" },
    ]);

    expect(h.engine.getTracks().audio).toEqual([]);
    expect(h.engine.getTracks().subtitle[0]?.label).toBe("Commentary");
  });

  it("steps a frame with the frame rate the manifest declared", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    await h.engine.stepFrames(1);

    // The whole reason the manifest is probed at all: no browser reports a frame
    // rate, so without the ladder this would refuse — see `stepFrames`. A frame
    // at the ladder's 25 fps.
    expect(h.element.currentTime).toBeCloseTo(1 / 25, 5);
  });

  it("lets a probe over the real bytes outrank the manifest", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];

    h.engine.setTracks({
      video: [],
      audio: [
        {
          id: "audio:0:probed",
          type: "audio",
          index: 0,
          isDefault: true,
          isForced: false,
          codec: "E-AC-3",
        },
      ],
      subtitle: [],
      chapters: [],
    });

    const tracks = h.engine.getTracks();
    expect(tracks.audio[0]?.codec).toBe("E-AC-3");
    expect(tracks.video).toEqual([]);
  });
});

// --- Live ------------------------------------------------------------------

describe("DashPlaybackEngine live streams", () => {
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

  it("describes a live manifest without inventing a duration", async () => {
    const h = harness();
    const player = await stream(h, Number.POSITIVE_INFINITY);
    player.ladder = [...LADDER];

    // The manifest carries no length for a live stream, and a probe that
    // reported one would put a scrubber on a stream that cannot be scrubbed.
    const tracks = h.engine.getTracks();
    expect(tracks.video[0]?.width).toBe(1920);
    expect(playbackDuration(h.engine.getState())).toBe(LIVE_DURATION);
  });
});

// --- Capabilities and teardown --------------------------------------------

describe("DashPlaybackEngine capabilities", () => {
  it("names itself dash and promises what the library provides", () => {
    const h = harness();
    const capabilities = h.engine.getCapabilities();

    expect(capabilities.id).toBe("dash");
    // Unconditional, unlike the HLS engine's: there is no fallback path here
    // that could leave a ladder present but unselectable.
    expect(capabilities.qualitySelection).toBe("supported");
    // Chromium exposes no `audioTracks` on an element at all, so the base's
    // answer would be "unknown" for tracks the library can select perfectly well.
    expect(h.element.audioTracks).toBeUndefined();
    expect(capabilities.audioTrackSelection).toBe("supported");
    expect(capabilities.subtitleTrackSelection).toBe("supported");
  });

  it("keeps the base's answers for everything the element does", () => {
    const h = harness();
    const capabilities = h.engine.getCapabilities();

    expect(capabilities.screenshot).toBe("supported");
    expect(capabilities.fullscreen).toBe("supported");
    expect(capabilities.rateRange).toEqual({ min: 0.0625, max: 16 });
  });
});

describe("DashPlaybackEngine teardown", () => {
  it("destroys the player along with the engine", async () => {
    const h = harness();
    const player = await stream(h);

    await h.engine.destroy();

    expect(player.destroyCalls).toBe(1);
    expect(h.element.totalListeners).toBe(0);
  });

  it("is idempotent, player included", async () => {
    const h = harness();
    const player = await stream(h);

    await h.engine.destroy();
    await h.engine.destroy();

    expect(player.destroyCalls).toBe(1);
  });

  it("takes the player off the element before the element is released", async () => {
    const h = harness();
    const player = await stream(h);

    await h.engine.destroy();

    // Whatever the library fires on its way out cannot reach a state machine
    // that is being dismantled.
    expect(h.element.src).toBe("");
    expect(player.calls.filter((call) => call === "destroy")).toHaveLength(1);
  });

  it("names itself when a call arrives after destroy", async () => {
    const h = harness();
    await stream(h);
    await h.engine.destroy();

    // The engine wraps a web engine internally, so a leaked "web" here would
    // name the wrong object in a log from a Tauri session.
    await expect(h.engine.selectQuality("v-720")).rejects.toMatchObject({
      name: "MediaError",
      kind: "aborted",
      message: expect.stringContaining("dash"),
    });
    await expect(h.engine.selectAudioTrack("aud-en")).rejects.toMatchObject({ kind: "aborted" });
    await expect(h.engine.selectSubtitleTrack(null)).rejects.toMatchObject({ kind: "aborted" });
    await expect(h.engine.load(urlSource(STREAM, { origin: "url" }))).rejects.toMatchObject({
      kind: "aborted",
    });
  });

  it("asks a destroyed library for nothing", async () => {
    const h = harness();
    const player = await stream(h);
    player.ladder = [...LADDER];
    await h.engine.destroy();
    player.calls.length = 0;

    // The player is gone from the engine's point of view, so nothing queries it
    // and nothing throws.
    expect(h.engine.getQualities()).toEqual([]);
    expect(h.engine.getTracks()).toBeDefined();
    expect(player.calls).toEqual([]);
  });

  it("survives a player that throws on the way out", async () => {
    const h = harness();
    const player = await stream(h);
    player.destroy = () => {
      throw new Error("the player was already gone");
    };

    // `destroy()` runs from unmount paths, where a throw takes the tree with it.
    await expect(h.engine.destroy()).resolves.toBeUndefined();
  });
});
