/**
 * `PlayerController` — the single object the UI talks to.
 *
 * The brief's shape (§ 九十二) is:
 *
 *     UI  →  PlayerController  →  PlaybackEngine
 *
 * and the rule that matters is the second arrow: nothing above the controller
 * touches an engine, and nothing below it knows a queue exists. A React
 * component never calls `video.play()`; it calls `controller.play()`. That is
 * what lets one UI drive a `<video>` element, an HLS engine in a Tauri WebView,
 * and a fake in a test.
 *
 * ## What the controller owns, and what it deliberately does not
 *
 * Owns: the queue, the history, the A-B section, resume decisions, volume and
 * mute memory, track selection, and the policy questions that need more than
 * one of those at once — "next at the end of the queue", "previous, or restart
 * if we are thirty seconds in", "the item ended, so what plays now".
 *
 * Does not own: the playback state machine. That lives in the engine, because
 * the engine is the only thing that sees the media element's events, and
 * forcing an engine to synthesise element-shaped events would make the HLS
 * engine — whose underlying object is not an element at all — considerably
 * worse. The controller reads `engine.getState()` and re-emits what it reports.
 *
 * ## Why commands are methods that return nothing useful
 *
 * `controller.setVolume(0.5)` is a *request*. The volume that results is
 * whatever the engine reports back, and the controller's own record follows
 * that report rather than leading it. A controller that treated its stored
 * value as the truth would have two sources for it, and the drift between them
 * is the bug where the slider and the audio disagree after a device change.
 *
 * ## Storage is injected and optional
 *
 * Resume needs somewhere to keep positions. Passing no `ProgressStore` disables
 * resume rather than throwing: a player that refuses to run without storage
 * cannot be embedded in a test, a story, or the showcase app.
 */

import {
  MediaError,
  isRetryable,
  type MediaSource,
  type MediaTracks,
  type SupportLevel,
} from "@luma/media-core";
import { Emitter, createLogger, type Unsubscribe } from "@luma/shared";

import {
  DEFAULT_RATE_RANGE,
  type EngineCapabilities,
  type EngineQuality,
  type PlaybackEngine,
} from "../engine";
import {
  PLAYER_EVENT_NAMES,
  playerEvent,
  type BufferedRange,
  type PlayerEvent,
  type PlayerEvents,
  type PlaybackListener,
} from "../events";
import { canSeek, isActive, isLoaded, type PlaybackState } from "../state";
import {
  DEFAULT_HISTORY_CAPACITY,
  EMPTY_HISTORY,
  canGoBack,
  canGoForward,
  goBack,
  goForward,
  historyCurrent,
  pushHistory,
  updateHistoryPosition,
  type HistorySnapshot,
} from "./history";
import {
  NO_AB_REPEAT,
  abLoopTarget,
  clearAbRepeat,
  setAbEnd,
  setAbStart,
  type AbRepeat,
} from "./ab-repeat";
import {
  completedProgress,
  decideResume,
  isCompleted,
  playbackProgress,
  shouldRecordProgress,
  type ProgressStore,
  type WatchProgress,
} from "./resume";
import {
  EMPTY_QUEUE,
  advance as advanceQueue,
  clear as clearQueue,
  createQueue,
  currentEntry,
  currentPosition,
  enqueue as enqueueEntries,
  enqueueNext as enqueueNextEntries,
  jumpTo as jumpQueueTo,
  move as moveInQueue,
  remove as removeFromQueue,
  retreat as retreatQueue,
  setRepeat as setQueueRepeat,
  setShuffle as setQueueShuffle,
  upcomingEntries,
  type PlaybackQueue,
  type QueueEntry,
  type RepeatMode,
} from "../queue";

const log = createLogger("player");

/**
 * Seconds into an item before "previous" steps back rather than restarting.
 *
 * The convention every music player shares: pressing back a few seconds in
 * means "I missed the start of this one", pressing it halfway through means "I
 * want the one before". The queue cannot decide this, because it deliberately
 * does not know the playhead — that is exactly why the rule lives here.
 */
export const RESTART_THRESHOLD_SECONDS = 3;

/** Which subtitle slot a selection applies to. */
export type SubtitleSlot = "primary" | "secondary";

export interface PlayerControllerOptions {
  readonly engine: PlaybackEngine;
  /** Called before every load, including ended, queue jumps and history. */
  readonly prepareEngine?: (source: MediaSource) => Promise<void>;
  /**
   * Where watch positions are kept. Omit to disable resume entirely.
   *
   * Structural on purpose — see the note at the top of `resume.ts`.
   */
  readonly progressStore?: ProgressStore;
  /** Injected clock, so tests need not depend on wall time. */
  readonly now?: () => number;
  readonly historyCapacity?: number;
  /** Autoplay an item when it becomes current. Defaults to true. */
  readonly autoplay?: boolean;
}

/** Everything a UI needs to render a player, in one object. */
export interface PlayerSnapshot {
  readonly state: PlaybackState;
  readonly queue: PlaybackQueue;
  /** Position of the current entry in play order, or -1. */
  readonly index: number;
  readonly tracks: MediaTracks;
  readonly buffered: readonly BufferedRange[];
  readonly capabilities: EngineCapabilities;
  /** The quality ladder. Empty for a source with only one quality. */
  readonly qualities: readonly EngineQuality[];
  readonly history: HistorySnapshot;
  readonly abRepeat: AbRepeat;
  readonly rate: number;
  readonly volume: number;
  readonly muted: boolean;
  /** Selected audio track id, or `null` for the engine's own choice. */
  readonly audioTrackId: string | null;
  /** Subtitle track ids per slot. `null` means that slot is off. */
  readonly subtitles: {
    readonly primary: string | null;
    readonly secondary: string | null;
  };
}

/**
 * A load that used a resume position, and so may need correcting.
 *
 * Cleared as soon as it is acted on, and also when the user seeks: a user who
 * deliberately jumps to the last twenty seconds of a clip must not be bounced
 * back to the start by the same rule that corrects an unwanted resume.
 */
