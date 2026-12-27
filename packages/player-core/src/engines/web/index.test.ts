import {
  type FileSystemFileHandleLike,
  type MediaTracks,
  type ResolvedSource,
  MediaError,
  blobSource,
  fileHandleSource,
  filePathSource,
  memorySource,
  playlistEntrySource,
  urlSource,
} from "@luma/media-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, PlayerEventName, PlayerEvents } from "../../events";
import { LIVE_DURATION, isLive, playbackDuration, playbackPosition } from "../../state";
import { CAPTURE_FAILURE_MESSAGES } from "../../engine";
import { WebPlaybackEngine, type LocalSourceResolver, createWebEngine } from ".";
import type { HTMLCanvasElementLike, HTMLMediaElementLike, TextTrackLike } from "./element";
import {
  FakeCanvas,
  type FakeVideoElement,
  audioTrack,
  fakeAudioElement,
  fakeVideoElement,
  mediaElementError,
  notAllowedError,
  securityError,
  settle,
  textTrack,
} from "./fake-media-element";

const FILM = "https://example.com/film.mp4";

// --- The element seam ------------------------------------------------------
//
// These assertions are compile-time: they fail `tsc`, not a test run, and that
// is the point. `HTMLMediaElementLike` is a *hand-written* structural interface,
// so the only thing stopping it from drifting away from the real DOM — and
// turning every browser into a runtime surprise — is that a real element is
// assignable to it. Nothing else in the repository checks this.
type Assignable<To, From extends To> = From;

/** A real `<video>`, `<audio>`, canvas and track list all satisfy the seams. */
export type RealElementsSatisfyTheSeams = [
  Assignable<HTMLMediaElementLike, HTMLVideoElement>,
  Assignable<HTMLMediaElementLike, HTMLAudioElement>,
  Assignable<HTMLCanvasElementLike, HTMLCanvasElement>,
  Assignable<TextTrackLike, TextTrack>,
];

// --- Harness ---------------------------------------------------------------

interface Harness {
  readonly element: FakeVideoElement;
  readonly canvas: FakeCanvas;
  readonly engine: WebPlaybackEngine;
  /** Everything the engine reported, in order. */
  readonly events: PlayerEvent[];
}

/** A video engine with a canvas and a subscriber that records everything. */
function harness(
  options: {
    readonly canvas?: boolean;
    readonly playable?: readonly string[];
    /** The platform's answer for local files. Absent means "the web". */
    readonly resolveLocalSource?: LocalSourceResolver;
  } = {},
): Harness {
  const element = fakeVideoElement(
    options.playable === undefined ? {} : { playableTypes: options.playable },
  );
  const canvas = new FakeCanvas();
  const engine = createWebEngine({
    element,
    ...(options.canvas === false ? {} : { createCanvas: () => canvas }),
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),
  });
  const events: PlayerEvent[] = [];
  engine.subscribe((event) => {
    events.push(event);
  });
  return { element, canvas, engine, events };
}

