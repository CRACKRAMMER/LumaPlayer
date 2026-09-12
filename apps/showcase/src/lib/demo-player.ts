/**
 * A player the workbench can drive without a file.
 *
 * `PlayerRoot` and everything under it talk to a `PlayerController` and nothing
 * else, so a workbench that wants to show the chrome — the transport, the
 * timeline, the menus, the failure panel, the keyboard — does not need media. It
 * needs a controller, and `@luma/media-ui/testing` ships exactly one: a
 * `FakeEngine` that runs the real `reducePlayback` state machine and lets a
 * caller push events into it.
 *
 * That is what makes this a *workbench* rather than a screenshot gallery. Every
 * state the player can be in — buffering, stalled, seeking, ended, failed,
 * retrying — is reachable from a button, on demand, in a second.
 *
 * ## Why this is a module-level singleton
 *
 * Two reasons, and the second is the one that decided it.
 *
 * The first is that the engine emits events and the controller holds a queue, a
 * history and a resume position; a second instance would be a second set of
 * those, and the panel that drives the engine would have to be handed the same
 * one the picture is rendering. A singleton is that handoff with no plumbing.
 *
 * The second is `StrictMode`, which mounts every effect twice. A controller
 * created in an effect would be created, destroyed and created again on every
 * mount, and its first incarnation's load would land on a destroyed controller —
 * a class of bug that only exists in development, which is exactly where a
 * workbench runs. Creating it at module scope means the double mount cannot
 * reach it.
 *
 * The load is kicked off here for the same reason: fired from an effect it would
 * run twice against one engine.
 */

import type { Chapter, MediaTracks } from "@luma/media-core";
import { MediaError } from "@luma/media-core";
import { FakeEngine, testSource } from "@luma/media-ui/testing";
import type { EngineQuality } from "@luma/player-core";
import { PlayerController } from "@luma/player-core";

/** Long enough that the timeline has room to be interesting. */
const DEMO_DURATION_SECONDS = 3725; // 1:02:05

const DEMO_CHAPTERS: readonly Chapter[] = [
  { id: "ch-1", index: 0, title: "Cold open", startTime: 0, endTime: 312 },
  { id: "ch-2", index: 1, title: "The archive", startTime: 312, endTime: 1180 },
  { id: "ch-3", index: 2, title: "Interference", startTime: 1180, endTime: 2044, language: "en" },
  { id: "ch-4", index: 3, title: "What the tape kept", startTime: 2044, endTime: 3100 },
  { id: "ch-5", index: 4, title: "Credits", startTime: 3100, endTime: DEMO_DURATION_SECONDS },
];

/**
 * Two audio tracks and three subtitle tracks, one of them bitmap.
 *
 * A bitmap track is in here on purpose: it is the case the subtitle menu has to
 * refuse as a second layer, and a workbench that only ever shows the happy path
 * is a workbench that never renders the branch nobody has looked at.
 */
const DEMO_TRACKS: MediaTracks = {
  video: [
    {
      id: "v0",
      type: "video",
      index: 0,
      isDefault: true,
      isForced: false,
      codec: "HEVC Main 10",
      codecId: "hevc",
      width: 3840,
      height: 2160,
      frameRate: 23.976,
      bitDepth: 10,
      pixelFormat: "yuv420p10le",
      colorSpace: "bt2020nc",
      dynamicRange: "hdr10",
      bitrate: 18_400_000,
    },
  ],
  audio: [
    {
      id: "a0",
      type: "audio",
      index: 1,
      isDefault: true,
      isForced: false,
      language: "eng",
      label: "English 5.1",
      codec: "E-AC-3",
      codecId: "eac3",
      channels: 6,
      channelLayout: "5.1",
      sampleRate: 48_000,
      bitrate: 640_000,
    },
    {
      id: "a1",
      type: "audio",
      index: 2,
      isDefault: false,
      isForced: false,
      language: "jpn",
      label: "日本語 2.0",
      codec: "AAC",
      codecId: "aac",
      channels: 2,
      channelLayout: "stereo",
      sampleRate: 48_000,
      bitrate: 192_000,
    },
  ],
  subtitle: [
    {
      id: "s0",
      type: "subtitle",
      index: 3,
      isDefault: true,
      isForced: false,
      language: "eng",
      label: "English",
      delivery: "external",
      format: "vtt",
      isBitmap: false,
      isNative: false,
      url: "luma://showcase/english.vtt",
    },
    {
      id: "s1",
      type: "subtitle",
      index: 4,
      isDefault: false,
      isForced: false,
      language: "jpn",
      label: "日本語",
      delivery: "external",
      format: "ass",
      isBitmap: false,
      isNative: false,
      url: "luma://showcase/japanese.ass",
    },
    {
      id: "s2",
      type: "subtitle",
      index: 5,
      isDefault: false,
      isForced: false,
      language: "eng",
      label: "English (PGS)",
      delivery: "embedded",
      isBitmap: true,
      isNative: false,
    },
  ],
  chapters: DEMO_CHAPTERS,
};

/**
 * A quality ladder with an `auto` entry, because the menu's selected-row
 * arithmetic only has something to prove when one of the rows is not a
 * resolution.
 */