interface PendingResume {
  readonly sourceId: string;
  readonly position: number;
}

export class PlayerController {
  /**
   * Mutable rather than `readonly`, because the engine is chosen per *source*
   * and everything else here is chosen per *session*: a queue is one list of
   * things to play, and two entries in it can need two different engines. See
   * `replaceEngine` for why the swap belongs here.
   */
  private engine: PlaybackEngine;
  private readonly store: ProgressStore | undefined;
  private readonly now: () => number;
  private readonly capacity: number;
  private readonly autoplayEnabled: boolean;

  private readonly emitter = new Emitter<PlayerEvents>();
  private engineOff: Unsubscribe;

  private queue: PlaybackQueue = EMPTY_QUEUE;
  private history: HistorySnapshot = EMPTY_HISTORY;
  private abRepeat: AbRepeat = NO_AB_REPEAT;

  private rate = 1;
  private volume = 1;
  private muted = false;
  /** Volume to restore on unmute — the entire reason this is remembered. */
  private volumeBeforeMute = 1;

  private audioTrackId: string | null = null;
  private primarySubtitleId: string | null = null;
  private secondarySubtitleId: string | null = null;

  /** Last position written per source, so writes can be spaced out. */
  private readonly lastWritten = new Map<string, number>();
  private readonly inFlightWrites = new Set<Promise<void>>();

  /** Guards the A-B loop against issuing a second seek while one is in flight. */
  private abSeekPending = false;
  private pendingResume: PendingResume | undefined;
  // A queue cursor moves before a slow engine swap finishes. Progress belongs
  // to the source already loaded, even while another row is selected.
  private loadedSource: MediaSource | undefined;
  /** Bumped per load, so a slow resume lookup cannot clobber a newer load. */
  private loadToken = 0;
  /** Tracks whether the engine already emitted an error for the active `loadToken`. */
  private engineErrorForToken = -1;
  /** Bumped per engine swap, so an older async `replaceEngine` cannot overwrite a newer one. */
  private engineGeneration = 0;
  /** Nesting counter for `prepareEngine` so its own `replaceEngine` call does not cancel the active `load()`. */
  private preparingEngineDepth = 0;
  private preparationError: PlaybackState | undefined;
  private readonly prepareEngine: PlayerControllerOptions["prepareEngine"];
  private destroyed = false;

  constructor(options: PlayerControllerOptions) {
    this.engine = options.engine;
    this.prepareEngine = options.prepareEngine;
    this.store = options.progressStore;
    this.now = options.now ?? (() => Date.now());
    this.capacity = options.historyCapacity ?? DEFAULT_HISTORY_CAPACITY;
    this.autoplayEnabled = options.autoplay ?? true;

    this.engineOff = this.engine.subscribe((event) => this.onEngineEvent(event));
  }

  // --- Reads ---------------------------------------------------------------

  getState(): PlaybackState {
    return this.preparationError ?? this.engine.getState();
  }

  getQueue(): PlaybackQueue {
    return this.queue;
  }

  getTracks(): MediaTracks {
    return this.engine.getTracks();
  }

  getBuffered(): readonly BufferedRange[] {
    return this.engine.getBuffered();
  }

  getCapabilities(): EngineCapabilities {
    return this.engine.getCapabilities();
  }

  /**
   * The quality ladder, for a quality menu.
   *
   * Delegated rather than cached for the same reason as `getTracks`: the answer
   * belongs to whatever is loaded right now, and a cached copy is a copy that
   * can disagree.
   */
  getQualities(): readonly EngineQuality[] {
    return this.engine.getQualities();
  }

  getHistory(): HistorySnapshot {
    return this.history;
  }

  getVolume(): number {
    return this.volume;
  }

  isMuted(): boolean {
    return this.muted;
  }

  getRate(): number {
    return this.rate;
  }

  /**
   * Persist the current playhead immediately (even if under the 5-second cadence)
   * and wait for in-flight storage writes to settle. Safe to call on pause,
   * tab hide (`visibilitychange`), or shutdown.
   */
  async flushCurrentProgress(): Promise<void> {
    this.recordCurrentProgress();
    await this.flushProgress();
  }

  getAbRepeat(): AbRepeat {
    return this.abRepeat;
  }

  canGoBack(): boolean {
    return canGoBack(this.history);
  }

  canGoForward(): boolean {
    return canGoForward(this.history);
  }

  getSnapshot(): PlayerSnapshot {
    return {
      state: this.getState(),
      queue: this.queue,
      index: currentPosition(this.queue),
      tracks: this.getTracks(),
      buffered: this.getBuffered(),
      capabilities: this.getCapabilities(),
      qualities: this.getQualities(),
      history: this.history,
      abRepeat: this.abRepeat,
      rate: this.rate,
      volume: this.volume,
      muted: this.muted,
      audioTrackId: this.audioTrackId,
      subtitles: { primary: this.primarySubtitleId, secondary: this.secondarySubtitleId },
    };
  }

  /** Whether the engine can step frames at all. */
  canStepFrames(): boolean {
    return this.getCapabilities().frameStep === "supported";
  }

  /** Whether stepping is frame-*accurate*, rather than a small time nudge. */
  frameStepAccuracy(): SupportLevel {
    return this.getCapabilities().frameAccurate;
  }

  // --- Events --------------------------------------------------------------

  /** Subscribe to one event. Returns an idempotent unsubscribe. */
  on<K extends keyof PlayerEvents>(
    event: K,
    listener: (payload: PlayerEvents[K]) => void,
  ): Unsubscribe {
    return this.emitter.on(event, listener);
  }

  /**
   * Subscribe to everything, as a discriminated union.
   *
   * Implemented by subscribing to each name in turn rather than by keeping a
   * second listener registry, so there is exactly one place a listener lives
   * and `on`/`subscribe` cannot disagree about who is registered.
   */
  subscribe(listener: PlaybackListener): Unsubscribe {
    const offs = PLAYER_EVENT_NAMES.map((event) =>
      this.emitter.on(event, (payload) => listener(playerEvent(event, payload))),
    );
    return () => {
      for (const off of offs) off();
    };
  }