/** Load the film and hand the element its metadata, i.e. a playable player. */
async function loaded(
  h: Harness,
  init: { readonly duration?: number; readonly width?: number; readonly height?: number } = {},
): Promise<void> {
  await h.engine.load(urlSource(FILM, { origin: "url" }));
  h.element.emitMetadata({
    duration: init.duration ?? 120,
    width: init.width ?? 1920,
    height: init.height ?? 1080,
  });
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

/** The most recent payload of a type, for a report that repeats. */
function lastPayloadOf<K extends PlayerEventName>(
  events: readonly PlayerEvent[],
  type: K,
): PlayerEvents[K] | undefined {
  return payloadOf([...events].reverse(), type);
}

function videoTrack(frameRate?: number): MediaTracks {
  return {
    video: [
      {
        id: "video:0",
        type: "video",
        index: 0,
        isDefault: true,
        isForced: false,
        dynamicRange: "unknown",
        ...(frameRate === undefined ? {} : { frameRate }),
      },
    ],
    audio: [],
    subtitle: [],
    chapters: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// --- Loading ---------------------------------------------------------------

describe("WebPlaybackEngine loading", () => {
  it("points the element at the source URL and starts the load", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }));

    expect(h.element.src).toBe(FILM);
    // Assigning `src` alone is not enough: a second `load()` of the same source
    // is a retry, and the element treats a same-value assignment as a no-op.
    expect(h.element.loadCalls).toBe(1);
  });

  it("resolves once the source is accepted, not once it is loaded", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }));

    expect(h.engine.getState().status).toBe("loading");
    expect(types(h.events)).toEqual(["source-changed", "state-changed"]);
  });

  it("announces the source before the transport moves", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }));

    // The documented contract: a listener can render the new entry, and only
    // then learns the transport went back to loading.
    expect(types(h.events)[0]).toBe("source-changed");
  });

  it("returns to loading when a new source is loaded over a previous one", async () => {
    const h = harness();
    await loaded(h);
    h.element.emitTimeUpdate(40);

    await h.engine.load(urlSource("https://example.com/other.mp4", { origin: "url" }));

    expect(h.engine.getState().status).toBe("loading");
    expect(h.element.loadCalls).toBe(2);
  });

  it("plays a blob through an object URL it creates", async () => {
    const h = harness();
    const blob = new Blob(["bytes"], { type: "video/mp4" });
    const revoke = vi.spyOn(URL, "revokeObjectURL");

    await h.engine.load(blobSource(blob, { origin: "drop" }));
    const created = h.element.src;

    expect(created.startsWith("blob:")).toBe(true);
    await h.engine.destroy();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(created);
  });

  it("revokes the previous object URL when a second blob is loaded", async () => {
    const h = harness();
    const revoke = vi.spyOn(URL, "revokeObjectURL");

    await h.engine.load(blobSource(new Blob(["one"]), { origin: "drop" }));
    const first = h.element.src;
    await h.engine.load(blobSource(new Blob(["two"]), { origin: "drop" }));

    // An object URL pins its blob for the life of the document: leaking one per
    // track change keeps every file the user opened alive.
    expect(revoke).toHaveBeenCalledWith(first);
    expect(h.element.src).not.toBe(first);
  });

  it("turns a filesystem path into a rejection that explains the desktop app", async () => {
    const h = harness();

    await expect(
      h.engine.load(filePathSource("/movies/film.mkv", { origin: "picker" })),
    ).rejects.toThrow(/desktop app/);
  });

  it("puts the machine into the error state, carrying the source it failed to open", async () => {
    const h = harness();
    const source = filePathSource("/movies/film.mkv", { origin: "picker" });

    await expect(h.engine.load(source)).rejects.toThrow();

    const state = h.engine.getState();
    expect(state.status).toBe("error");
    if (state.status !== "error") throw new Error("unreachable");
    expect(state.source).toBe(source);
    expect(state.retryable).toBe(false);
    expect(payloadOf(h.events, "error")?.retryable).toBe(false);
  });

  it("clears a previous failure when a new source is loaded", async () => {
    const h = harness();
    await expect(
      h.engine.load(filePathSource("/nope.mkv", { origin: "picker" })),
    ).rejects.toThrow();
    expect(h.engine.getState().status).toBe("error");

    await loaded(h);

    expect(h.engine.getState().status).toBe("ready");
  });

  it("plays an in-memory source through an object URL too", async () => {
    const h = harness();

    await h.engine.load(
      memorySource(new Uint8Array([1, 2, 3, 4]), { origin: "drop", displayName: "tone.wav" }),
    );

    expect(h.element.src.startsWith("blob:")).toBe(true);
  });

  it("applies the load options to the element", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }), {
      rate: 1.5,
      volume: 0.25,
      muted: true,
    });

    expect(h.element.playbackRate).toBe(1.5);
    expect(h.element.volume).toBe(0.25);
    expect(h.element.muted).toBe(true);
  });

  it("clamps an out-of-range volume in the load options rather than rejecting", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }), { volume: 4 });

    expect(h.element.volume).toBe(1);
  });

  it("applies a start position that the element accepts", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }), { startPosition: 30 });

    expect(h.element.currentTime).toBe(30);
  });

  it("keeps a start position the element refuses, and applies it after metadata", async () => {
    const h = harness();
    h.element.refuseEarlySeek = true;

    await h.engine.load(urlSource(FILM, { origin: "url" }), { startPosition: 30 });
    expect(h.element.currentTime).toBe(0);

    h.element.emitMetadata({ duration: 120 });

    // Dropping the position here is exactly the failure the option exists to
    // prevent: "resume where you left off" quietly starting from the beginning.
    expect(h.element.currentTime).toBe(30);
  });

  it("begins playback for autoplay and reconciles the machine once metadata arrives", async () => {
    const h = harness();

    await h.engine.load(urlSource(FILM, { origin: "url" }), { autoplay: true });
    expect(h.element.paused).toBe(false);

    h.element.emitMetadata({ duration: 120 });

    // The machine rejects a `playing` report while loading — correctly, there is
    // no source yet — but the element was already playing, so the report is
    // replayed at the first moment the machine can accept it. Otherwise autoplay
    // leaves a play button over a running video.
    expect(h.engine.getState().status).toBe("playing");
  });

  it("ignores an autoplay rejection from a superseded source", async () => {
    const h = harness();
    let refuse = (_: unknown): void => {};
    const first = new Promise<void>((_, reject) => {
      refuse = reject;
    });
    vi.spyOn(h.element, "play").mockImplementationOnce(() => first);
    await h.engine.load(urlSource(FILM, { origin: "url" }), { autoplay: true });
    await h.engine.load(urlSource("https://example.com/b.mp4", { origin: "url" }), {
      autoplay: true,
    });
    h.element.emitMetadata({ duration: 120 });
    refuse(notAllowedError());
    await settle();
    expect(h.engine.getState().status).toBe("playing");
    expect(payloadOf(h.events, "error")).toBeUndefined();
  });

  it("reports a refused autoplay on the event stream without failing the load", async () => {
    const h = harness();
    h.element.playRejection = notAllowedError();

    await expect(
      h.engine.load(urlSource(FILM, { origin: "url" }), { autoplay: true }),
    ).resolves.toBeUndefined();

    const failure = payloadOf(h.events, "error");
    expect(failure?.error.kind).toBe("permission");
    expect(failure?.retryable).toBe(false);
    expect(failure?.error.message).toMatch(/press play/i);
    // Nothing was loaded yet, so the machine stays in `loading` — an autoplay
    // refusal is not a media failure.
    expect(h.engine.getState().status).toBe("loading");
  });
});

// --- The platform seam -----------------------------------------------------
//
// A filesystem path is the one source the web engine cannot resolve alone, and
// the desktop app can. These tests pin both halves of that: that the web build's
// refusal is unchanged (it is what a browser user sees, and it is the only
// explanation they get), and that a resolver is asked in exactly the right
// places — `file` and `handle`, never a URL, never a blob.