const DEMO_QUALITIES: readonly EngineQuality[] = [
  { id: "auto", label: "Auto", isAuto: true },
  { id: "2160", label: "2160p", width: 3840, height: 2160, bitrate: 18_400_000 },
  { id: "1080", label: "1080p", width: 1920, height: 1080, bitrate: 6_200_000 },
  { id: "720", label: "720p", width: 1280, height: 720, bitrate: 2_800_000 },
  { id: "480", label: "480p", width: 854, height: 480, bitrate: 900_000 },
];

/** Somewhere in the middle, so the timeline has a played half and a buffered head. */
const DEMO_START_SECONDS = 744;
const DEMO_BUFFERED = [
  { start: 0, end: 1180 },
  { start: 1100, end: 1500 },
];

export interface DemoPlayer {
  readonly controller: PlayerController;
  readonly engine: FakeEngine;
  /** Reload from the start. Wired to the failure panel's retry button. */
  reload(): Promise<void>;
  /** The states a person wants to see, as buttons. */
  readonly actions: readonly DemoAction[];
}

export interface DemoAction {
  readonly label: string;
  /** One line on what state this puts the player in. */
  readonly effect: string;
  run(): void;
}

function createDemoPlayer(): DemoPlayer {
  const engine = new FakeEngine({ frameRate: 23.976 });

  // The workbench owns metadata, so the engine must not invent it.
  //
  // `autoLoad` defaults to on, which means `load` finishes itself with
  // `this.loadDuration ?? this.duration ?? 300`. That `??` is a trap: `duration`
  // is initialised to `0`, and `0` is not nullish, so the fallback never fires
  // and the load lands on a zero-length media — which the state machine reads as
  // a live stream and reports as an infinite duration. The explicit
  // `finishLoad(DEMO_DURATION_SECONDS)` below then does nothing, because the
  // state is already `ready` and a second `loaded` event is not a transition.
  //
  // Set here rather than left to `loadDuration` because the duration is not the
  // only thing being driven: tracks, qualities and buffered ranges all arrive
  // from this file too, and the one that decides when is the one that knows what
  // is coming.
  engine.autoLoad = false;

  const controller = new PlayerController({ engine, autoplay: false });

  const actions: readonly DemoAction[] = [
    {
      label: "Play",
      effect: "playing, with the position advancing on the engine's own clock",
      run: () => engine.reportPlaying(),
    },
    {
      label: "Pause",
      effect: "paused",
      run: () => engine.reportPaused(),
    },
    {
      label: "Buffer",
      effect: "buffering — the spinner, and a timeline that stops advancing",
      run: () => engine.stall(),
    },
    {
      label: "Resume",
      effect: "back to playing, from wherever the stall left it",
      run: () => engine.refill(),
    },
    {
      label: "Seek",
      effect: "seeking, then settling on the position the engine lands at",
      run: () => {
        engine.beginSeek();
        engine.tick(2100);
        engine.finishSeek(2106);
      },
    },
    {
      label: "End",
      effect: "ended — and, with a queue, the advance to the next item",
      run: () => engine.endOfMedia(),
    },
    {
      label: "Fail (retryable)",
      effect: "the failure panel, with a retry button",
      run: () => {
        engine.failWith(
          new MediaError("network", "The connection to the source was interrupted.", {
            retryable: true,
            details: { status: 503 },
          }),
        );
      },
    },
    {
      label: "Fail (permanent)",
      effect: "the same panel without retry — a codec that is not there cannot be retried",
      run: () => {
        engine.failWith(
          new MediaError("unsupported-format", "This file uses a codec Luma cannot decode.", {
            details: { codec: "vc-1" },
          }),
        );
      },
    },
  ];

  async function reload(): Promise<void> {
    await controller.openSource(testSource("luma-demo.mkv"));

    // `openSource` resolves to nothing, so the question "did it take" is asked
    // of the state rather than of a return value. `loading` is the answer that
    // means yes: the engine has been handed the source and has not reported
    // metadata yet — which is exactly the window `finishLoad` below fills.
    if (controller.getState().status !== "loading") return;

    // The order matters and is the opposite of the obvious one. A media element
    // knows its duration only once it has metadata, so `durationchange` arrives
    // *after* the load resolves; pushing the duration in first means the
    // timeline has a length to draw before the state machine has been told the
    // media is ready.
    engine.finishLoad(DEMO_DURATION_SECONDS);
    engine.setTracks(DEMO_TRACKS);
    engine.setQualities(DEMO_QUALITIES);
    engine.setBuffered(DEMO_BUFFERED);
    engine.tick(DEMO_START_SECONDS);
  }

  return { controller, engine, reload, actions };
}

let shared: DemoPlayer | undefined;

/**
 * The workbench's one player, created on first use.
 *
 * The load is started here rather than by the caller, so that a section renders
 * it and does nothing else — no effect, no state, no dependency array, and no
 * second load from `StrictMode`'s second mount.
 */
export function demoPlayer(): DemoPlayer {
  if (shared === undefined) {
    shared = createDemoPlayer();
    void shared.reload().catch((cause: unknown) => {
      // A workbench that throws during module evaluation takes the whole page
      // with it, including the sections that have nothing to do with the player.
      // The console is the right place for this one.
      console.error("the demo player could not be loaded", cause);
    });
  }
  return shared;
}

export const DEMO = {
  duration: DEMO_DURATION_SECONDS,
  start: DEMO_START_SECONDS,
  chapters: DEMO_CHAPTERS,
  tracks: DEMO_TRACKS,
  qualities: DEMO_QUALITIES,
} as const;