  // --- Queue ---------------------------------------------------------------

  /**
   * Replace the queue and start playing its first entry.
   *
   * Repeated ids refer to the same row. A playlist can repeat a source by
   * assigning distinct ids to each occurrence.
   */
  async loadQueue(
    entries: readonly QueueEntry[],
    options: { startAtId?: string; autoplay?: boolean } = {},
  ): Promise<void> {
    this.queue = createQueue(entries, {
      // Repeat and shuffle are user preferences about *how* to play, so they
      // outlive the list being replaced.
      repeat: this.queue.repeat,
      shuffle: this.queue.shuffle.enabled,
      seed: this.queue.shuffle.seed,
      ...(options.startAtId === undefined ? {} : { startAtId: options.startAtId }),
    });
    this.emitQueueChanged();
    await this.playCurrent(options.autoplay);
  }

  /** Select a single file without losing the rest of the queue. */
  async openEntry(entry: QueueEntry, autoplay = this.autoplayEnabled): Promise<void> {
    this.assertAlive();
    if (this.queue.entries.some((row) => row.id === entry.id)) {
      // A retry may refer to a new file object with the same identity.
      this.queue = {
        ...this.queue,
        entries: this.queue.entries.map((row) =>
          row.id === entry.id ? { ...row, ...entry } : row,
        ),
      };
    } else {
      this.queue = enqueueNextEntries(this.queue, entry);
    }
    this.queue = jumpQueueTo(this.queue, entry.id);
    this.emitQueueChanged();
    await this.playCurrent(autoplay);
  }

  /** Add to the end of the queue. Starts playing only if nothing was current. */
  enqueue(entries: QueueEntry | readonly QueueEntry[]): void {
    const before = this.queue.currentId;
    this.queue = enqueueEntries(this.queue, entries);
    this.emitQueueChanged();
    if (this.queue.currentId !== before) void this.playCurrent().catch(() => {});
  }

  /** Insert directly after the current entry — "play next". */
  enqueueNext(entries: QueueEntry | readonly QueueEntry[]): void {
    const before = this.queue.currentId;
    this.queue = enqueueNextEntries(this.queue, entries);
    this.emitQueueChanged();
    if (this.queue.currentId !== before) void this.playCurrent().catch(() => {});
  }

  /**
   * Remove an entry.
   *
   * Removing what is playing moves to whatever becomes current, which is what
   * the user asked for: the thing they deleted should stop playing.
   */
  removeFromQueue(id: string): void {
    const before = this.queue.currentId;
    this.queue = removeFromQueue(this.queue, id);
    this.emitQueueChanged();
    if (this.queue.currentId !== before) void this.playCurrent().catch(() => {});
  }

  /**
   * Empty the queue.
   *
   * Stops playback, because the queue is the player's model of *what is
   * playing*: leaving the engine running an entry the queue no longer contains
   * would put `getState()` and `getQueue()` in direct contradiction, and every
   * consumer that reads one to interpret the other would be wrong. It is also
   * what the user asked for — clearing the queue of a music player is how you
   * make it stop.
   */
  clearQueue(): void {
    const before = this.queue.currentId;
    this.queue = clearQueue(this.queue);
    this.emitQueueChanged();
    if (this.queue.currentId !== before) void this.playCurrent().catch(() => {});
  }

  moveInQueue(id: string, toIndex: number): void {
    this.queue = moveInQueue(this.queue, id, toIndex);
    this.emitQueueChanged();
  }

  /** Jump to an entry and play it. */
  async jumpTo(id: string): Promise<void> {
    const before = this.queue.currentId;
    this.queue = jumpQueueTo(this.queue, id);
    if (this.queue.currentId === before) return;
    this.emitQueueChanged();
    await this.playCurrent();
  }

  setUpcoming(): readonly QueueEntry[] {
    return upcomingEntries(this.queue);
  }

  setRepeat(repeat: RepeatMode): void {
    this.queue = setQueueRepeat(this.queue, repeat);
    this.emitQueueChanged();
  }

  /**
   * Turn shuffle on or off.
   *
   * The seed defaults to the one already in use, so toggling shuffle off and on
   * again keeps the same order — see the note in `queue/setShuffle`.
   */
  setShuffle(enabled: boolean, seed: number = this.queue.shuffle.seed): void {
    this.queue = setQueueShuffle(this.queue, enabled, seed);
    this.emitQueueChanged();
  }

  // --- Transport -----------------------------------------------------------

  async play(): Promise<void> {
    this.assertAlive();
    await this.engine.play();
  }

  async pause(): Promise<void> {
    this.assertAlive();
    await this.engine.pause();
    this.recordCurrentProgress();
  }

  /**
   * Play if not playing, pause otherwise.
   *
   * Deliberately not `isPlaying() ? pause() : play()`. The state is a *report*
   * from the engine and lags the user's intent, so pressing the button twice
   * quickly would read `playing` both times and pause, rather than pausing and
   * resuming. Reading the status once and dispatching on it keeps the decision
   * in one place.
   */
  async togglePlay(): Promise<void> {
    this.assertAlive();
    if (isActive(this.getState())) {
      await this.engine.pause();
      this.recordCurrentProgress();
    } else {
      await this.engine.play();
    }
  }

  async stop(): Promise<void> {
    this.assertAlive();
    this.recordCurrentProgress();
    this.loadToken++;
    this.pendingResume = undefined;
    this.loadedSource = undefined;
    await this.engine.stop();
  }

  async seek(to: number): Promise<void> {
    this.assertAlive();
    // A deliberate seek supersedes a resume correction: the user has said where
    // they want to be.
    this.pendingResume = undefined;
    await this.engine.seek(to);
  }