describe("the local source resolver", () => {
  const PATH = filePathSource("/movies/film.mkv", { origin: "picker" });

  /**
   * The minimum of `FileSystemFileHandle` that media-core's seam names.
   *
   * Hand-built rather than `structuredClone`d from a real one because jsdom has
   * no File System Access API at all, and `kind: "file"` as a literal is what
   * makes it a *handle* rather than a directory.
   */
  function fakeHandle(name = "film.mkv"): FileSystemFileHandleLike {
    return {
      kind: "file",
      name,
      getFile: () => Promise.resolve(new File(["x"], name)),
    };
  }

  /** The resolver a desktop build supplies, recording what it was asked about. */
  function recording(answer: string | undefined): {
    readonly asked: ResolvedSource[];
    readonly resolver: LocalSourceResolver;
  } {
    const asked: ResolvedSource[] = [];
    return {
      asked,
      resolver: (source) => {
        asked.push(source);
        return answer;
      },
    };
  }

  it("plays granted handles without a desktop resolver and releases their object URLs", async () => {
    const h = harness();
    await expect(h.engine.load(PATH)).rejects.toThrow(/desktop app/);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await h.engine.load(fileHandleSource(fakeHandle(), { origin: "picker" }));
    const url = h.element.src;
    expect(url).toMatch(/^blob:/);
    await h.engine.destroy();
    expect(revoke).toHaveBeenCalledWith(url);
  });

  it("does not let a slow file handle revoke a newer selection", async () => {
    const h = harness({ resolveLocalSource: () => undefined });
    let finish!: (file: File) => void;
    const file = new Promise<File>((resolve) => {
      finish = resolve;
    });
    const old = h.engine.load(
      fileHandleSource({ ...fakeHandle(), getFile: () => file }, { origin: "picker" }),
    );
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await h.engine.load(blobSource(new Blob(["new"]), { origin: "drop" }));
    const current = h.element.src;
    finish(new File(["old"], "slow.mp4"));
    await old;
    expect(h.element.src).toBe(current);
    expect(revoke).not.toHaveBeenCalledWith(current);
    await h.engine.destroy();
  });

  it("reports expired access without requesting permissions on its own", async () => {
    const h = harness();
    const handle = {
      ...fakeHandle(),
      getFile: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
    };
    await expect(
      h.engine.load(fileHandleSource(handle, { origin: "picker" })),
    ).rejects.toMatchObject({ kind: "permission" });
  });

  it("points the element at the URL the platform named", async () => {
    const { asked, resolver } = recording("luma://media/abc");
    const h = harness({ resolveLocalSource: resolver });

    await h.engine.load(PATH);
    h.element.fire("loadedmetadata");

    expect(h.element.src).toBe("luma://media/abc");
    // The source the resolver saw is the *resolved* one: a playlist entry is
    // unwrapped before the question is asked, because the shell registers files
    // and `entry:...` is not a file.
    expect(asked).toEqual([PATH]);
    expect(h.engine.getState().status).toBe("ready");
  });

  it("unwraps a playlist entry before asking, so the shell sees the file", async () => {
    const { asked, resolver } = recording("luma://media/abc");
    const h = harness({ resolveLocalSource: resolver });

    await h.engine.load(playlistEntrySource(PATH, 0, { title: "Film" }));

    expect(asked).toHaveLength(1);
    expect(asked[0]?.kind).toBe("file");
    expect(h.element.src).toBe("luma://media/abc");
    // The queue row kept its own identity; only the question was unwrapped.
    expect(h.engine.getState().status).not.toBe("idle");
  });

  it("falls through to the same refusal when the platform declines", async () => {
    const { resolver } = recording(undefined);
    const h = harness({ resolveLocalSource: resolver });

    // Word for word the message of a build with no resolver: a user on a web
    // build and a user whose one file was refused should not be told two
    // different stories about why.
    await expect(h.engine.load(PATH)).rejects.toThrow(
      /Luma cannot open a local file path without the desktop app/,
    );
    expect(h.engine.getState().status).toBe("error");
  });

  it("asks about a handle too, and accepts the URL it gets", async () => {
    const { asked, resolver } = recording("luma://media/handle-1");
    const h = harness({ resolveLocalSource: resolver });

    await h.engine.load(fileHandleSource(fakeHandle("clip.webm"), { origin: "picker" }));

    expect(asked[0]?.kind).toBe("handle");
    expect(h.element.src).toBe("luma://media/handle-1");
  });

  it("keeps a rejection's own classification rather than re-labelling it", async () => {
    const refusal = new MediaError("permission", "That folder is no longer shared.", {
      details: { reason: "grant-revoked" },
    });
    const h = harness({
      resolveLocalSource: () => Promise.reject(refusal),
    });

    await expect(h.engine.load(PATH)).rejects.toBe(refusal);

    const state = h.engine.getState();
    expect(state.status).toBe("error");
    if (state.status !== "error") throw new Error("unreachable");
    // The shell's reason survives to the UI. `asMediaError` wraps a non-MediaError
    // into "This source could not be opened", which would tell the user nothing
    // and hide a fixable permission problem behind a generic failure.
    expect(state.error).toBe(refusal);
    expect(state.error.message).toMatch(/no longer shared/);
    expect(payloadOf(h.events, "error")?.retryable).toBe(false);
  });

  it("is never asked about a source it has no business resolving", async () => {
    const asked: ResolvedSource[] = [];
    const h = harness({
      resolveLocalSource: (source) => {
        asked.push(source);
        return "luma://media/should-not-be-used";
      },
    });

    await h.engine.load(urlSource(FILM, { origin: "url" }));
    await h.engine.load(blobSource(new Blob(["x"]), { origin: "drop" }));
    await h.engine.load(
      memorySource(new Uint8Array([1]), { origin: "drop", displayName: "tone.wav" }),
    );

    // A resolver that answered for a URL or a blob would be a second definition
    // of how a source becomes a URL, and the two would disagree the first time
    // the engine changed its mind about object URL lifetimes.
    expect(asked).toEqual([]);
    expect(h.element.src).not.toBe("luma://media/should-not-be-used");
  });

  it("silences the previous source even if the replacement file cannot be resolved", async () => {
    const h = harness();
    await h.engine.load(urlSource(FILM, { origin: "url" }), { autoplay: true });
    h.element.emitMetadata({ duration: 120 });
    expect(h.element.paused).toBe(false);
    await expect(h.engine.load(PATH)).rejects.toThrow();
    expect(h.element.paused).toBe(true);
    expect(h.engine.getState().status).toBe("error");
  });

  it("ignores a slow local resolver after a new source and releases the old blob", async () => {
    let finish!: (url: string) => void;
    const h = harness({
      resolveLocalSource: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    const slow = h.engine.load(PATH);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await h.engine.load(blobSource(new Blob(["next"]), { origin: "drop" }));
    const next = h.element.src;
    finish("luma://media/late");
    await slow;
    expect(h.element.src).toBe(next);
    await h.engine.load(urlSource("https://example.test/clip.mp4", { origin: "url" }));
    expect(revoke).toHaveBeenCalledWith(next);
    await h.engine.destroy();
  });

  it("does not touch a released element when the engine dies mid-resolution", async () => {
    let release = (_: string): void => {};
    const h = harness({
      resolveLocalSource: () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    });

    const loading = h.engine.load(PATH);
    await h.engine.destroy();
    release("luma://media/abc");

    // Registering a file with the shell is IPC, so this is the one suspension
    // point in the engine — and therefore the one place `destroy()` can land
    // mid-call. Applying the source afterwards would point an element the UI has
    // already detached at a registration the shell may have dropped.
    await expect(loading).rejects.toThrow(/destroyed/);
    expect(h.element.src).toBe("");
    expect(h.element.loadCalls).toBe(1); // `releaseElement`'s, and nothing since
  });
});

// --- Element events --------------------------------------------------------

describe("WebPlaybackEngine event mapping", () => {
  it("moves to ready and reports the media when metadata arrives", async () => {
    const h = harness();

    await loaded(h, { duration: 90, width: 1280, height: 720 });

    const state = h.engine.getState();
    expect(state.status).toBe("ready");
    expect(playbackDuration(state)).toBe(90);
    const media = payloadOf(h.events, "media-loaded");
    expect(media?.duration).toBe(90);
    expect(media?.tracks.video[0]?.width).toBe(1280);
  });

  it("treats a duration the element cannot report as a live stream", async () => {
    const h = harness();

    await loaded(h, { duration: Number.NaN });

    const state = h.engine.getState();
    expect(playbackDuration(state)).toBe(LIVE_DURATION);
    expect(isLive(state)).toBe(true);
  });

  it("reports a live stream's infinity, not zero", async () => {
    const h = harness();

    await loaded(h, { duration: Number.POSITIVE_INFINITY });

    expect(playbackDuration(h.engine.getState())).toBe(LIVE_DURATION);
  });

  it("announces a duration change once the media has a real length", async () => {
    const h = harness();
    await loaded(h, { duration: Number.POSITIVE_INFINITY });

    // A live stream that ends and becomes seekable — or a WebKitGTK/GStreamer
    // container whose finite length arrives after `loadedmetadata`.
    h.element.duration = 3600;
    h.element.fire("durationchange");

    expect(payloadOf(h.events, "duration-changed")?.duration).toBe(3600);
    expect(playbackDuration(h.engine.getState())).toBe(3600);
  });

  it("ignores AbortError when play() or autoplay is interrupted by pause()", async () => {
    const h = harness();
    await loaded(h, { duration: 120 });
    h.element.playRejection = { name: "AbortError", message: "The play() request was interrupted" };

    await expect(h.engine.play()).resolves.toBeUndefined();
    expect(h.engine.getState().status).toBe("paused");
    expect(types(h.events)).not.toContain("error");

    // Autoplay AbortError during load must also stay silent without surfacing an error.
    h.events.length = 0;
    await h.engine.load(urlSource(FILM, { origin: "url" }), { autoplay: true });
    await settle();
    expect(types(h.events)).not.toContain("error");
  });

  it("reconciles element.paused on seeked and resumes element when seeking out of ended", async () => {
    const h = harness();
    await loaded(h, { duration: 90 });
    h.element.emitEnded();
    expect(h.element.paused).toBe(true);

    await h.engine.seek(15);
    await settle();

    // Seeking backwards from ended actually resumes the underlying element.
    expect(h.element.paused).toBe(false);
    expect(h.engine.getState().status).toBe("playing");

    // If the browser spontaneously stays paused on seeked, state follows element.paused.
    h.element.paused = true;
    h.element.fire("seeked");
    expect(h.engine.getState().status).toBe("paused");
  });

  it("does not announce a duration change that changes nothing", async () => {
    const h = harness();
    await loaded(h, { duration: 60 });
    h.events.length = 0;

    h.element.fire("durationchange");

    expect(types(h.events)).not.toContain("duration-changed");
  });

  it("moves to playing when the element reports playback", async () => {
    const h = harness();
    await loaded(h);

    h.element.fire("play");

    expect(h.engine.getState().status).toBe("playing");
    expect(payloadOf(h.events, "play")?.position).toBe(0);
  });

  it("accepts a playing report that arrives without a play report", async () => {
    const h = harness();
    await loaded(h);

    h.element.fire("playing");

    expect(h.engine.getState().status).toBe("playing");
  });

  it("moves to paused when the element reports a pause", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.play();

    await h.engine.pause();

    expect(h.engine.getState().status).toBe("paused");
    expect(types(h.events)).toContain("pause");
  });

  it("buffers on waiting and resumes on canplay", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.play();
    h.events.length = 0;

    h.element.emitWaiting();
    expect(h.engine.getState().status).toBe("buffering");
    expect(types(h.events)).toContain("buffering");

    h.element.emitCanPlay();
    expect(h.engine.getState().status).toBe("playing");
    expect(types(h.events)).toContain("buffered");
  });

  it("stays seeking when the element stalls mid-seek", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.play();

    // Driven from the element directly rather than through `seek()`, because the
    // seek has to still be in flight when the stall arrives — and awaiting the
    // call would let the element's `seeked` land first.
    h.element.currentTime = 60;
    expect(h.engine.getState().status).toBe("seeking");
    h.element.emitWaiting();

    // The user is waiting for the seek, not for the buffer: folding this into
    // `buffering` would lose the target and leave the timeline on the old
    // position.
    expect(h.engine.getState().status).toBe("seeking");
  });

  it("ignores a canplay that did not follow a stall", async () => {
    const h = harness();
    await loaded(h);
    h.events.length = 0;

    h.element.emitCanPlay();

    expect(types(h.events)).not.toContain("buffered");
  });

  it("moves the position with timeupdate", async () => {
    const h = harness();
    await loaded(h);

    h.element.emitTimeUpdate(42);

    expect(playbackPosition(h.engine.getState())).toBe(42);
  });

  it("coalesces time-update so four element events are one notification", async () => {
    const h = harness();
    await loaded(h);
    h.events.length = 0;

    h.element.emitTimeUpdate(1);
    h.element.emitTimeUpdate(2);
    h.element.emitTimeUpdate(3);
    h.element.emitTimeUpdate(4);
    await settle();

    const updates = h.events.filter((event) => event.type === "time-update");
    expect(updates).toHaveLength(1);
    // The state, unlike the notification, is never stale.
    expect(playbackPosition(h.engine.getState())).toBe(4);
    expect(payloadOf(h.events, "time-update")?.position).toBe(4);
  });

  it("refuses a position report before anything is loaded", async () => {
    const h = harness();
    await h.engine.load(urlSource(FILM, { origin: "url" }));
    h.events.length = 0;

    h.element.emitTimeUpdate(10);

    // A `time` event is rejected by the machine while loading, and a rejected
    // event must not be announced: the engine never invents state.
    expect(types(h.events)).not.toContain("time-update");
    expect(h.engine.getState().status).toBe("loading");
  });

  it("reports the buffered spans on progress", async () => {
    const h = harness();
    await loaded(h);
    h.element.setBuffered([{ start: 0, end: 12.5 }]);
    h.events.length = 0;

    h.element.fire("progress");
    await settle();

    expect(payloadOf(h.events, "progress")?.buffered).toEqual([{ start: 0, end: 12.5 }]);
  });

  it("filters a bogus buffered range rather than drawing a NaN bar", async () => {
    const h = harness();
    await loaded(h);
    h.element.setBuffered([
      { start: 0, end: Number.POSITIVE_INFINITY },
      { start: 5, end: 5 },
      { start: 0, end: 8 },
    ]);

    expect(h.engine.getBuffered()).toEqual([{ start: 0, end: 8 }]);
  });

  it("ends at the duration and carries the source", async () => {
    const h = harness();
    await loaded(h, { duration: 90 });
    await h.engine.play();

    h.element.emitEnded();

    const state = h.engine.getState();
    expect(state.status).toBe("ended");
    expect(playbackPosition(state)).toBe(90);
    expect(payloadOf(h.events, "ended")?.source?.id).toBe(urlSource(FILM, { origin: "url" }).id);
  });

  it("classifies an element error through the media-core taxonomy", async () => {
    const h = harness();
    await loaded(h);

    h.element.emitError(mediaElementError(4, "no codec"));

    const state = h.engine.getState();
    expect(state.status).toBe("error");
    if (state.status !== "error") throw new Error("unreachable");
    expect(state.error.kind).toBe("unsupported-format");
    // Permanent: an unsupported codec must never be offered a retry.
    expect(state.retryable).toBe(false);
    expect(payloadOf(h.events, "error")?.retryable).toBe(false);
  });

  it("marks a network failure retryable", async () => {
    const h = harness();
    await loaded(h);

    h.element.emitError(mediaElementError(2));

    const state = h.engine.getState();
    if (state.status !== "error") throw new Error("expected the error state");
    expect(state.error.kind).toBe("network");
    expect(state.retryable).toBe(true);
  });

  it("fails the load rather than the playback when the element errors while loading", async () => {
    const h = harness();
    await h.engine.load(urlSource(FILM, { origin: "url" }));
    h.events.length = 0;

    h.element.emitError(mediaElementError(3));

    const state = h.engine.getState();
    if (state.status !== "error") throw new Error("expected the error state");
    expect(state.error.kind).toBe("decode");
    expect(types(h.events)).toContain("error");
  });

  it("reports rate and volume changes the element makes itself", async () => {
    const h = harness();
    await loaded(h);

    await h.engine.setRate(2);
    await h.engine.setVolume(0.4);
    await h.engine.setMuted(true);

    expect(payloadOf(h.events, "rate-changed")?.rate).toBe(2);
    expect(payloadOf(h.events, "volume-changed")).toEqual({ volume: 0.4, muted: false });
    expect(lastPayloadOf(h.events, "volume-changed")).toEqual({ volume: 0.4, muted: true });
  });

  it("announces a state change only when the state actually moves", async () => {
    const h = harness();
    await loaded(h);
    h.events.length = 0;

    h.element.fire("pause");
    h.element.fire("pause");

    // The second report is ignored by the machine, and an ignored event must not
    // re-render every listener.
    expect(types(h.events).filter((type) => type === "state-changed")).toHaveLength(1);
  });
});

