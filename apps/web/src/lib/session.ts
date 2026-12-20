/**
 * The composition root: everything Luma is made of, built once, wired together.
 *
 * Every package below this file takes what it needs as a constructor argument —
 * a repository, a clock, an enumerator, a prober, an engine — precisely so that
 * none of them has to know where those come from. This is where they come from.
 * It is the top of the dependency graph, the only file that names a concrete
 * backend, and the only file that has to change when one is added: the desktop
 * entry point builds a different `PlatformAdapter` and hands it to the same
 * function, and nothing above this line can tell the difference.
 *
 * ## Why one object rather than a module of singletons
 *
 * A session is a *thing* that can be built and disposed, not a set of globals.
 * `dispose()` exists because the alternative — a dragged-in module that outlives
 * the React tree — keeps the whole store alive behind its closure, and because
 * the desktop's database handle has to be released before the shell can upgrade
 * it. Tests build sessions too, which is only possible when the wiring is a
 * function call.
 *
 * ## What is deliberately *not* here
 *
 * No React. This file is plain TypeScript with no JSX and no hooks, so a test
 * can build a session and drive it without mounting anything — and so the
 * screens cannot reach the wiring by importing the module they already have,
 * which is how a "context" turns into a second dependency graph. The tree gets
 * this object as a prop from `main.tsx`, once.
 */

import { LibraryScanner, LibraryService, ScanStatus, systemClock } from "@luma/library-core";
import { resolveTarget, type CapabilityRecord, type MediaSource } from "@luma/media-core";
import type { MediaControlCommand, PlatformAdapter } from "@luma/platform";
import type { LocalSourceResolver } from "@luma/player-core";
import { detectSessionCapabilities, isLikelyAudioSource } from "./playback-plan-runner";
import { createPlayerFrame, type PlayerFrame } from "./player-frame";
import { createLibraryProgressStore } from "./progress-store";

export interface LumaSession {
  /** The backend this session was built over. Read by the app for capabilities. */
  readonly platform: PlatformAdapter;
  readonly library: LibraryService;
  readonly scanner: LibraryScanner;
  /** Shared with the scanner, so the UI and the scanner see one progress value. */
  readonly scanStatus: ScanStatus;
  /**
   * The active audio or video element, its engines and its controller.
   *
   * Built with the session rather than when the player screen opens. The element
   * has to exist before the engine that attaches to it, and the controller has
   * to exist before the tree that renders `PlayerRoot` — so making it lazy would
   * mean the player screen's first render has no controller to pass, and every
   * consumer of it would need a loading branch for a state that lasts one tick.
   * Only the active element is attached to a playback surface.
   */
  readonly player: PlayerFrame;
  capabilities(): CapabilityRecord;
  recordOpened(source: MediaSource, title?: string): Promise<void>;
  sourceForId(mediaId: string): MediaSource | undefined;
  dispose(): Promise<void>;
}

export interface SessionOptions {
  readonly platform: PlatformAdapter;
  /** Absent on the web, supplied by the desktop entry point. */
  readonly resolveLocalSource?: LocalSourceResolver;
}