  /**
   * Seek relative to the current position.
   *
   * Clamped to the item's bounds rather than left to the engine: "skip forward
   * 30s" pressed near the end should land *at* the end, not reject and look
   * broken.
   */
  async seekBy(delta: number): Promise<void> {
    const state = this.getState();
    // `canSeek` is a plain boolean predicate, not a type guard — it has to be,
    // because "can seek" and "is loaded" are different questions: a live stream
    // is loaded and cannot be seeked. So the payload is read through the
    // accessors, which do the narrowing.
    if (!canSeek(state)) return;
    const position = positionOf(state);
    if (position === undefined) return;

    const duration = durationOf(state);
    const raw = position + delta;
    const target =
      duration !== undefined && Number.isFinite(duration)
        ? Math.min(Math.max(raw, 0), duration)
        : Math.max(raw, 0);
    await this.seek(target);
  }

  /**
   * Step whole frames.
   *
   * Rejects with `unsupported-format` rather than silently doing nothing when
   * the engine cannot step: a frame-step button that appears to work and moves
   * the picture by nothing is worse than one that explains itself.
   */
  async stepFrames(count: number): Promise<void> {
    this.assertAlive();
    const { frameStep } = this.getCapabilities();
    if (frameStep !== "supported") {
      throw new MediaError("unsupported-format", "This player cannot step frame by frame.", {
        details: { capability: frameStep },
      });
    }
    await this.engine.stepFrames(count);
  }

  /**
   * Next entry.
   *
   * At the end of the queue with repeat off this does nothing: playback has
   * already stopped there, and the queue's `end-of-queue` answer is the honest
   * one. It is deliberately not "wrap anyway" — a user who turned repeat off
   * asked for the queue to end.
   */
  async next(): Promise<void> {
    const result = advanceQueue(this.queue, "user");
    if (result.entry === undefined) return;
    this.queue = result.queue;
    this.emitQueueChanged();
    await this.playCurrent();
  }

  /**
   * Previous entry, or the start of this one.
   *
   * The threshold is what makes this feel right: a few seconds in, the user
   * wants the start of what they are watching; further in, they want the
   * previous item.
   */
  async previous(): Promise<void> {
    const state = this.getState();
    const position = "position" in state ? state.position : 0;

    if (position > RESTART_THRESHOLD_SECONDS) {
      await this.rewind();
      return;
    }

    const result = retreatQueue(this.queue);
    if (result.reason === "empty") return;
    if (result.reason === "restarted" || result.entry === undefined) {
      await this.rewind();
      return;
    }
    this.queue = result.queue;
    this.emitQueueChanged();
    await this.playCurrent();
  }

  // --- Volume, rate --------------------------------------------------------

