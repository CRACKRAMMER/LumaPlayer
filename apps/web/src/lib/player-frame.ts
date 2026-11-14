/**
 * The one media element, and the controller over it.
 *
 * This file is the answer to "who owns the `<video>`". `@luma/media-ui` does not
 * create it — `PlayerRoot` takes it as a `surface` prop and appends it into the
 * viewport — because the engine has to be constructed with the element before
 * anything else touches it: `WebPlaybackEngine` attaches its sixteen element
 * listeners in its constructor, so an element React mounted first would have a
 * `src` set by someone and a race nobody could reproduce.
 *
 * So it is created here, outside React, before the first render. That also
 * settles the lifetime question by construction: a `useState` initialiser would
 * be double-invoked under `StrictMode`, and one of the two discarded frames
 * would own a live engine over an element nobody ever mounts. Nothing in this
 * file is reachable from two React trees, because React never creates it.
 *
 * ## Why the element is always a `<video>`
 *
 * An audio source plays perfectly well in a video element, and the alternative —
 * choosing the element kind per source — would mean the element could not exist
 * until a source did, which is exactly the ordering this file exists to avoid.
 * What an audio-only source costs is one empty rectangle, which is what music
 * mode's own surface covers with artwork.
 *
 * ## The engine choice, and what a change costs
 *
 * `player-core` deliberately has no engine selection: it exports the three
 * engines and `PlayerController` takes whichever it is given. The choice is made
 * in `playback-engine.ts`, and this file is where it is acted on — `open` swaps
 * the engine when the source needs a different kind than the one loaded.
 *
 * The swap goes through `PlayerController.replaceEngine`, so the queue, the
 * history, the resume position, the volume, the rate and the A-B section all
 * survive it: the element, the controller and the React tree above it are the
 * same objects before and after. Only the engine is new. That is why the first
 * engine is the progressive one — it costs nothing to build, so the frame can
 * hand a live controller to the very first render, before anything is open.
 */

import type { MediaSource } from "@luma/media-core";
import {
  currentEntry,
  PlayerController,
  type LocalSourceResolver,
  type QueueEntry,
} from "@luma/player-core";
// Type-only, and by namespace: `player-core` exports the modules a player is
// *made of* as namespaces rather than flattening them, so the resume store's
// interface is `resume.ProgressStore` and not a bare name off the root.
import type { resume } from "@luma/player-core";
import {
  buildEngine,
  createProgressiveEngine,
  engineKindFor,
  type PlaybackEngineKind,
} from "./playback-engine";

export interface PlayerFrame {
  /**
   * The element the engines drive. The app mounts this and hands it to
   * `PlayerRoot`'s `surface`; nothing else may set its `src`.
   */
  readonly element: HTMLVideoElement;
  /**
   * Stable for the frame's whole life, including across engine swaps — which is
   * what lets the UI hold a reference to it rather than to a snapshot.
   */
  readonly controller: PlayerController;
  /** Open a source. Rejects with a `MediaError` the caller can classify. */
  open(source: MediaSource, options?: { readonly autoplay?: boolean }): Promise<void>;
  /**
   * Open a list of sources: the first plays, the rest follow it in the queue.
   *
   * A separate entry point rather than "call `open`, then `enqueue`", because
   * the two-step does not do what it looks like it does. `enqueue` starts
   * playing when the *queue* has no current entry, and `openSource` deliberately
   * does not touch the queue — so after an `open` the queue is still empty, the
   * enqueue therefore starts playing, and the file that was supposed to follow
   * the first one becomes the thing that plays instead. It is not an ordering
   * problem: the wrong one wins in both orders.
   *
   * `loadQueue` is the controller's own answer — it replaces the queue and plays
   * the entry named by `startAtId` — and this method is where it is reached from,
   * because this is the only object that knows the engine may need replacing
   * first.
   */
  openQueue(
    entries: readonly QueueEntry[],
    options?: { readonly autoplay?: boolean },
  ): Promise<void>;
  /** Which engine is loaded right now. Changes across an `open`. */
  engineKind(): PlaybackEngineKind;
  registerStreamOverride(key: string, streamUrl: string): void;
  jumpToEntry(id: string): Promise<void>;
  nextEntry(): Promise<void>;
  previousEntry(): Promise<void>;
  destroy(): Promise<void>;
}

export interface PlayerFrameOptions {
  /** Absent on the web, where a local path is unplayable by construction. */
  readonly resolveLocalSource?: LocalSourceResolver;
  /** Where resume positions are read and written. Absent disables resume. */
  readonly progressStore?: resume.ProgressStore;
}