// --- Transport -------------------------------------------------------------

describe("WebPlaybackEngine transport", () => {
  it("returns the element's refusal instead of swallowing it", async () => {
    const h = harness();
    await loaded(h);
    h.element.playRejection = notAllowedError();

    await expect(h.engine.play()).rejects.toMatchObject({ kind: "permission", retryable: false });
  });

  it("explains the autoplay refusal in words a user can act on", async () => {
    const h = harness();
    await loaded(h);
    h.element.playRejection = notAllowedError();

    await expect(h.engine.play()).rejects.toThrow(/press play/i);
  });

  it("does not leave the machine showing playback that never started", async () => {
    const h = harness();
    await loaded(h);
    // Chrome fires `play` and only then rejects the promise, so the machine can
    // already believe it is playing when the refusal lands.
    h.element.playRejection = notAllowedError();
    h.element.fire("play");
    expect(h.engine.getState().status).toBe("playing");

    await expect(h.engine.play()).rejects.toThrow();

    expect(h.engine.getState().status).toBe("paused");
  });

  it("wraps an element failure that is not an autoplay refusal", async () => {
    const h = harness();
    await loaded(h);
    h.element.playRejection = new Error("the decoder went away");

    const error = await h.engine.play().then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as { message?: string }).message).toBe("the decoder went away");
  });

  it("stops back to the start and stays ready", async () => {
    const h = harness();
    await loaded(h, { duration: 120 });
    await h.engine.play();
    h.element.emitTimeUpdate(45);

    await h.engine.stop();
    await settle();

    // The element's own `seeking`/`seeked` echo must not drive the machine: a
    // stop that ends in `paused` shows a different transport than a stop.
    expect(h.engine.getState().status).toBe("ready");
    expect(playbackPosition(h.engine.getState())).toBe(0);
    expect(h.element.currentTime).toBe(0);
  });

  it("tolerates a stop with nothing loaded", async () => {
    const h = harness();

    await expect(h.engine.stop()).resolves.toBeUndefined();

    expect(h.engine.getState().status).toBe("idle");
    expect(h.element.currentTime).toBe(0);
  });

  it("seeks the element and lands on the target", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.play();

    await h.engine.seek(60);
    await settle();

    expect(h.element.currentTime).toBe(60);
    const state = h.engine.getState();
    // The seek passed through `seeking` — the element reports both ends of it —
    // and resumed the playback that was interrupted.
    expect(types(h.events)).toContain("seeking");
    expect(types(h.events)).toContain("seeked");
    expect(state.status).toBe("playing");
    expect(playbackPosition(state)).toBe(60);
  });

  it("refuses to seek a live stream", async () => {
    const h = harness();
    await loaded(h, { duration: Number.POSITIVE_INFINITY });

    await expect(h.engine.seek(10)).rejects.toMatchObject({ kind: "unknown", retryable: false });

    expect(h.element.currentTime).toBe(0);
    expect(payloadOf(h.events, "error")?.retryable).toBe(false);
  });

  it("allows a seek inside a live stream's DVR window", async () => {
    const h = harness();
    await loaded(h, { duration: Number.POSITIVE_INFINITY });
    h.element.setSeekable([{ start: 0, end: 100 }]);

    await h.engine.seek(50);

    // The window exists to be seeked in; refusing because "it is live" would
    // break a feature the element supports.
    expect(h.element.currentTime).toBe(50);
  });

  it("refuses a live seek outside the window", async () => {
    const h = harness();
    await loaded(h, { duration: Number.POSITIVE_INFINITY });
    h.element.setSeekable([{ start: 80, end: 100 }]);

    await expect(h.engine.seek(5)).rejects.toMatchObject({ kind: "unknown" });
  });

  it("resumes playback when the user seeks after the end", async () => {
    const h = harness();
    await loaded(h, { duration: 90 });
    h.element.emitEnded();

    await h.engine.seek(10);
    await settle();

    expect(h.engine.getState().status).toBe("playing");
    expect(playbackPosition(h.engine.getState())).toBe(10);
  });

  it("remembers a seek made before metadata arrives", async () => {
    const h = harness();
    await h.engine.load(urlSource(FILM, { origin: "url" }));

    await expect(h.engine.seek(12)).resolves.toBeUndefined();
    expect(h.element.currentTime).toBe(0);

    h.element.emitMetadata({ duration: 120 });

    expect(h.element.currentTime).toBe(12);
  });

  it("refuses a seek with nothing loaded", async () => {
    const h = harness();

    await expect(h.engine.seek(10)).rejects.toMatchObject({ kind: "unknown" });
  });

  it("ignores a NaN position without disturbing the element", async () => {
    const h = harness();
    await loaded(h);
    h.element.place(30);

    await expect(h.engine.seek(Number.NaN)).resolves.toBeUndefined();

    expect(h.element.currentTime).toBe(30);
    expect(playbackPosition(h.engine.getState())).toBe(0);
  });

  it("refuses to step frames without a known frame rate", async () => {
    const h = harness();
    await loaded(h);

    // A browser cannot report a frame rate; pretending to step would look like
    // the keyboard shortcut being broken.
    await expect(h.engine.stepFrames(1)).rejects.toMatchObject({ kind: "unsupported-format" });
  });

  it("steps one frame once a frame rate is known", async () => {
    const h = harness();
    await loaded(h);
    h.engine.setTracks(videoTrack(25));

    await h.engine.stepFrames(1);

    expect(h.element.currentTime).toBeCloseTo(1 / 25, 6);
  });

  it("steps backwards for a negative count", async () => {
    const h = harness();
    await loaded(h);
    h.element.place(10);
    h.element.emitTimeUpdate(10);
    h.engine.setTracks(videoTrack(50));

    await h.engine.stepFrames(-2);

    expect(h.element.currentTime).toBeCloseTo(10 - 2 / 50, 6);
  });

  it("treats a zero-frame step as a no-op", async () => {
    const h = harness();
    await loaded(h);
    h.engine.setTracks(videoTrack(25));

    await h.engine.stepFrames(0);

    expect(h.element.currentTime).toBe(0);
    expect(h.engine.getState().status).toBe("ready");
  });

  it("clamps a volume outside the range instead of failing the call", async () => {
    const h = harness();
    await loaded(h);

    await h.engine.setVolume(4);
    expect(h.element.volume).toBe(1);
    await h.engine.setVolume(-1);
    expect(h.element.volume).toBe(0);
    await h.engine.setVolume(Number.NaN);
    expect(h.element.volume).toBe(0);
  });

  it("clamps a rate into the range the engine advertises", async () => {
    const h = harness();
    await loaded(h);
    const range = h.engine.getCapabilities().rateRange;

    await h.engine.setRate(1000);
    expect(h.element.playbackRate).toBe(range.max);
    await h.engine.setRate(0);
    expect(h.element.playbackRate).toBe(1);
  });
});