  async setVolume(volume: number): Promise<void> {
    this.assertAlive();
    const next = clamp01(volume);
    const prevVolume = this.volume;
    const prevMuted = this.muted;
    const prevBeforeMute = this.volumeBeforeMute;

    const shouldUnmute = next > 0 && this.muted;
    this.volume = next;
    if (shouldUnmute) this.muted = false;
    if (next > 0) this.volumeBeforeMute = next;

    try {
      // A user who moves the slider up from zero wants sound; leaving them muted
      // is the classic "the volume slider does nothing" bug.
      if (shouldUnmute) await this.engine.setMuted(false);
      await this.engine.setVolume(next);
    } catch (error) {
      this.volume = prevVolume;
      this.muted = prevMuted;
      this.volumeBeforeMute = prevBeforeMute;
      throw error;
    }
    // The *record*, not the request: an engine that clamped reports the value
    // it actually used, and repeating the requested one here would overwrite a
    // correct reading with a wrong one.
    this.emitter.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async setMuted(muted: boolean): Promise<void> {
    this.assertAlive();
    if (muted === this.muted) return;
    const prevVolume = this.volume;
    const prevMuted = this.muted;
    const prevBeforeMute = this.volumeBeforeMute;

    // Only remember a non-zero volume, or unmuting would restore silence.
    if (muted && this.volume > 0) this.volumeBeforeMute = this.volume;
    this.muted = muted;

    const shouldRestoreVolume = !muted && this.volume === 0;
    if (shouldRestoreVolume) this.volume = this.volumeBeforeMute;

    try {
      // Unmuting at zero has to restore something, or unmute is inaudible.
      if (shouldRestoreVolume) await this.engine.setVolume(this.volume);
      await this.engine.setMuted(muted);
    } catch (error) {
      this.volume = prevVolume;
      this.muted = prevMuted;
      this.volumeBeforeMute = prevBeforeMute;
      throw error;
    }
    this.emitter.emit("volume-changed", { volume: this.volume, muted: this.muted });
  }

  async toggleMute(): Promise<void> {
    await this.setMuted(!this.muted);
  }

  async setRate(rate: number): Promise<void> {
    this.assertAlive();
    const range = this.getCapabilities().rateRange ?? DEFAULT_RATE_RANGE;
    const next =
      Number.isFinite(rate) && rate > 0 ? Math.min(Math.max(rate, range.min), range.max) : 1;
    const prevRate = this.rate;
    this.rate = next;
    try {
      await this.engine.setRate(next);
    } catch (error) {
      this.rate = prevRate;
      throw error;
    }
    this.emitter.emit("rate-changed", { rate: this.rate });
  }

  // --- Tracks --------------------------------------------------------------

  /**
   * Select an audio track, or `null` to leave the engine's own choice in place.
   *
   * `null` does not call the engine. There is no "no audio" track to select —
   * a language menu's "Default" entry means "stop overriding", and the engine's
   * interface has no way to express that, so the honest translation is to stop
   * asking rather than to invent an empty id.
   */
  async selectAudioTrack(id: string | null): Promise<void> {
    this.audioTrackId = id;
    if (id !== null) await this.engine.selectAudioTrack(id);
    this.emitter.emit("track-changed", { kind: "audio", id });
  }

  /**
   * Select a subtitle track for a slot, or `null` to turn that slot off.
   *
   * Two slots because the brief requires dual subtitles with independent styles
   * and positions — a second language shown at the same time, not two strings
   * concatenated. The controller holds *which* track each slot shows; how it is
   * rendered and positioned belongs to the subtitle package and the renderer.
   *
   * Only the primary slot reaches the engine: a `<video>` has one text-track
   * selection, and the secondary is composed by the renderer. Sending both
   * would have the second silently undo the first.
   */
  async selectSubtitleTrack(id: string | null, slot: SubtitleSlot = "primary"): Promise<void> {
    if (slot === "primary") {
      this.primarySubtitleId = id;
      await this.engine.selectSubtitleTrack(id);
    } else {
      this.secondarySubtitleId = id;
    }
    this.emitter.emit("track-changed", { kind: "subtitle", id });
  }

  /** Select a stream variant, or `null` for automatic. HLS and DASH only. */
  async selectQuality(id: string | null): Promise<void> {
    await this.engine.selectQuality(id);
  }

  // --- A-B repeat ----------------------------------------------------------

  /** Mark the start of the section at the current position. */
  markAbStart(): void {
    const position = positionOf(this.getState());
    if (position === undefined) return;
    this.abRepeat = setAbStart(this.abRepeat, position);
    this.emitAbRepeat();
  }

  /** Mark the end of the section at the current position. */
  markAbEnd(): void {
    const position = positionOf(this.getState());
    if (position === undefined) return;
    const next = setAbEnd(this.abRepeat, position);
    if (next === this.abRepeat) return;
    this.abRepeat = next;
    this.emitAbRepeat();
  }

  clearAbRepeat(): void {
    if (this.abRepeat === NO_AB_REPEAT) return;
    this.abRepeat = clearAbRepeat();
    this.emitAbRepeat();
  }

  private emitAbRepeat(): void {
    this.emitter.emit("ab-repeat-changed", { a: this.abRepeat.a, b: this.abRepeat.b });
  }

  // --- Fullscreen, picture-in-picture, capture ------------------------------

  async enterFullscreen(): Promise<void> {
    await this.engine.enterFullscreen();
  }

  async exitFullscreen(): Promise<void> {
    await this.engine.exitFullscreen();
  }

  /** Pass the *current* fullscreen state; this flips it. */
  async toggleFullscreen(isFullscreen: boolean): Promise<void> {
    await (isFullscreen ? this.engine.exitFullscreen() : this.engine.enterFullscreen());
  }

  async enterPictureInPicture(): Promise<void> {
    await this.engine.enterPictureInPicture();
  }

  async exitPictureInPicture(): Promise<void> {
    await this.engine.exitPictureInPicture();
  }

  /** Resolves to `undefined` when the engine cannot capture; see the engine docs. */
  async captureFrame(): Promise<Blob | undefined> {
    return this.engine.captureFrame();
  }

  // --- History navigation --------------------------------------------------

  /**
   * Return to the previous item, restoring where the user was in it.
   *
   * The position is applied as a seek through `load`'s `startPosition` rather
   * than through the resume store: it is live session state, more precise than
   * the five-second progress writes, and it must work with no store configured.
   */
  async goBack(): Promise<boolean> {
    this.assertAlive();
    if (!canGoBack(this.history)) return false;
    this.rememberDeparturePoint();
    const next = goBack(this.history);
    if (next.index === this.history.index) return false;
    this.history = next;
    await this.restoreHistoryEntry();
    return true;
  }

  async goForward(): Promise<boolean> {
    this.assertAlive();
    if (!canGoForward(this.history)) return false;
    this.rememberDeparturePoint();
    const next = goForward(this.history);
    if (next.index === this.history.index) return false;
    this.history = next;
    await this.restoreHistoryEntry();
    return true;
  }

  /**
   * Open a source directly, outside the queue — a one-off file or stream.
   *
   * The queue is left untouched, so a "open this file now" from a file dialog
   * does not throw away what the user had queued up.
   */
  async openSource(source: MediaSource, options: { autoplay?: boolean } = {}): Promise<void> {
    this.assertAlive();
    const token = ++this.loadToken;

    const position = await this.resumePositionFor(source);
    // A slow store read must not finish after the user has moved on and drag
    // playback back to what they abandoned.
    if (token !== this.loadToken || this.destroyed) return;

    this.rememberDeparturePoint();
    await this.load(source, position, options.autoplay ?? this.autoplayEnabled, true);
  }

  // --- Lifecycle -----------------------------------------------------------

  /**
   * Swap the playback engine, keeping everything else.
   *
   * The engine is chosen per *source* — hls.js for a manifest, the media element
   * for a file — while a queue is one list that can hold both. Without this, an
   * app that reached that boundary would have to destroy the controller, which
   * discards the queue, the history, the resume position, the volume, the rate
   * and the A-B section: everything this class exists to own, thrown away to
   * change one reference it holds.
   *
   * `build` is a factory rather than an engine so that the lifetime stays in one
   * place. A caller that handed over an engine it had also kept would be able to
   * destroy it while this class was still driving it, or hand over one already
   * destroyed; neither is expressible here.
   *
   * The old engine is destroyed *before* the new one is built, not after. Both
   * drive the same media element, so an overlap would leave two engines
   * answering one element's events — and the retiring one answering events the
   * other caused.
   *
   * Nothing is loaded. A swap happens because a different *kind* of source is
   * about to be opened, so restoring the previous one first would fetch a
   * manifest only to discard it, which on a slow connection is a visible stall
   * before the thing the user actually asked for.
   */
  async replaceEngine(build: () => Promise<PlaybackEngine>): Promise<void> {
    this.assertAlive();
    const generation = ++this.engineGeneration;
    if (this.preparingEngineDepth === 0) {
      this.loadToken++;
    }

    const previous = this.getState();
    this.engineOff();
    await this.engine.destroy();

    const engine = await build();
    // This class can be destroyed — or superseded by a newer `replaceEngine`
    // call — while `build` resolves (on the web it is a dynamic `import()` of
    // a streaming library). Adopting a stale engine would overwrite the newer
    // one and leak its listeners.
    if (this.destroyed || generation !== this.engineGeneration) {
      await engine.destroy();
      return;
    }

    this.preparationError = undefined;
    this.engine = engine;
    this.engineOff = engine.subscribe((event) => this.onEngineEvent(event));

    // Re-apply stored volume/mute/rate to the freshly attached engine.
    void engine.setVolume(this.volume).catch(() => {});
    void engine.setMuted(this.muted).catch(() => {});
    void engine.setRate(this.rate).catch(() => {});

    this.emitter.emit("state-changed", {
      state: engine.getState(),
      previous,
      reason: "engine-replaced",
    });
  }

  /**
   * Release everything. Idempotent, and safe to call from inside a listener.
   *
   * Writes the latest playhead and awaits in-flight progress writes rather than
   * abandoning them: the last position before closing is precisely the one the
   * user resumes from.
   */
  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.recordCurrentProgress();
    this.destroyed = true;
    this.loadToken++;

    await this.flushProgress();
    this.engineOff();
    this.emitter.removeAllListeners();
    await this.engine.destroy();
  }

