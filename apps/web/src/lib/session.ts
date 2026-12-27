/**
 * The composition root: everything Luma is made of, built once, wired together.
 */

import { LibraryScanner, LibraryService, ScanStatus, systemClock } from "@luma/library-core";
import { isMediaError, resolveTarget, type CapabilityRecord, type MediaSource } from "@luma/media-core";
import type {
  MediaControlCommand,
  MediaJobHandle,
  PlatformAdapter,
  TranscodePreset,
} from "@luma/platform";
import type { LocalSourceResolver, QueueEntry } from "@luma/player-core";
import {
  detectSessionCapabilities,
  isLikelyAudioSource,
  isLikelyImageSource,
} from "./playback-plan-runner";
import {
  clearPersistedClientState,
  loadPersistedPlaybackSession,
  loadPlaybackPreferences,
  mediaSourceFromRef,
  savePersistedPlaybackSession,
  savePlaybackPreferences,
  sourceRefFromMediaSource,
  type PersistedSessionEntry,
} from "./playback-preferences";
import { createPlayerFrame, type PlayerFrame } from "./player-frame";
import { createLibraryProgressStore } from "./progress-store";
import { replayableFileHandles } from "./web-local-source";

export type ConversionMode = "mp4" | TranscodePreset;

export interface ConversionState {
  readonly status: "idle" | "running" | "switching" | "completed" | "failed" | "cancelled";
  readonly sourceId?: string;
  readonly sourcePath?: string;
  readonly mode?: ConversionMode;
  readonly percent: number | null;
  readonly hasDuration: boolean;
  readonly streamUrl?: string;
  readonly error?: string;
}

export interface StartConversionRequest {
  readonly source: MediaSource;
  readonly input: { readonly path: string };
  readonly mode: ConversionMode;
  readonly durationSeconds?: number;
  readonly onConverted: (source: MediaSource, streamUrl: string) => Promise<void>;
}

export type ConversionOutcome =
  | { readonly status: "completed"; readonly streamUrl: string }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "ignored" };

export interface ConversionManager {
  getState(): ConversionState;
  subscribe(listener: () => void): () => void;
  start(request: StartConversionRequest): Promise<ConversionOutcome>;
  cancel(): boolean;
  cancelIfSourceChanged(activeSourceId: string | undefined): void;
  hasConverted(sourceId: string): boolean;
  markConverted(sourceId: string): void;
}

export interface SleepTimerSnapshot {
  readonly deadline: number | null;
  readonly remaining: number;
}

export interface SleepTimerManager {
  getSnapshot(): SleepTimerSnapshot;
  subscribe(listener: () => void): () => void;
  start(minutes: number): void;
  setActive(active: boolean): void;
  onExpire(listener: (ok: boolean) => void): () => void;
  dispose(): void;
}

export interface ThumbnailCache {
  get(id: string): string | undefined;
  has(id: string): boolean;
  set(id: string, url: string): void;
  hasFailed(id: string): boolean;
  markFailed(id: string): void;
  clearFailed(): void;
  snapshot(): ReadonlyMap<string, string>;
  clear(): void;
}

export interface LumaSession {
  /** The backend this session was built over. Read by the app for capabilities. */
  readonly platform: PlatformAdapter;
  readonly library: LibraryService;
  readonly scanner: LibraryScanner;
  /** Shared with the scanner, so the UI and the scanner see one progress value. */
  readonly scanStatus: ScanStatus;
  /** The active audio or video element, its engines and its controller. */
  readonly player: PlayerFrame;
  /**
   * Session-scoped FFmpeg remux/transcode manager so closing the inspector
   * drawer or switching views never cancels an active conversion silently.
   */
  readonly conversion: ConversionManager;
  /** Session-scoped sleep timer external store so 1s ticks never re-render AppShell. */
  readonly sleepTimer: SleepTimerManager;
  /** Session-scoped bounded LRU cache of local media thumbnail object URLs. */
  readonly thumbnails: ThumbnailCache;
  /** Optional local file/handle resolver used for direct previews and playback. */
  readonly resolveLocalSource?: LocalSourceResolver;
  capabilities(): CapabilityRecord;
  recordOpened(source: MediaSource, title?: string): Promise<void>;
  restoreLastSession(): Promise<boolean>;
  clearPersistedSession(): void;
  clearAllData(): Promise<void>;
  sourceForId(mediaId: string): MediaSource | undefined;
  clearSessionSources(): void;
  removeSessionSources(ids: readonly string[]): void;
  dispose(): Promise<void>;
}