// --- Tracks ----------------------------------------------------------------

describe("WebPlaybackEngine tracks", () => {
  it("reports nothing before a source is loaded", () => {
    const h = harness();

    expect(h.engine.getTracks().subtitle).toEqual([]);
    expect(h.engine.getTracks().video).toEqual([]);
  });

  it("reports the video dimensions and the element's text tracks", async () => {
    const h = harness();
    h.element.setTextTracks([
      textTrack({ id: "en", kind: "subtitles", language: "en", label: "English" }),
      textTrack({ id: "chapters", kind: "chapters", label: "Chapters" }),
    ]);

    await loaded(h, { width: 3840, height: 2160 });

    const tracks = h.engine.getTracks();
    expect(tracks.video[0]?.width).toBe(3840);
    // A `chapters` track is not a subtitle and must not reach the menu.
    expect(tracks.subtitle).toHaveLength(1);
    expect(tracks.subtitle[0]?.language).toBe("en");
  });

  it("picks up tracks that appear after the first read", async () => {
    const h = harness();
    await loaded(h);
    expect(h.engine.getTracks().subtitle).toHaveLength(0);

    h.element.setTextTracks([textTrack({ id: "fr", kind: "subtitles", language: "fr" })]);

    // A cache would need an invalidation protocol that is wrong in exactly the
    // case that matters: the menu opened before the manifest landed.
    expect(h.engine.getTracks().subtitle).toHaveLength(1);
  });

  it("shows exactly one subtitle track at a time", async () => {
    const h = harness();
    h.element.setTextTracks([
      textTrack({ id: "en", kind: "subtitles", language: "en" }),
      textTrack({ id: "fr", kind: "subtitles", language: "fr" }),
    ]);
    await loaded(h);
    const tracks = h.engine.getTracks();

    await h.engine.selectSubtitleTrack(tracks.subtitle[1]?.id ?? "");

    expect(h.element.textTrackAt(0)?.mode).toBe("disabled");
    expect(h.element.textTrackAt(1)?.mode).toBe("showing");
    expect(payloadOf(h.events, "track-changed")).toEqual({
      kind: "subtitle",
      id: tracks.subtitle[1]?.id,
    });
  });

  it("turns subtitles off with a null selection", async () => {
    const h = harness();
    h.element.setTextTracks([textTrack({ id: "en", kind: "subtitles", mode: "showing" })]);
    await loaded(h);

    await h.engine.selectSubtitleTrack(null);

    expect(h.element.textTrackAt(0)?.mode).toBe("disabled");
    expect(payloadOf(h.events, "track-changed")).toEqual({ kind: "subtitle", id: null });
  });

  it("enables exactly one audio track", async () => {
    const h = harness();
    h.element.setAudioTracks([
      audioTrack({ id: "a0", language: "en", enabled: true }),
      audioTrack({ id: "a1", language: "fr" }),
    ]);
    await loaded(h);
    const tracks = h.engine.getTracks();

    await h.engine.selectAudioTrack(tracks.audio[1]?.id ?? "");

    expect(h.element.audioTrackAt(0)?.enabled).toBe(false);
    expect(h.element.audioTrackAt(1)?.enabled).toBe(true);
  });

  it("ignores an unknown track id rather than throwing", async () => {
    const h = harness();
    h.element.setAudioTracks([audioTrack({ id: "a0", enabled: true })]);
    await loaded(h);

    // A stored preference replayed against a different file must not fail.
    await expect(h.engine.selectAudioTrack("does-not-exist")).resolves.toBeUndefined();
    await expect(h.engine.selectSubtitleTrack("does-not-exist")).resolves.toBeUndefined();

    expect(h.element.audioTrackAt(0)?.enabled).toBe(true);
  });

  it("prefers a supplied probe over what the browser can see", async () => {
    const h = harness();
    h.element.setTextTracks([textTrack({ id: "en", kind: "subtitles", language: "en" })]);
    await loaded(h);

    h.engine.setTracks(videoTrack(24));

    // Merging would resurrect the codec-less browser track and show the
    // Inspector two of everything.
    const tracks = h.engine.getTracks();
    expect(tracks.subtitle).toHaveLength(0);
    expect(tracks.video[0]?.frameRate).toBe(24);
  });

  it("has no qualities to select and treats a selection as a no-op", async () => {
    const h = harness();
    await loaded(h);

    expect(h.engine.getQualities()).toEqual([]);
    await expect(h.engine.selectQuality("anything")).resolves.toBeUndefined();
  });
});