  // --- Internals -----------------------------------------------------------

  private assertAlive(): void {
    if (this.destroyed) {
      throw new MediaError("aborted", "The player controller has been destroyed.", {
        details: { controller: "player" },
      });
    }
  }

  /**
   * Hand a source to the engine.
   *
   * One place, so that the pending-resume bookkeeping cannot be forgotten on one
   * of the three paths that load something (queue advance, history navigation,
   * direct open).
   */
  private async load(
    source: MediaSource,
    position: number,
    autoplay: boolean,
    addToHistory = false,
  ): Promise<void> {
    const token = this.loadToken;
    if (this.prepareEngine) {
      this.preparingEngineDepth += 1;
      try {
        await this.prepareEngine(source);
      } catch (error) {
        if (this.destroyed || token !== this.loadToken) return;
        // Construction can fail before there is a live engine to report a state.
        const previous = this.getState();
        const failure =
          error instanceof MediaError
            ? error
            : new MediaError("unknown", "The playback engine could not be prepared.", {
                cause: error,
              });
        this.preparationError = {
          status: "error",
          source,
          error: failure,
          retryable: isRetryable(failure),
        };
        this.emitter.emit("state-changed", {
          previous,
          state: this.preparationError,
          reason: "engine-unavailable",
        });
        this.reportLoadFailure(failure);
        return;
      } finally {
        this.preparingEngineDepth -= 1;
      }
      if (this.destroyed || token !== this.loadToken) return;
    }
    if (addToHistory) {
      this.history = pushHistory(
        this.history,
        { source, position, openedAt: this.now() },
        this.capacity,
      );
    }
    if (this.loadedSource?.id !== source.id) {
      this.clearAbRepeat();
      this.audioTrackId = null;
      this.primarySubtitleId = null;
      this.secondarySubtitleId = null;
    }
    this.loadedSource = source;
    this.preparationError = undefined;
    this.emitter.emit("source-changed", { source });
    if (this.destroyed || token !== this.loadToken) return;
    this.pendingResume = addToHistory && position > 0 ? { sourceId: source.id, position } : undefined;

    try {
      await this.engine.load(source, {
        startPosition: position,
        autoplay,
        rate: this.rate,
        volume: this.volume,
        muted: this.muted,
      });
    } catch (error) {
      // Avoid emitting a duplicate `"error"` event when the engine already
      // emitted one before rejecting for this same load token.
      if (
        !this.destroyed &&
        token === this.loadToken &&
        this.engineErrorForToken !== token
      ) {
        this.reportLoadFailure(error);
      }
    }
  }

  /** Play whatever entry is current, or stop when the queue is empty. */
  private async playCurrent(autoplay = this.autoplayEnabled): Promise<void> {
    const entry = currentEntry(this.queue);
    if (entry === undefined) {
      this.loadToken++;
      this.loadedSource = undefined;
      this.pendingResume = undefined;
      this.preparationError = undefined;
      this.clearAbRepeat();
      this.emitter.emit("source-changed", { source: undefined });
      // A failed stop has nowhere to go: there is nothing to play, nothing was
      // requested, and the engine is being torn down or already is. Logged so
      // it is not silent, and not surfaced as an error the user cannot act on.
      await this.engine.stop().catch((error: unknown) => {
        log.warn("the engine could not be stopped", {
          reason: error instanceof Error ? error.name : "unknown",
        });
      });
      return;
    }
    await this.openSource(entry.source, { autoplay });
  }

  private async restoreHistoryEntry(): Promise<void> {
    const entry = historyCurrent(this.history);
    if (entry === undefined) return;
    this.loadToken++;
    await this.load(entry.source, entry.position, this.autoplayEnabled);
  }

  /**
   * Record where we are in the item we are leaving.
   *
   * Called before pushing a new history entry, so that stepping back returns to
   * the position the user left rather than to the start.
   */
  private rememberDeparturePoint(): void {
    const position = positionOf(this.getState());
    if (position === undefined) return;
    this.history = updateHistoryPosition(this.history, position);
  }

  /** Seek to the start, if the current state permits seeking at all. */
  private async rewind(): Promise<void> {
    if (!canSeek(this.getState())) return;
    await this.seek(0);
  }

  private emitQueueChanged(): void {
    this.emitter.emit("queue-changed", {
      length: this.queue.entries.length,
      index: currentPosition(this.queue),
    });
  }