export function createPlayerFrame(options: PlayerFrameOptions = {}): PlayerFrame {
  const element = document.createElement("video");

  // `playsInline` is the one attribute that must be set as a property rather
  // than left to the engine: without it, iOS Safari takes any programmatic
  // `play()` fullscreen, which is a platform behaviour and not a media one. The
  // rest — `preload`, `crossOrigin`, `src` — belongs to the engine, which is the
  // only thing that knows what it is loading.
  element.playsInline = true;
  // Tells the browser this element is not a target for its own native controls;
  // the app draws its own, and two sets would both answer the same click.
  element.controls = false;

  const streamOverrides = new Map<string, string>();
  const resolveLocalSource: LocalSourceResolver | undefined =
    options.resolveLocalSource === undefined
      ? (source) => {
          const byId = streamOverrides.get(source.id);
          if (byId !== undefined) return byId;
          if (source.kind === "file") {
            const byPath = streamOverrides.get(source.path);
            if (byPath !== undefined) return byPath;
          }
          return undefined;
        }
      : (source) => {
          const byId = streamOverrides.get(source.id);
          if (byId !== undefined) return byId;
          if (source.kind === "file") {
            const byPath = streamOverrides.get(source.path);
            if (byPath !== undefined) return byPath;
          }
          return options.resolveLocalSource?.(source);
        };

  const engineOptions: Parameters<typeof buildEngine>[1] = {
    element,
    resolveLocalSource,
  };

  let kind: PlaybackEngineKind = "progressive";

  /**
   * Put the engine the source needs in place, if it is not already there.
   *
   * Awaited before the source is handed over rather than raced with it: the
   * factory imports a library on the streaming paths, and handing the source to
   * the old engine meanwhile would start a fetch for a file the element cannot
   * demux.
   */
  async function selectEngineFor(source: MediaSource): Promise<void> {
    const wanted = engineKindFor(source);
    if (wanted === kind) return;
    await controller.replaceEngine(() => buildEngine(wanted, engineOptions));
    kind = wanted;
  }

  const controller = new PlayerController({
    engine: createProgressiveEngine(engineOptions),
    // The app decides when media starts, not the controller: a library grid that
    // began playing the moment a row was focused would be a surprising product,
    // and every call site here passes what it wants explicitly.
    autoplay: false,
    ...(options.progressStore === undefined ? {} : { progressStore: options.progressStore }),
  });

  let manualQueueAction = false;
  let autoAdvancePlayPending = false;

  const offQueueEntry = controller.on("queue-entry-changed", () => {
    if (!manualQueueAction) autoAdvancePlayPending = true;
  });

  const offMediaLoaded = controller.on("media-loaded", () => {
    if (!autoAdvancePlayPending) return;
    autoAdvancePlayPending = false;
    if (controller.getState().status !== "error") {
      void controller.play().catch(() => {});
    }
  });

  const offError = controller.on("error", () => {
    autoAdvancePlayPending = false;
  });

  function currentQueueEntry(): QueueEntry | undefined {
    return currentEntry(controller.getQueue());
  }

  return {
    element,
    controller,
    engineKind: () => kind,

    registerStreamOverride(key, streamUrl): void {
      streamOverrides.set(key, streamUrl);
    },

    async open(source, openOptions = {}): Promise<void> {
      manualQueueAction = true;
      autoAdvancePlayPending = false;
      try {
        await selectEngineFor(source);
        await controller.openSource(source, {
          autoplay: openOptions.autoplay ?? true,
        });
      } finally {
        manualQueueAction = false;
      }
    },

    async openQueue(entries, openOptions = {}): Promise<void> {
      const first = entries[0];
      // An empty list is not an error, it is nothing to do — the same answer
      // `loadQueue` gives, reached without disturbing whatever is playing.
      if (first === undefined) return;

      manualQueueAction = true;
      autoAdvancePlayPending = false;
      try {
        // Chosen from the *first* entry, which is the one about to play. A queue
        // whose later entries need a different engine is a queue that will
        // re-select when it advances — `openQueue` is not the only thing that
        // loads, and it does not need to be, because `replaceEngine` is cheap and
        // the controller drives it from here only for the entry it starts on.
        await selectEngineFor(first.source);

        await controller.loadQueue(entries, { startAtId: first.id });

        // `loadQueue` plays through the controller's own `autoplayEnabled`, which
        // this frame sets to `false` on purpose — the app decides when media
        // starts. So the play is explicit here, and the alternative (constructing
        // the controller with autoplay on) would give the same answer for the
        // queue and the wrong one for everything else.
        //
        // Guarded on the state, because a load that failed has already put the
        // player in `error` and reported why. Pressing play on a dead engine
        // produces a second failure for one problem, and the panel would show
        // whichever arrived second.
        if (openOptions.autoplay !== false && controller.getState().status !== "error") {
          await controller.play();
        }
      } finally {
        manualQueueAction = false;
      }
    },

    async jumpToEntry(id): Promise<void> {
      const entry = controller.getQueue().entries.find((candidate) => candidate.id === id);
      if (entry === undefined) return;
      manualQueueAction = true;
      autoAdvancePlayPending = false;
      try {
        await selectEngineFor(entry.source);
        await controller.jumpTo(id);
        if (controller.getState().status !== "error") {
          await controller.play();
        }
      } finally {
        manualQueueAction = false;
      }
    },

    async nextEntry(): Promise<void> {
      manualQueueAction = true;
      autoAdvancePlayPending = false;
      try {
        await controller.next();
        const entry = currentQueueEntry();
        if (entry !== undefined && engineKindFor(entry.source) !== kind) {
          await selectEngineFor(entry.source);
          await controller.openSource(entry.source, { autoplay: true });
          return;
        }
        if (controller.getState().status !== "error") {
          await controller.play();
        }
      } finally {
        manualQueueAction = false;
      }
    },

    async previousEntry(): Promise<void> {
      manualQueueAction = true;
      autoAdvancePlayPending = false;
      try {
        await controller.previous();
        const entry = currentQueueEntry();
        if (entry !== undefined && engineKindFor(entry.source) !== kind) {
          await selectEngineFor(entry.source);
          await controller.openSource(entry.source, { autoplay: true });
          return;
        }
        if (controller.getState().status !== "error") {
          await controller.play();
        }
      } finally {
        manualQueueAction = false;
      }
    },

    async destroy(): Promise<void> {
      offQueueEntry();
      offMediaLoaded();
      offError();
      // Only the controller: `PlayerController.destroy()` awaits its progress
      // flush, unsubscribes, and then destroys the engine. Calling both would
      // tear the engine down twice, which is idempotent and therefore silent —
      // the kind of double teardown that hides a real one later.
      await controller.destroy();
    },
  };
}