// --- Capture ---------------------------------------------------------------

describe("WebPlaybackEngine capture", () => {
  it("refuses a frame before the first one has decoded", async () => {
    const h = harness();
    await loaded(h);

    await expect(h.engine.captureFrame()).resolves.toBeUndefined();

    expect(h.engine.describeCaptureFailure()).toEqual({
      reason: "not-ready",
      message: CAPTURE_FAILURE_MESSAGES["not-ready"],
    });
    expect(h.canvas.draws).toHaveLength(0);
  });

  it("reports that there is no video in an audio-only source", async () => {
    const element = fakeAudioElement();
    element.readyState = 4;
    const engine = createWebEngine({ element, createCanvas: () => new FakeCanvas() });

    await expect(engine.captureFrame()).resolves.toBeUndefined();

    expect(engine.describeCaptureFailure()?.reason).toBe("no-video");
  });

  it("explains a cross-origin taint instead of producing a blank image", async () => {
    const h = harness();
    await loaded(h);
    h.element.emitCanPlay();
    h.canvas.error = securityError();

    await expect(h.engine.captureFrame()).resolves.toBeUndefined();

    const failure = h.engine.describeCaptureFailure();
    expect(failure?.reason).toBe("cross-origin");
    expect(failure?.message).toMatch(/another site/);
    // It drew before it failed: the taint is discovered by the canvas, which is
    // what makes this the authoritative test rather than a `crossOrigin` guess.
    expect(h.canvas.draws).toHaveLength(1);
  });

  it("does not blame the origin when the encoder simply produced nothing", async () => {
    const h = harness();
    await loaded(h);
    h.element.emitCanPlay();
    h.canvas.blob = null;

    await expect(h.engine.captureFrame()).resolves.toBeUndefined();

    expect(h.engine.describeCaptureFailure()?.reason).toBe("not-supported");
  });

  it("resolves a blob and forgets the previous failure", async () => {
    const h = harness();
    await loaded(h);
    h.element.emitCanPlay();
    h.canvas.error = securityError();
    await h.engine.captureFrame();

    h.canvas.error = undefined;
    const blob = await h.engine.captureFrame();

    expect(blob).toBeInstanceOf(Blob);
    expect(h.engine.describeCaptureFailure()).toBeUndefined();
  });

  it("sizes the canvas to the video before drawing", async () => {
    const h = harness();
    await loaded(h, { width: 1280, height: 720 });
    h.element.emitCanPlay();

    await h.engine.captureFrame();

    expect(h.canvas.width).toBe(1280);
    expect(h.canvas.height).toBe(720);
    expect(h.canvas.draws[0]?.slice(1)).toEqual([0, 0, 1280, 720]);
  });

  it("reports that it cannot capture at all when there is no canvas", async () => {
    const h = harness({ canvas: false });
    await loaded(h);
    h.element.emitCanPlay();

    await expect(h.engine.captureFrame()).resolves.toBeUndefined();

    expect(h.engine.describeCaptureFailure()?.reason).toBe("not-supported");
  });
});