  private onEngineEvent(event: PlayerEvent): void {
    if (this.destroyed) return;

    switch (event.type) {
      case "state-changed":
        this.emitter.emit("state-changed", event.payload);
        // The A-B guard is released whenever a seek is no longer in flight.
        // Doing it here rather than only on `seeked` covers an engine that never
        // reports the seek — a source that failed mid-seek, say — which would
        // otherwise leave the guard stuck on and the section never loop again.
        if (event.payload.state.status !== "seeking") this.abSeekPending = false;
        break;

      case "media-loaded":
        this.emitter.emit("media-loaded", event.payload);
        this.correctResumeIfTooNearEnd(event.payload.duration);
        break;

      case "time-update":
        this.onTimeUpdate(event.payload.position, event.payload.duration);
        this.emitter.emitCoalesced("time-update", event.payload);
        break;

      case "progress":
        this.emitter.emitCoalesced("progress", event.payload);
        break;

      case "ended":
        void this.onEnded().catch(() => {});
        break;

      case "error":
        this.engineErrorForToken = this.loadToken;
        this.recordFailure(event.payload.error);
        this.emitter.emit("error", event.payload);
        break;

      // The four the controller originates are listed here rather than left to
      // a `default`, because "the engine cannot send this" is a decision worth
      // writing down. See the `never` assertion below.
      case "source-changed":
      case "queue-changed":
      case "queue-entry-changed":
      case "ab-repeat-changed": {
        log.debug("engine reported a controller-owned event", { type: event.type });
        break;
      }

      // Forwarded unchanged. Written out one case per event rather than through
      // a generic helper, because correlating `event.type` with `event.payload`
      // through a variable needs a cast — the union stops discriminating the
      // moment the member is destructured. One line each is the price of
      // keeping this type-safe, and it makes "which events reach the UI"
      // auditable by reading.
      case "play":
        this.emitter.emit("play", event.payload);
        break;
      case "pause":
        this.recordCurrentProgress();
        this.emitter.emit("pause", event.payload);
        break;
      case "seeking":
        this.emitter.emit("seeking", event.payload);
        break;
      case "seeked":
        // Also the confirmation that an A-B loop seek landed.
        this.abSeekPending = false;
        this.recordCurrentProgress();
        this.emitter.emit("seeked", event.payload);
        break;
      case "buffering":
        this.emitter.emit("buffering", event.payload);
        break;
      case "buffered":
        this.emitter.emit("buffered", event.payload);
        break;
      case "duration-changed":
        this.emitter.emit("duration-changed", event.payload);
        break;
      case "rate-changed": {
        const changed = event.payload.rate !== this.rate;
        this.rate = event.payload.rate;
        if (changed) this.emitter.emit("rate-changed", event.payload);
        break;
      }
      case "volume-changed": {
        // The engine reports what it actually did; our record follows it. A
        // device change or a system-level mute arrives this way, and a
        // controller that trusted its own stored value would show a slider that
        // disagrees with the audio.
        //
        // Re-emitted only when it differs from the record, so that the ordinary
        // path — the user moves the slider, the controller updates and emits,
        // the engine confirms — produces one event rather than two. Every
        // listener a duplicate would hit is idempotent, but a stream where "one
        // command, one event" is not true is a stream nothing can be built on.
        const { volume, muted } = event.payload;
        const changed = volume !== this.volume || muted !== this.muted;
        this.volume = volume;
        this.muted = muted;
        if (changed) this.emitter.emit("volume-changed", event.payload);
        break;
      }
      case "track-changed": {
        // The engine's report is the truth for the tracks the *element* owns —
        // audio, and the primary subtitle slot — for the same reason it is for
        // volume: it reflects what actually happened, including a default track
        // the element picked by itself. The secondary subtitle slot is not the
        // element's, so it is left alone here.
        const { kind, id } = event.payload;
        const changed = kind === "audio" ? id !== this.audioTrackId : id !== this.primarySubtitleId;
        if (kind === "audio") {
          this.audioTrackId = id;
        } else {
          this.primarySubtitleId = id;
        }
        if (changed) this.emitter.emit("track-changed", event.payload);
        break;
      }

      default: {
        // Every member of `PlayerEvents` is either handled above or named in the
        // controller-owned group. Adding one without deciding which is a compile
        // error here, rather than an event that silently never reaches the UI.
        const unhandled: never = event;
        log.warn("unhandled player event", { type: (unhandled as { type: string }).type });
        break;
      }
    }
  }

  private onTimeUpdate(position: number, duration: number): void {
    this.maybeLoopAb(position);
    this.history = updateHistoryPosition(this.history, position);
    this.maybeRecordProgress(position, duration);
  }

  /**
   * Jump back to A when the playhead passes B.
   *
   * The `abSeekPending` guard matters more than it looks. `seek` is
   * asynchronous, and the time updates arriving before it lands still report
   * positions past B. Without the guard each one issues another seek and the
   * player spends the section in a seek storm instead of playing it.
   */
  private maybeLoopAb(position: number): void {
    if (this.abSeekPending) return;
    const target = abLoopTarget(this.abRepeat, position);
    if (target === undefined) return;
    if (!canSeek(this.getState())) {
      this.clearAbRepeat();
      return;
    }
    this.abSeekPending = true;
    // Deliberately not awaited: this runs inside a high-frequency handler, and
    // the `seeked` report is what confirms it landed.
    void this.engine.seek(target).catch(() => {
      this.abSeekPending = false;
      this.clearAbRepeat();
      log.warn("A-B loop seek failed");
    });
  }

  /**
   * Correct a resume that landed inside the completion tail.
   *
   * The resume decision normally happens *before* the media is loaded, when the
   * duration may still be unknown — a live stream, or a container whose
   * duration lives in the trailer. Once the real duration arrives, a position
   * within the tail has to become "start over", or the item opens, plays twenty
   * seconds of credits, and is marked finished.
   *
   * Gated on `pendingResume` rather than on the position alone, so that a user
   * who deliberately seeks to the end of a clip is not bounced back to zero by
   * the rule meant for unwanted resumes.
   */
  private correctResumeIfTooNearEnd(duration: number): void {
    const pending = this.pendingResume;
    if (pending === undefined) return;
    this.pendingResume = undefined;
    if (pending.sourceId !== this.loadedSource?.id) return;
    // An explicit library offer already uses the user's completion threshold.
    if (this.store?.usesResumeOffers && pending.position < duration) return;
    if (!isCompleted(duration, pending.position)) return;
    void this.engine.seek(0).catch(() => log.warn("resume correction failed"));
  }