export function createSession(options: SessionOptions): LumaSession {
  const { platform } = options;

  const library = new LibraryService(platform.storage.repository, { clock: systemClock });
  const sessionSources = new Map<string, MediaSource>();

  const scanStatus = new ScanStatus();
  const scanner = new LibraryScanner({
    repository: platform.storage.repository,
    clock: systemClock,
    enumerator: platform.scanning.enumerator,
    prober: platform.scanning.prober,
    status: scanStatus,
  });

  const player = createPlayerFrame({
    // The resume rows the library already keeps. Passing the store is what makes
    // a reopened item continue where it stopped; leaving it off would still play
    // everything, just from the beginning every time.
    progressStore: createLibraryProgressStore(library),
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),
  });

  const mediaControls = platform.system.mediaControls;
  const mediaUnsubscribes: Array<() => void> = [];

  if (mediaControls !== undefined) {
    let activeSource: MediaSource | undefined;
    const syncMetadata = (durationSeconds?: number, positionSeconds?: number): void => {
      if (!activeSource) return;
      const resolved = resolveTarget(activeSource);
      void mediaControls
        .setNowPlaying({
          title: resolved.displayName,
          ...(durationSeconds === undefined || !Number.isFinite(durationSeconds)
            ? {}
            : { durationSeconds }),
          ...(positionSeconds === undefined ? {} : { positionSeconds }),
        })
        .catch(() => {});
    };

    mediaUnsubscribes.push(
      player.controller.on("source-changed", ({ source }) => {
        activeSource = source;
        if (source) syncMetadata();
        else void mediaControls.clear().catch(() => {});
      }),
      player.controller.on("media-loaded", ({ source, duration }) => {
        if (source.id !== activeSource?.id) return;
        const state = player.controller.getState();
        syncMetadata(duration, "position" in state ? state.position : 0);
      }),
      player.controller.on("seeked", ({ position }) => {
        const state = player.controller.getState();
        if ("duration" in state) syncMetadata(state.duration, position);
      }),
    );

    mediaUnsubscribes.push(
      player.controller.on("state-changed", ({ state }) => {
        const mapped =
          state.status === "playing"
            ? "playing"
            : state.status === "paused"
              ? "paused"
              : state.status === "idle" ||
                  state.status === "ready" ||
                  state.status === "ended" ||
                  state.status === "error"
                ? "stopped"
                : undefined;
        if (mapped === undefined) return;
        void mediaControls.setPlaybackState(mapped).catch(() => {});
      }),
    );

    mediaUnsubscribes.push(
      mediaControls.onCommand((command: MediaControlCommand) => {
        if (!activeSource) return;
        switch (command) {
          case "play":
            void player.controller.play().catch(() => {});
            break;
          case "pause":
            void player.controller.pause().catch(() => {});
            break;
          case "toggle":
            void player.controller.togglePlay().catch(() => {});
            break;
          case "stop":
            void player.controller.stop().catch(() => {});
            break;
          case "next":
            void player.nextEntry().catch(() => {});
            break;
          case "previous":
            void player.previousEntry().catch(() => {});
            break;
          case "seek-forward":
            void player.controller.seekBy(10).catch(() => {});
            break;
          case "seek-backward":
            void player.controller.seekBy(-10).catch(() => {});
            break;
        }
      }),
    );
  }

  return {
    platform,
    library,
    scanner,
    scanStatus,
    player,

    capabilities(): CapabilityRecord {
      return detectSessionCapabilities();
    },

    async recordOpened(source: MediaSource, title?: string): Promise<void> {
      const resolved = resolveTarget(source);
      sessionSources.set(resolved.id, resolved);
      if (sessionSources.size > 200) {
        const firstKey = sessionSources.keys().next().value;
        if (firstKey !== undefined) sessionSources.delete(firstKey);
      }

      const kind = isLikelyAudioSource(resolved) ? "audio" : "video";
      try {
        await library.recordPlay({
          mediaId: resolved.id,
          title: title ?? resolved.displayName,
          kind,
          completed: false,
          origin: resolved.origin,
        });
      } catch {
        // History recording failures must never interrupt media playback.
      }
    },

    sourceForId(mediaId: string): MediaSource | undefined {
      return sessionSources.get(mediaId);
    },

    async dispose(): Promise<void> {
      for (const unsubscribe of mediaUnsubscribes) unsubscribe();
      if (mediaControls !== undefined) {
        void mediaControls.clear().catch(() => {});
      }
      // The player first: it is the only thing with in-flight work — a progress
      // write the user would otherwise lose — and the library it writes through
      // has to still be usable while that lands.
      await player.destroy();
      platform.dispose();
    },
  };
}