// --- Capabilities ----------------------------------------------------------

describe("WebPlaybackEngine capabilities", () => {
  it("advertises what a video element with a canvas can do", () => {
    const h = harness();
    const capabilities = h.engine.getCapabilities();

    expect(capabilities.id).toBe("web");
    expect(capabilities.screenshot).toBe("supported");
    expect(capabilities.pictureInPicture).toBe("supported");
    expect(capabilities.fullscreen).toBe("supported");
    expect(capabilities.frameStep).toBe("supported");
    // Honest: a browser exposes no frame duration, so accuracy is unknowable.
    expect(capabilities.frameAccurate).toBe("unknown");
    expect(capabilities.qualitySelection).toBe("unsupported");
    expect(capabilities.localFileAccess).toBe("supported");
  });

  it("refuses to claim a screenshot or a picture-in-picture for an audio element", () => {
    const element = fakeAudioElement();
    const engine = createWebEngine({ element });

    const capabilities = engine.getCapabilities();

    expect(capabilities.screenshot).toBe("unsupported");
    // Structural, not name-based: an `<audio>` element has no
    // `requestPictureInPicture` member at all.
    expect(capabilities.pictureInPicture).toBe("unsupported");
  });

  it("honours an element that forbids picture in picture", () => {
    const element = fakeVideoElement();
    element.disablePictureInPicture = true;

    expect(createWebEngine({ element }).getCapabilities().pictureInPicture).toBe("unsupported");
  });

  it("says unknown, not unsupported, where the browser exposes no track list", () => {
    const h = harness({ canvas: false });

    // Chromium exposes no audio track list: claiming "unsupported" would be a
    // claim about media the engine has not seen.
    expect(h.engine.getCapabilities().audioTrackSelection).toBe("unknown");
    expect(h.engine.getCapabilities().subtitleTrackSelection).toBe("supported");
  });
});

// --- Fullscreen and picture in picture -------------------------------------