  private async onEnded(): Promise<void> {
    const token = this.loadToken;
    const source = this.loadedSource;
    this.recordCompletion();
    if (!source || this.destroyed || token !== this.loadToken) return;

    // An A-B section does not outlive the item it was marked in. Carrying it
    // over would apply timestamps the user chose in one media to another, and
    // the loop would jump somewhere they never asked for.
    this.clearAbRepeat();
    if (currentEntry(this.queue)?.source.id !== source.id) {
      this.emitter.emit("ended", { source });
      return;
    }

    const result = advanceQueue(this.queue, "auto");
    if (result.entry === undefined) {
      // End of the queue with repeat off: stay on the last entry, so pressing
      // play replays it.
      this.emitter.emit("ended", { source: currentEntry(this.queue)?.source });
      return;
    }

    this.queue = result.queue;
    this.emitQueueChanged();
    this.emitter.emit("queue-entry-changed", { index: currentPosition(this.queue) });
    if (this.destroyed || token !== this.loadToken) return;

    // Repeat-one of a *finite* item seeks and plays rather than reloading: the
    // bytes are already decoded, and reloading a large local file flashes black
    // while the container is re-read. A live stream has no start to seek to, so
    // that case reloads instead.
    if (result.reason === "repeat-one" && !isLiveState(this.getState())) {
      try {
        await this.engine.seek(0);
        if (!this.destroyed && token === this.loadToken) await this.engine.play();
      } catch (error) {
        if (!this.destroyed && token === this.loadToken) this.reportLoadFailure(error);
      }
      return;
    }

    await this.playCurrent();
  }

  // --- Progress ------------------------------------------------------------

  private async resumePositionFor(source: MediaSource): Promise<number> {
    if (this.store === undefined) return 0;

    let progress: WatchProgress | undefined;
    try {
      progress = await this.store.get(source.id);
    } catch (error) {
      // Storage being unavailable is not a playback failure. Start over.
      log.warn("watch progress could not be read", {
        reason: error instanceof Error ? error.name : "unknown",
      });
      return 0;
    }

    const decision = decideResume(progress, progress?.duration);
    if (decision.kind === "start-over") {
      log.debug("starting from the beginning", { reason: decision.reason });
      return 0;
    }

    // Record it as written, so the first `time-update` after resuming does not
    // immediately write the same position straight back.
    this.lastWritten.set(source.id, decision.position);
    return decision.position;
  }

  private maybeRecordProgress(position: number, duration: number): void {
    if (this.store === undefined) return;
    const sourceId = this.loadedSource?.id;
    if (sourceId === undefined) return;
    if (!shouldRecordProgress(position, this.lastWritten.get(sourceId))) return;

    this.lastWritten.set(sourceId, position);
    this.write(playbackProgress(sourceId, position, duration, this.now()));
  }

  /** Persist the active playhead immediately (used on pause, seeked, stop, destroy). */
  private recordCurrentProgress(): void {
    if (this.store === undefined) return;
    const sourceId = this.loadedSource?.id;
    if (sourceId === undefined) return;
    const state = this.getState();
    if (!isLoaded(state) || state.status === "ended") return;
    const position = positionOf(state);
    const duration = durationOf(state);
    if (
      position === undefined ||
      duration === undefined ||
      !Number.isFinite(position) ||
      !Number.isFinite(duration) ||
      duration <= 0
    ) {
      return;
    }
    const prev = this.lastWritten.get(sourceId);
    if (prev !== undefined && Math.abs(position - prev) < 0.25) return;
    this.lastWritten.set(sourceId, position);
    this.write(playbackProgress(sourceId, position, duration, this.now()));
  }

  private recordCompletion(): void {
    if (this.store === undefined) return;
    const sourceId = this.loadedSource?.id;
    if (sourceId === undefined) return;

    const duration = durationOf(this.getState());
    if (duration === undefined || !Number.isFinite(duration)) return;

    this.lastWritten.set(sourceId, duration);
    this.write(completedProgress(sourceId, duration, this.now()));
  }

  /**
   * A progress write nobody waits for, but which `destroy` does wait for.
   *
   * A storage failure is logged and dropped. Surfacing "could not save your
   * position" to the user reports a problem they cannot act on and do not care
   * about, and it is not a playback failure.
   */
  private write(progress: WatchProgress): void {
    const store = this.store;
    if (store === undefined) return;

    const pending = store
      .set(progress)
      .catch((error: unknown) => {
        log.warn("watch progress could not be saved", {
          reason: error instanceof Error ? error.name : "unknown",
        });
      })
      .finally(() => {
        this.inFlightWrites.delete(pending);
      });
    this.inFlightWrites.add(pending);
  }

  private async flushProgress(): Promise<void> {
    if (this.inFlightWrites.size === 0) return;
    await Promise.allSettled([...this.inFlightWrites]);
  }

  /**
   * Log a failure without the path or URL.
   *
   * § 88 of the brief forbids sending local media paths anywhere, and § 53
   * forbids keeping sensitive paths in job-failure diagnostics. A log sink is
   * where those rules are most easily broken by accident, so the kind and
   * retryability are all that is recorded.
   */
  private recordFailure(error: MediaError): void {
    log.warn("playback failed", { kind: error.kind, retryable: isRetryable(error) });
  }

  /**
   * Surface a source that could not be opened.
   *
   * An engine is contracted to reject with a `MediaError`, but a caller
   * switching on `error.kind` must not be handed a `TypeError` because an
   * engine threw something else — so a non-`MediaError` is classified as
   * `unknown` rather than passed through, keeping the promise that every error
   * the UI sees has a `kind`.
   */
  private reportLoadFailure(error: unknown): void {
    const mediaError =
      error instanceof MediaError
        ? error
        : new MediaError("unknown", "The media could not be opened.", { cause: error });

    // The resume never happened, so a later duration report must not try to
    // correct it.
    this.pendingResume = undefined;
    this.recordFailure(mediaError);
    this.emitter.emit("error", { error: mediaError, retryable: isRetryable(mediaError) });
  }
}

/** The position a state carries, or `undefined` when it carries none. */
function positionOf(state: PlaybackState): number | undefined {
  return "position" in state ? state.position : undefined;
}

/** The duration a state carries, or `undefined` when it carries none. */
function durationOf(state: PlaybackState): number | undefined {
  return "duration" in state ? state.duration : undefined;
}

/** Whether the loaded media is a live stream, whose duration is infinite. */
function isLiveState(state: PlaybackState): boolean {
  return durationOf(state) === Number.POSITIVE_INFINITY;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}
