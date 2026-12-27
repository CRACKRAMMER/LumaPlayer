/**
 * Resume and watch-progress rules.
 *
 * The decision "should this start where the user left off, or from the
 * beginning?" has more edge cases than it looks, and every one of them is a
 * thing users notice:
 *
 *  - Resuming 4 seconds in is worse than starting over — the user gets a
 *    fragment of a scene with no context, and has to scrub back.
 *  - Resuming 20 seconds from the end means the film appears to end instantly.
 *  - A file that *finished* must start from the beginning next time, however
 *    small the fraction of it the user actually watched.
 *
 * So the rules are here, as pure functions over a progress record, rather than
 * scattered through the controller where they would be three `if`s nobody can
 * find later.
 *
 * ## Storage is injected, and structural
 *
 * `ProgressStore` is a structural interface, not an import. `@luma/library-core`
 * has a repository that satisfies it, and `@luma/platform` has adapters that do
 * too, and neither is a dependency of this package — the dependency rule in the
 * brief puts player-core *above* media-core and *beside* library-core, not above
 * it. A player that needed the library package in order to remember a position
 * could not be embedded anywhere else.
 */

/** A remembered position for one source. */
export interface WatchProgress {
  /** The `MediaSource.id` this refers to. */
  readonly sourceId: string;
  /** Seconds watched. */
  readonly position: number;
  /** Length in seconds, when it was known. */
  readonly duration?: number;
  /** When this was last written, in ms since epoch. */
  readonly updatedAt: number;
  /** Whether playback reached the end. A completed item never resumes. */
  readonly completed: boolean;
}

/**
 * Where progress is kept.
 *
 * Both methods may reject — storage is quota-limited, a private-mode browser
 * refuses IndexedDB, and a revoked file handle invalidates everything under it.
 * The controller treats a rejection as "no progress available" rather than as an
 * error, because a player that stops working because it could not save a
 * timestamp is worse than one that forgets.
 */
export interface ProgressStore {
  /** The store already checks a user-defined completion threshold on read. */
  readonly usesResumeOffers?: boolean;
  get(sourceId: string): Promise<WatchProgress | undefined>;
  set(progress: WatchProgress): Promise<void>;
}

/** Below this many seconds in, start from the beginning instead. */
export const MIN_RESUME_SECONDS = 10;

/**
 * Within this many seconds of the end, treat the item as finished.
 *
 * Expressed as a fixed number rather than a fraction of the duration: 30
 * seconds from the end is "the credits" for a film and "a third of it" for a
 * short clip, and for the short clip resuming at all is the wrong answer
 * anyway — `MIN_RESUME_SECONDS` already covers the case where 30 seconds is a
 * meaningful fraction of a short item.
 */
export const COMPLETION_TAIL_SECONDS = 30;

/**
 * How often progress is worth writing, in seconds of playback.
 *
 * A `time-update` arrives up to display rate; writing on each one would be
 * hundreds of storage transactions per minute for a value nobody reads until
 * the next session. Five seconds is well inside the gap a user would notice if
 * the tab were killed.
 */
export const PROGRESS_WRITE_INTERVAL_SECONDS = 5;

export type ResumeDecision =
  | {
      readonly kind: "start-over";
      readonly reason: "no-progress" | "below-threshold" | "near-end" | "completed";
    }
  | { readonly kind: "resume"; readonly position: number };

/**
 * Where playback of this source should begin.
 *
 * Returns a decision rather than a number so that the controller can log *why*
 * it started over — "it resumed at 0 and I don't know why" is otherwise an
 * unanswerable support question.
 */
function completionTailFor(duration: number): number {
  return Math.min(COMPLETION_TAIL_SECONDS, duration * 0.1);
}

export function decideResume(
  progress: WatchProgress | undefined,
  duration: number | undefined,
): ResumeDecision {
  if (progress === undefined) return { kind: "start-over", reason: "no-progress" };
  if (progress.completed) return { kind: "start-over", reason: "completed" };

  const { position } = progress;
  if (!Number.isFinite(position) || position < MIN_RESUME_SECONDS) {
    return { kind: "start-over", reason: "below-threshold" };
  }

  // Without a known duration the tail cannot be measured, and the position has
  // already cleared the minimum — so resuming is the right answer. Refusing to
  // resume because the length is unknown would break exactly the long files
  // where resuming matters most.
  if (duration !== undefined && Number.isFinite(duration)) {
    if (duration - position <= completionTailFor(duration)) {
      return { kind: "start-over", reason: "near-end" };
    }
  }

  return { kind: "resume", position };
}

/**
 * Whether this position is far enough from the last write to be worth storing.
 *
 * `lastWrittenPosition` is `undefined` when nothing has been written for this
 * source yet, which always counts as worth writing.
 */
export function shouldRecordProgress(
  position: number,
  lastWrittenPosition: number | undefined,
): boolean {
  if (!Number.isFinite(position) || position < 0) return false;
  if (lastWrittenPosition === undefined) return true;
  return Math.abs(position - lastWrittenPosition) >= PROGRESS_WRITE_INTERVAL_SECONDS;
}

/**
 * Whether a position marks the item as finished.
 *
 * Uses the same tail as `decideResume` so the two agree: a position that would
 * not resume must be exactly the position that counts as completed, or an item
 * could resume at 20 seconds from the end and then immediately be marked done.
 */
export function isCompleted(duration: number, position: number): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  return duration - position <= completionTailFor(duration);
}

/** A progress record for the moment playback finished. */
export function completedProgress(sourceId: string, duration: number, now: number): WatchProgress {
  return { sourceId, position: duration, duration, updatedAt: now, completed: true };
}

/** A progress record for ordinary playback. */
export function playbackProgress(
  sourceId: string,
  position: number,
  duration: number | undefined,
  now: number,
): WatchProgress {
  return {
    sourceId,
    position,
    ...(duration === undefined ? {} : { duration }),
    updatedAt: now,
    completed: duration === undefined ? false : isCompleted(duration, position),
  };
}