export interface SessionOptions {
  readonly platform: PlatformAdapter;
  /** Absent on the web unless supplied by the FSA resolver; supplied by the desktop entry point. */
  readonly resolveLocalSource?: LocalSourceResolver;
}

const IDLE_CONVERSION: ConversionState = {
  status: "idle",
  percent: null,
  hasDuration: false,
};

const MAX_THUMBNAIL_CACHE_ENTRIES = 300;

async function cancelJobHandle(handle: MediaJobHandle): Promise<void> {
  try {
    await handle.cancel();
  } catch {
    // The shell may have already stopped; caller detached this job.
  }
}

function createThumbnailCache(): ThumbnailCache {
  const entries = new Map<string, string>();
  const failed = new Set<string>();

  return {
    get(id: string): string | undefined {
      const existing = entries.get(id);
      if (existing !== undefined) {
        // Refresh LRU order.
        entries.delete(id);
        entries.set(id, existing);
      }
      return existing;
    },
    has(id: string): boolean {
      return entries.has(id);
    },
    set(id: string, url: string): void {
      failed.delete(id);
      const prev = entries.get(id);
      if (prev !== undefined && prev !== url) {
        if (prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        entries.delete(id);
      }
      entries.set(id, url);
      while (entries.size > MAX_THUMBNAIL_CACHE_ENTRIES) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestUrl = entries.get(oldestKey);
        if (oldestUrl !== undefined && oldestUrl.startsWith("blob:")) {
          URL.revokeObjectURL(oldestUrl);
        }
        entries.delete(oldestKey);
      }
    },
    hasFailed(id: string): boolean {
      return failed.has(id);
    },
    markFailed(id: string): void {
      failed.add(id);
    },
    clearFailed(): void {
      failed.clear();
    },
    snapshot(): ReadonlyMap<string, string> {
      return new Map(entries);
    },
    clear(): void {
      for (const url of entries.values()) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      }
      entries.clear();
      failed.clear();
    },
  };
}

