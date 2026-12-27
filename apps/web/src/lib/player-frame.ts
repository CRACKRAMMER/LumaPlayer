/** One queue and clock. Each media kind has its own node outside React.
 * Swapping the engine retires its listeners, URL and source before loading
 * the next node. Layout and route changes only move the active node.
 */
import { isLikelyAudioSource } from "./playback-plan-runner";
import type { MediaSource } from "@luma/media-core";
import type { MpvContract } from "@luma/platform";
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
  readonly element: HTMLElement;
  /**
   * Stable for the frame's whole life, including across engine swaps — which is
   * what lets the UI hold a reference to it rather than to a snapshot.
   */
  readonly controller: PlayerController;
  /** Mint a unique queue entry id so repeated tracks can coexist in the queue. */
  nextEntryId(sourceId: string): string;
  /** Make this source current and retain the rest of the queue. */
  open(
    source: MediaSource,
    options?: { readonly autoplay?: boolean; readonly title?: string },
  ): Promise<void>;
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
  /** Optional desktop native `libmpv` playback bridge. */
  readonly mpv?: MpvContract;
}

export function createPlayerFrame(options: PlayerFrameOptions = {}): PlayerFrame {
  const audio = document.createElement("audio");
  const video = document.createElement("video");
  video.playsInline = true;
  const image = document.createElement("img");
  image.draggable = false;
  const nativeSurface = document.createElement("div");
  nativeSurface.dataset["nativeSurface"] = "mpv";
  nativeSurface.className = "h-full w-full bg-transparent";
  let element: HTMLElement = video;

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
  let swapGeneration = 0;
  let ready = true;
  let entryCounter = 0;

  const nextEntryId = (sourceId: string): string => {
    entryCounter += 1;
    return `${sourceId}#${String(entryCounter)}`;
  };

  // Serialize only active selection and drop superseded builds before installing
  // them so a slow HLS/DASH import cannot block or overwrite a newer source.
  function prepareEngine(source: MediaSource): Promise<void> {
    const myGen = ++swapGeneration;
    const selected = swapping.then(async () => {
      if (myGen !== swapGeneration) return;
      const hasOverride =
        streamOverrides.has(source.id) ||
        (source.kind === "file" && streamOverrides.has(source.path));

      let mpvAvailable = false;
      if (!hasOverride && options.mpv !== undefined) {
        const current = options.mpv.availability;
        const status =
          current.available && !current.renderReady
            ? await options.mpv.status().catch(() => current)
            : current;
        mpvAvailable =
          status.available && (status.renderReady || isLikelyAudioSource(source));
      }
      if (myGen !== swapGeneration) return;

      const wanted = engineKindFor(source, { mpvAvailable });
      const target =
        wanted === "image"
          ? image
          : wanted === "mpv"
            ? nativeSurface
            : isLikelyAudioSource(source)
              ? audio
              : video;
      if (ready && wanted === kind && target === element) return;
      ready = false;
      await controller.replaceEngine(async () => {
        const engine = await buildEngine(wanted, {
          element: target,
          resolveLocalSource,
          ...(options.mpv === undefined ? {} : { mpv: options.mpv }),
        });
        if (myGen !== swapGeneration) {
          void engine.destroy().catch(() => {});
          throw new Error("Superseded engine swap");
        }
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
    engine: createProgressiveEngine({ element: video, resolveLocalSource }),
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
    nextEntryId,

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
      const entry: QueueEntry =
        openOptions.title === undefined
          ? { id: nextEntryId(source.id), source }
          : { id: nextEntryId(source.id), source, title: openOptions.title };
      await controller.openEntry(entry, openOptions.autoplay);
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
