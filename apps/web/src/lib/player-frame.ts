/** One queue and clock. Each media kind has its own node outside React.
 * Swapping the engine retires its listeners, URL and source before loading
 * the next node. Layout and route changes only move the active node.
 */
import { isLikelyAudioSource } from "./playback-plan-runner";
import type { MediaSource } from "@luma/media-core";
import { PlayerController, type LocalSourceResolver, type QueueEntry } from "@luma/player-core";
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
  readonly element: HTMLMediaElement;
  /**
   * Stable for the frame's whole life, including across engine swaps — which is
   * what lets the UI hold a reference to it rather than to a snapshot.
   */
  readonly controller: PlayerController;
  /** Make this source current and retain the rest of the queue. */
  open(source: MediaSource, options?: { readonly autoplay?: boolean }): Promise<void>;
  /** Replace the queue and start with its first entry. */
  openQueue(
    entries: readonly QueueEntry[],
    options?: { readonly autoplay?: boolean },
  ): Promise<void>;
  /** Which engine is loaded right now. Changes across an `open`. */
  engineKind(): PlaybackEngineKind;
  registerStreamOverride(key: string, streamUrl: string): () => void;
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
  const audio = document.createElement("audio");
  const video = document.createElement("video");
  video.playsInline = true;
  let element: HTMLMediaElement = video;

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

  let kind: PlaybackEngineKind = "progressive";
  let swapping = Promise.resolve();
  let ready = true;

  // Serialize only selection. A slow HLS import must never install a second
  // engine over a newer request. The controller discards superseded loads.
  function prepareEngine(source: MediaSource): Promise<void> {
    const wanted = engineKindFor(source);
    const target = isLikelyAudioSource(source) ? audio : video;
    const selected = swapping.then(async () => {
      if (ready && wanted === kind && target === element) return;
      ready = false;
      await controller.replaceEngine(async () => {
        const engine = await buildEngine(wanted, { element: target, resolveLocalSource });
        kind = wanted;
        element = target;
        ready = true;
        return engine;
      });
    });
    swapping = selected.catch(() => {});
    return selected;
  }

  const controller = new PlayerController({
    engine: createProgressiveEngine({ element, resolveLocalSource }),
    prepareEngine,
    autoplay: true,
    ...(options.progressStore === undefined ? {} : { progressStore: options.progressStore }),
  });

  return {
    get element() {
      return element;
    },
    controller,
    engineKind: () => kind,

    registerStreamOverride(key, streamUrl) {
      const old = streamOverrides.get(key);
      streamOverrides.set(key, streamUrl);
      return () => {
        if (streamOverrides.get(key) !== streamUrl) return;
        if (old) streamOverrides.set(key, old);
        else streamOverrides.delete(key);
      };
    },

    async open(source, openOptions = {}): Promise<void> {
      await controller.openEntry({ id: source.id, source }, openOptions.autoplay);
    },

    async openQueue(entries, openOptions = {}): Promise<void> {
      const first = entries[0];
      if (!first) return;
      await controller.loadQueue(entries, {
        startAtId: first.id,
        autoplay: openOptions.autoplay ?? true,
      });
    },

    async jumpToEntry(id): Promise<void> {
      if (controller.getQueue().currentId === id) {
        await controller.play();
        return;
      }
      await controller.jumpTo(id);
    },

    async nextEntry(): Promise<void> {
      await controller.next();
    },

    async previousEntry(): Promise<void> {
      await controller.previous();
    },

    async destroy(): Promise<void> {
      streamOverrides.clear();
      await controller.destroy();
    },
  };
}