describe("WebPlaybackEngine presentation", () => {
  it("wraps a refused fullscreen request into a MediaError", async () => {
    const h = harness();
    h.element.requestFullscreenResult = "reject";

    await expect(h.engine.enterFullscreen()).rejects.toMatchObject({ kind: "unknown" });
  });

  it("asks the element for fullscreen", async () => {
    const h = harness();

    await expect(h.engine.enterFullscreen()).resolves.toBeUndefined();
  });

  it("refuses picture in picture on an audio element without touching it", async () => {
    const element = fakeAudioElement();
    const engine = createWebEngine({ element });

    await expect(engine.enterPictureInPicture()).rejects.toMatchObject({ kind: "unknown" });
  });

  it("enters and leaves picture in picture", async () => {
    const h = harness();

    await expect(h.engine.enterPictureInPicture()).resolves.toBeUndefined();
    await expect(h.engine.exitPictureInPicture()).resolves.toBeUndefined();

    expect(h.element.pictureInPictureCalls).toBe(1);
    expect(h.element.exitPictureInPictureCalls).toBe(1);
  });

  it("reports that it cannot leave fullscreen where there is no document", async () => {
    const h = harness();

    // Fullscreen exit lives on the document, not on the element; a WebView with
    // no document cannot leave it, and the answer is an error rather than a
    // silent no-op.
    await expect(h.engine.exitFullscreen()).rejects.toMatchObject({ kind: "unknown" });
  });
});

// --- Subscription ----------------------------------------------------------

describe("WebPlaybackEngine subscription", () => {
  it("delivers an event as a type and a payload", async () => {
    const h = harness();
    await loaded(h);
    const received: PlayerEvent[] = [];
    h.engine.subscribe((event) => {
      received.push(event);
    });

    h.element.fire("play");

    const play = received.find((event) => event.type === "play");
    expect(play?.payload).toEqual({ position: 0 });
  });

  it("keeps delivering after a listener throws", async () => {
    const h = harness();
    await loaded(h);
    const received: PlayerEventName[] = [];
    h.engine.subscribe(() => {
      throw new Error("this listener is broken");
    });
    h.engine.subscribe((event) => {
      received.push(event.type);
    });

    h.element.fire("play");

    // One broken listener must not abandon the others, and must not corrupt the
    // engine: the state still moves.
    expect(received).toContain("play");
    expect(h.engine.getState().status).toBe("playing");
  });

  it("stops delivering after an unsubscribe, which is idempotent", async () => {
    const h = harness();
    await loaded(h);
    const received: PlayerEventName[] = [];
    const off = h.engine.subscribe((event) => {
      received.push(event.type);
    });

    off();
    off();
    h.element.fire("play");

    expect(received).toEqual([]);
  });
});

// --- Destroy ---------------------------------------------------------------

describe("WebPlaybackEngine destroy", () => {
  it("removes every element listener and releases the element", async () => {
    const h = harness();
    await loaded(h);
    expect(h.element.totalListeners).toBeGreaterThan(0);

    await h.engine.destroy();

    expect(h.element.totalListeners).toBe(0);
    expect(h.element.removedAttributes).toContain("src");
    expect(h.element.src).toBe("");
    // Without an explicit load the element keeps downloading a resource whose
    // `src` was just removed.
    expect(h.element.loadCalls).toBe(2);
  });

  it("is idempotent", async () => {
    const h = harness();
    await loaded(h);

    await h.engine.destroy();

    await expect(h.engine.destroy()).resolves.toBeUndefined();
    await expect(h.engine.destroy()).resolves.toBeUndefined();
  });

  it("ends in idle and announces it once", async () => {
    const h = harness();
    await loaded(h);
    const previous = h.engine.getState();
    h.events.length = 0;

    await h.engine.destroy();

    expect(h.engine.getState().status).toBe("idle");
    const change = payloadOf(h.events, "state-changed");
    expect(change?.previous).toEqual(previous);
    expect(change?.reason).toBe("engine-destroyed");
  });

  it("revokes the object URL it created, and only that one", async () => {
    const h = harness();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await h.engine.load(blobSource(new Blob(["bytes"]), { origin: "drop" }));
    const created = h.element.src;

    await h.engine.destroy();

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(created);
  });

  it("never revokes a URL it did not create", async () => {
    const h = harness();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    await loaded(h);

    await h.engine.destroy();

    // A plain URL source is the caller's; revoking it would break any other
    // consumer of the same string.
    expect(revoke).not.toHaveBeenCalled();
  });

  it("rejects every method afterwards, naming the engine", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.destroy();
    const source = urlSource(FILM, { origin: "url" });

    const calls: readonly Promise<unknown>[] = [
      h.engine.load(source),
      h.engine.play(),
      h.engine.pause(),
      h.engine.stop(),
      h.engine.seek(1),
      h.engine.stepFrames(1),
      h.engine.setVolume(0.5),
      h.engine.setMuted(true),
      h.engine.setRate(1.5),
      h.engine.selectAudioTrack("a"),
      h.engine.selectSubtitleTrack(null),
      h.engine.selectQuality(null),
      h.engine.captureFrame(),
      h.engine.enterFullscreen(),
      h.engine.exitFullscreen(),
      h.engine.enterPictureInPicture(),
      h.engine.exitPictureInPicture(),
    ];

    for (const call of calls) {
      await expect(call).rejects.toMatchObject({ kind: "aborted" });
    }
    await expect(h.engine.load(source)).rejects.toThrow(/web playback engine has been destroyed/);
  });

  it("answers queries safely afterwards", async () => {
    const h = harness();
    await loaded(h);
    await h.engine.destroy();

    expect(h.engine.getState().status).toBe("idle");
    expect(h.engine.getTracks()).toEqual({ video: [], audio: [], subtitle: [], chapters: [] });
    expect(h.engine.getBuffered()).toEqual([]);
  });

  it("can be called from inside a listener", async () => {
    const h = harness();
    await loaded(h);
    h.engine.subscribe((event) => {
      if (event.type === "play") void h.engine.destroy();
    });

    h.element.fire("play");
    await settle();

    expect(h.engine.getState().status).toBe("idle");
    expect(h.element.totalListeners).toBe(0);
  });

  it("accepts a late subscriber with a working no-op unsubscribe", async () => {
    const h = harness();
    await h.engine.destroy();
    const received: PlayerEventName[] = [];

    const off = h.engine.subscribe((event) => {
      received.push(event.type);
    });
    off();

    expect(received).toEqual([]);
  });
});