function createSleepTimerManager(pausePlayback: () => Promise<void>): SleepTimerManager {
  let snapshot: SleepTimerSnapshot = { deadline: null, remaining: 0 };
  let active = false;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let visibilityAttached = false;
  const listeners = new Set<() => void>();
  const expireListeners = new Set<(ok: boolean) => void>();

  const emit = (next: SleepTimerSnapshot): void => {
    if (snapshot.deadline === next.deadline && snapshot.remaining === next.remaining) return;
    snapshot = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors.
      }
    }
  };

  const stopTimers = (): void => {
    if (tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    if (visibilityAttached && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", update);
      visibilityAttached = false;
    }
  };

  const notifyExpired = (ok: boolean): void => {
    for (const listener of [...expireListeners]) {
      try {
        listener(ok);
      } catch {
        // Ignore listener errors.
      }
    }
  };

  const update = (): void => {
    const deadline = snapshot.deadline;
    if (deadline === null) {
      stopTimers();
      return;
    }
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (seconds > 0 && active) {
      emit({ deadline, remaining: seconds });
      return;
    }
    stopTimers();
    const shouldPause = active && seconds === 0;
    emit({ deadline: null, remaining: 0 });
    if (!shouldPause) return;
    void pausePlayback().then(
      () => notifyExpired(true),
      () => notifyExpired(false),
    );
  };

  const ensureRunning = (): void => {
    if (snapshot.deadline === null) return;
    if (tickTimer === undefined) {
      tickTimer = setInterval(update, 1000);
    }
    if (!visibilityAttached && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", update);
      visibilityAttached = true;
    }
  };

  return {
    getSnapshot(): SleepTimerSnapshot {
      return snapshot;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start(minutes: number): void {
      if (!Number.isFinite(minutes) || minutes <= 0) {
        stopTimers();
        emit({ deadline: null, remaining: 0 });
        return;
      }
      const nextDeadline = Date.now() + minutes * 60_000;
      const nextRemaining = Math.round(minutes * 60);
      emit({ deadline: nextDeadline, remaining: nextRemaining });
      ensureRunning();
      if (!active) {
        queueMicrotask(update);
      }
    },
    setActive(nextActive: boolean): void {
      if (active === nextActive) return;
      active = nextActive;
      if (!active && snapshot.deadline !== null) {
        stopTimers();
        emit({ deadline: null, remaining: 0 });
      }
    },
    onExpire(listener: (ok: boolean) => void): () => void {
      expireListeners.add(listener);
      return () => {
        expireListeners.delete(listener);
      };
    },
    dispose(): void {
      stopTimers();
      listeners.clear();
      expireListeners.clear();
      snapshot = { deadline: null, remaining: 0 };
    },
  };
}

export function createSession(options: SessionOptions): LumaSession {
  const { platform } = options;

  const persistPrefsAllowed = platform.kind !== "memory";
  let queueRevision = 0;
  let dataRevision = 0;
  const clearSavedQueue = (): void => {
    queueRevision += 1;
    if (persistPrefsAllowed) savePersistedPlaybackSession(undefined);
  };
  const library = new LibraryService(platform.storage.repository, {
    clock: systemClock,
    onHistoryChange(enabled) {
      if (!enabled) clearSavedQueue();
    },
  });
  const sessionSources = new Map<string, MediaSource>();
  const thumbnails = createThumbnailCache();

  const scanStatus = new ScanStatus();
  const scanner = new LibraryScanner({
    repository: platform.storage.repository,
    clock: systemClock,
    enumerator: platform.scanning.enumerator,
    prober: platform.scanning.prober,
    status: scanStatus,
  });

  const player = createPlayerFrame({
    progressStore: createLibraryProgressStore(library),
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),
    ...(platform.mpv === undefined ? {} : { mpv: platform.mpv }),
  });

  // Hydrate persisted playback preferences (volume, mute, rate, repeat, shuffle).
  if (persistPrefsAllowed) {
    const savedPrefs = loadPlaybackPreferences();
    if (savedPrefs !== undefined) {
      if (savedPrefs.volume !== undefined) {
        void player.controller.setVolume(savedPrefs.volume).catch(() => {});
      }
      if (savedPrefs.muted !== undefined) {
        void player.controller.setMuted(savedPrefs.muted).catch(() => {});
      }
      if (savedPrefs.rate !== undefined) {
        void player.controller.setRate(savedPrefs.rate).catch(() => {});
      }
      if (savedPrefs.repeat !== undefined) {
        player.controller.setRepeat(savedPrefs.repeat);
      }
      if (savedPrefs.shuffle !== undefined) {
        player.controller.setShuffle(savedPrefs.shuffle);
      }
    }
  }

  const sleepTimer = createSleepTimerManager(() => player.controller.pause());

  // --- Session-scoped FFmpeg conversion manager ----------------------------

  let conversionState: ConversionState = IDLE_CONVERSION;
  const conversionListeners = new Set<() => void>();
  const convertedSourceIds = new Set<string>();
  let activeJob: {
    readonly sourceId: string;
    handle?: MediaJobHandle;
    switching: boolean;
  } | undefined;

  const emitConversion = (next: ConversionState): void => {
    if (
      conversionState.status === next.status &&
      conversionState.sourceId === next.sourceId &&
      conversionState.percent === next.percent &&
      conversionState.mode === next.mode &&
      conversionState.error === next.error &&
      conversionState.streamUrl === next.streamUrl
    ) {
      return;
    }
    conversionState = next;
    for (const listener of [...conversionListeners]) {
      try {
        listener();
      } catch {
        // UI listener errors must not break job lifecycle cleanup.
      }
    }
  };

  const cancelActiveConversion = (emitCancelled: boolean): boolean => {
    const job = activeJob;
    if (job === undefined) return false;
    activeJob = undefined;
    if (job.handle !== undefined) {
      void cancelJobHandle(job.handle);
    }
    emitConversion(
      emitCancelled
        ? {
            status: "cancelled",
            sourceId: job.sourceId,
            percent: null,
            hasDuration: false,
          }
        : IDLE_CONVERSION,
    );
    return true;
  };

  const conversion: ConversionManager = {
    getState(): ConversionState {
      return conversionState;
    },

    subscribe(listener: () => void): () => void {
      conversionListeners.add(listener);
      return () => {
        conversionListeners.delete(listener);
      };
    },

    cancel(): boolean {
      return cancelActiveConversion(true);
    },

    hasConverted(sourceId: string): boolean {
      return convertedSourceIds.has(sourceId);
    },

    markConverted(sourceId: string): void {
      convertedSourceIds.add(sourceId);
    },

    cancelIfSourceChanged(activeSourceId: string | undefined): void {
      if (activeJob !== undefined && !activeJob.switching && activeJob.sourceId !== activeSourceId) {
        cancelActiveConversion(false);
        return;
      }
      if (
        activeJob === undefined &&
        conversionState.status !== "idle" &&
        conversionState.sourceId !== activeSourceId
      ) {
        emitConversion(IDLE_CONVERSION);
      }
    },

    async start(request: StartConversionRequest): Promise<ConversionOutcome> {
      const tools = platform.mediaTools;
      if (activeJob !== undefined) return { status: "ignored" };
      if (!tools.available.includes("ffmpeg")) return { status: "ignored" };

      const durationSeconds = request.durationSeconds;
      const hasDuration =
        durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0;

      const job: {
        readonly sourceId: string;
        handle?: MediaJobHandle;
        switching: boolean;
      } = {
        sourceId: request.source.id,
        switching: false,
      };
      activeJob = job;

      emitConversion({
        status: "running",
        sourceId: request.source.id,
        sourcePath: request.input.path,
        mode: request.mode,
        percent: 0,
        hasDuration,
      });

      const onProgress = (seconds: number): void => {
        if (activeJob !== job || !Number.isFinite(seconds)) return;
        if (hasDuration && durationSeconds !== undefined) {
          const pct = Math.max(1, Math.min(99, Math.round((seconds / durationSeconds) * 100)));
          if (conversionState.percent === pct) return;
          emitConversion({
            ...conversionState,
            percent: pct,
          });
        }
      };

      try {
        const handle =
          request.mode === "mp4"
            ? await tools.startRemux?.(request.input, "mp4", onProgress)
            : await tools.startTranscode?.(request.input, { preset: request.mode }, onProgress);

        if (handle === undefined) {
          if (activeJob === job) {
            activeJob = undefined;
            emitConversion(IDLE_CONVERSION);
          }
          return { status: "ignored" };
        }

        if (activeJob !== job) {
          void handle.done.catch(() => {});
          void cancelJobHandle(handle);
          return { status: "cancelled" };
        }

        job.handle = handle;
        const result = await handle.done;
        if (activeJob !== job) return { status: "cancelled" };

        job.handle = undefined;
        job.switching = true;
        convertedSourceIds.add(request.source.id);
        emitConversion({
          status: "switching",
          sourceId: request.source.id,
          sourcePath: request.input.path,
          mode: request.mode,
          percent: 100,
          hasDuration: true,
          streamUrl: result.streamUrl,
        });

        await request.onConverted(request.source, result.streamUrl);
        if (activeJob !== job) return { status: "cancelled" };

        activeJob = undefined;
        emitConversion({
          status: "completed",
          sourceId: request.source.id,
          sourcePath: request.input.path,
          mode: request.mode,
          percent: null,
          hasDuration: true,
          streamUrl: result.streamUrl,
        });
        return { status: "completed", streamUrl: result.streamUrl };
      } catch (error: unknown) {
        if (activeJob !== job) return { status: "cancelled" };
        activeJob = undefined;
        if (isMediaError(error) && error.kind === "aborted") {
          emitConversion({
            status: "cancelled",
            sourceId: request.source.id,
            percent: null,
            hasDuration: false,
          });
          return { status: "cancelled" };
        }
        const reason = error instanceof Error ? error.message : String(error);
        emitConversion({
          status: "failed",
          sourceId: request.source.id,
          sourcePath: request.input.path,
          mode: request.mode,
          percent: null,
          hasDuration: false,
          error: reason,
        });
        return { status: "failed", reason };
      }
    },
  };

  // --- Playback preferences & queue session persistence --------------------

  let disposed = false;
  let restoringSession = false;

  const persistCurrentPrefs = (): void => {
    if (!persistPrefsAllowed || disposed) return;
    const queue = player.controller.getQueue();
    savePlaybackPreferences({
      volume: player.controller.getVolume(),
      muted: player.controller.isMuted(),
      rate: player.controller.getRate(),
      repeat: queue.repeat,
      shuffle: queue.shuffle.enabled,
    });
  };

  const persistCurrentQueue = (): void => {
    if (!persistPrefsAllowed || disposed || restoringSession) return;
    const revision = ++queueRevision;
    void library.historySettings().then(({ recordNewPlays }) => {
      if (revision !== queueRevision || disposed) return;
      if (!recordNewPlays) {
        clearSavedQueue();
        return;
      }
      saveCurrentQueue();
    }).catch(() => {
      if (revision === queueRevision && !disposed) clearSavedQueue();
    });
  };

  const saveCurrentQueue = (): void => {
    const queue = player.controller.getQueue();
    if (queue.entries.length === 0) {
      savePersistedPlaybackSession(undefined);
      return;
    }

    const entries: PersistedSessionEntry[] = [];
    let mappedIndex = 0;
    for (const entry of queue.entries) {
      const resolved = resolveTarget(entry.source);
      const ref = sourceRefFromMediaSource(resolved);
      if (ref === undefined) {
        if (entry.id === queue.currentId) {
          clearSavedQueue();
          return;
        }
        continue;
      }
      if (entry.id === queue.currentId) {
        mappedIndex = entries.length;
      }
      entries.push({
        ref,
        title: entry.title ?? resolved.displayName,
        kind: isLikelyImageSource(resolved)
          ? "image"
          : isLikelyAudioSource(resolved)
            ? "audio"
            : "video",
      });
    }

    if (entries.length === 0) {
      savePersistedPlaybackSession(undefined);
      return;
    }

    savePersistedPlaybackSession({
      entries,
      currentIndex: mappedIndex,
      updatedAt: Date.now(),
    });
  };

  // --- Platform media controls & source tracking ---------------------------

  const mediaControls = platform.system.mediaControls;
  const mediaUnsubscribes: Array<() => void> = [];

  mediaUnsubscribes.push(
    player.controller.on("source-changed", ({ source }) => {
      conversion.cancelIfSourceChanged(source?.id);
      persistCurrentQueue();
    }),
    player.controller.on("volume-changed", () => {
      persistCurrentPrefs();
    }),
    player.controller.on("rate-changed", () => {
      persistCurrentPrefs();
    }),
    player.controller.on("queue-changed", () => {
      persistCurrentPrefs();
      persistCurrentQueue();
    }),
  );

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
    conversion,
    sleepTimer,
    thumbnails,
    ...(options.resolveLocalSource === undefined
      ? {}
      : { resolveLocalSource: options.resolveLocalSource }),

    capabilities(): CapabilityRecord {
      return detectSessionCapabilities();
    },

    async recordOpened(source: MediaSource, title?: string): Promise<void> {
      if (disposed) return;
      const resolved = resolveTarget(source);
      const kind = isLikelyImageSource(resolved)
        ? "image"
        : isLikelyAudioSource(resolved)
          ? "audio"
          : "video";
      const sourceRef = sourceRefFromMediaSource(resolved);
      if (resolved.kind === "url" && sourceRef === undefined) return;
      const revision = dataRevision;
      try {
        const privacy = await library.historySettings();
        if (disposed || revision !== dataRevision || !privacy.recordNewPlays) return;
        sessionSources.set(resolved.id, resolved);
        if (sessionSources.size > 200) {
          const firstKey = sessionSources.keys().next().value;
          if (firstKey !== undefined) sessionSources.delete(firstKey);
        }
        // Remember standalone local files & URLs in the library store so
        // Continue Watching & restart recovery work even outside watched folders.
        if (resolved.kind === "file" || resolved.kind === "url") {
          await library.rememberOpenedSource(resolved, {
            ...(title === undefined ? {} : { title }),
            kind,
          });
        }
        if (disposed || revision !== dataRevision) return;
        await library.recordPlay({
          mediaId: resolved.id,
          title: title ?? resolved.displayName,
          kind,
          completed: false,
          origin: resolved.origin,
          ...(sourceRef === undefined ? {} : { sourceRef }),
        });
      } catch {
        // History recording failures must never interrupt media playback.
      }
    },

    async restoreLastSession(): Promise<boolean> {
      if (!persistPrefsAllowed || disposed) return false;
      // Do not overwrite media already opened by launch arguments or user action.
      if (player.controller.getQueue().entries.length > 0) return false;

      const revision = queueRevision;
      const history = await library.historySettings().catch(() => undefined);
      if (disposed || revision !== queueRevision) return false;
      if (!history?.recordNewPlays) {
        if (history !== undefined) clearSavedQueue();
        return false;
      }
      const saved = loadPersistedPlaybackSession();
      if (saved === undefined || saved.entries.length === 0) return false;

      if (platform.localFolders !== undefined) {
        await platform.localFolders.ready().catch(() => {});
      }
      const handles = await replayableFileHandles(
        platform,
        saved.entries.flatMap(({ ref }) => (ref.kind === "handle" ? [ref.location] : [])),
      );
      if (disposed || revision !== queueRevision || player.controller.getQueue().entries.length > 0) return false;

      const entries: QueueEntry[] = [];
      let startAtId: string | undefined;
      for (const [index, item] of saved.entries.entries()) {
        if (item.ref.kind === "handle" && !handles.has(item.ref.location)) continue;
        const source = mediaSourceFromRef(item.ref, { title: item.title });
        if (source === undefined) continue;
        const id = player.nextEntryId(source.id);
        if (index === saved.currentIndex) startAtId = id;
        entries.push({
          id,
          source,
          ...(item.title ? { title: item.title } : {}),
        });
      }

      // Never silently switch to a different track when the active file expired.
      if (startAtId === undefined) return false;

      // For web FSA handles that need a user gesture after reload, still park the
      // queue so MiniPlayerBar appears; opening it will prompt for one-click grant.
      restoringSession = true;
      try {
        await player.controller.loadQueue(entries, {
          startAtId,
          autoplay: false,
        });
        return true;
      } catch {
        return false;
      } finally {
        restoringSession = false;
      }
    },

    clearPersistedSession: clearSavedQueue,

    async clearAllData(): Promise<void> {
      await platform.localFolders?.clearAll?.();
      dataRevision += 1;
      sessionSources.clear();
      convertedSourceIds.clear();
      thumbnails.clear();
      player.controller.clearQueue();
      queueRevision += 1;
      clearPersistedClientState();
      await library.clearAll();
    },

    sourceForId(mediaId: string): MediaSource | undefined {
      return sessionSources.get(mediaId);
    },

    clearSessionSources(): void {
      sessionSources.clear();
    },

    removeSessionSources(ids: readonly string[]): void {
      for (const id of ids) {
        sessionSources.delete(id);
      }
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      cancelActiveConversion(false);
      conversionListeners.clear();
      convertedSourceIds.clear();
      sessionSources.clear();
      sleepTimer.dispose();
      thumbnails.clear();
      for (const unsubscribe of mediaUnsubscribes) unsubscribe();
      if (mediaControls !== undefined) {
        void mediaControls.clear().catch(() => {});
      }
      // The player first: flush any in-flight progress write while storage is still live.
      await player.destroy();
      platform.dispose();
    },
  };
}
