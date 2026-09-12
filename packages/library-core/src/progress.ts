/**
 * Continue Watching and the completion rules.
 *
 * Every branch in this file is a decision the brief makes explicitly, and each
 * one has a failure mode that a plausible implementation gets wrong:
 *
 *  - **Completion is a threshold, not an equality.** § 三十四 forbids
 *    `position === duration` outright. The reason it is wrong is worth stating:
 *    credits run past the last frame a viewer watches, containers round their
 *    duration differently from the decoder, HLS reports a duration that changes
 *    as playlists refresh, and a stream usually ends a fraction of a second
 *    early. An equality test therefore leaves an item that was watched to the
 *    very end sitting at 99.8% and never marks it finished.
 *  - **Near the start is not-started.** See `isNearStart`.
 *  - **A live stream has no duration.** Every arithmetic here checks for that
 *    first, because `position / undefined` is `NaN` and `NaN > 0.95` is `false`,
 *    so the "obvious" code does not crash — it silently never finishes anything
 *    and never divides by zero in a way anyone notices, which is worse.
 *  - **`finished` is derived, never asserted by the caller.** The only two ways
 *    to set it are reaching the threshold and the user marking it watched. That
 *    is what makes "resumed, then finished, then gone from Continue Watching"
 *    a property of the data rather than of whichever screen last wrote to it.
 *
 * `progress` is stored as a fraction rather than recomputed by readers: the
 * duration of a live stream or a partially-probed file can change between reads,
 * and a stored fraction is what the user actually saw when they stopped.
 */

import type { Clock } from "./clock";

/**
 * The completion threshold, and the reason it is configurable.
 *
 * 0.95 is the brief's number and the right default (a viewer who has seen 95% of
 * a film has seen it). It is exposed because the right value depends on the
 * content: a 12-minute short whose credits are 40% of its runtime wants a lower
 * threshold to ever complete, and an audio track with a long silence at the end
 * wants a higher one.
 */
export const DEFAULT_COMPLETION_THRESHOLD = 0.95;

/**
 * Below this, a position is the same as having not started.
 *
 * Two windows are consulted because either alone is wrong — see `isNearStart`.
 */
export const DEFAULT_NEAR_START_SECONDS = 15;
export const DEFAULT_NEAR_START_RATIO = 0.02;

/**
 * The threshold is clamped rather than rejected.
 *
 * A value of 0 would mark an item finished the moment it was opened, and a value
 * above 1 could never be reached, which is the same bug the brief is trying to
 * avoid. Coming from a settings file that may be hand-edited, the safe response
 * is to clamp into a range that still behaves.
 */
export const COMPLETION_THRESHOLD_MIN = 0.5;
export const COMPLETION_THRESHOLD_MAX = 1;

export interface ProgressRules {
  /** Fraction of the duration at or past which an item counts as finished. */
  readonly completionThreshold: number;
  /** Absolute floor for the not-started window, in seconds. */
  readonly nearStartSeconds: number;
  /** Proportional floor for the not-started window, as a fraction of duration. */
  readonly nearStartRatio: number;
}

export const DEFAULT_PROGRESS_RULES: ProgressRules = {
  completionThreshold: DEFAULT_COMPLETION_THRESHOLD,
  nearStartSeconds: DEFAULT_NEAR_START_SECONDS,
  nearStartRatio: DEFAULT_NEAR_START_RATIO,
};

/** Clamp a partial rule set into a usable one, for values read from settings. */
export function normaliseProgressRules(rules: Partial<ProgressRules> = {}): ProgressRules {
  return {
    completionThreshold: clampThreshold(rules.completionThreshold ?? DEFAULT_COMPLETION_THRESHOLD),
    nearStartSeconds: clampNonNegative(rules.nearStartSeconds ?? DEFAULT_NEAR_START_SECONDS),
    nearStartRatio: clampRatio(rules.nearStartRatio ?? DEFAULT_NEAR_START_RATIO),
  };
}

/**
 * One row per media id — the shape § 三十三 names: `media_id`, `position`,
 * `duration`, `progress`, `last_played_at`, `finished`.
 */
export interface PlaybackProgress {
  readonly mediaId: string;
  /** Seconds into the media. Always 0 for a live stream; see `applyProgressUpdate`. */
  readonly position: number;
  /** Seconds of total media. Absent for a live stream, or before the first probe. */
  readonly duration?: number;
  /** `position / duration`, in `[0, 1]`. `0` when the duration is unknown. */
  readonly progress: number;
  readonly lastPlayedAt: number;
  readonly finished: boolean;
}

/** What a player reports. The rules turn this into a `PlaybackProgress`. */
export interface ProgressUpdate {
  readonly mediaId: string;
  readonly position: number;
  /** Absent when the player does not know it yet, or for a live stream. */
  readonly duration?: number;
  /** Defaults to the clock. Passed explicitly by a player that batches updates. */
  readonly at?: number;
}

/**
 * True when a duration cannot support resume arithmetic.
 *
 * Covers absent, zero, negative and non-finite. A `0` duration is treated as
 * unknown rather than as "instant", because that is what a probe reports for a
 * file it could not read and what an HLS manifest reports before a segment
 * loads.
 */
export function isUnknownDuration(duration: number | undefined): boolean {
  return duration === undefined || !Number.isFinite(duration) || duration <= 0;
}

/**
 * `position / duration`, guarded.
 *
 * Returns `0` rather than `NaN` for an unknown duration. `NaN` propagates
 * silently through every comparison (`NaN > 0.95` is false), so a `NaN` progress
 * would look like a valid value that simply never completes.
 */
export function progressFraction(position: number, duration: number | undefined): number {
  if (isUnknownDuration(duration)) return 0;
  if (!Number.isFinite(position) || position <= 0) return 0;
  return Math.min(1, position / (duration as number));
}

/**
 * Whether a position counts as "not started" rather than "resume here".
 *
 * The window is `min(nearStartSeconds, duration * nearStartRatio)` — the
 * *smaller* of the two, so a position must be tiny both absolutely and relative
 * to the media. Either test alone is wrong in a way users notice:
 *
 *  - Absolute alone marks 15s of a 20-second clip as "not started", discarding
 *    three quarters of what was watched.
 *  - Relative alone marks 3.5 minutes of a three-hour film as "not started",
 *    discarding a real position (2% of 180 minutes).
 *
 * Taking the minimum makes the rule protective per length: the absolute window
 * protects long content, the ratio protects short content, and whichever is
 * stricter wins.
 *
 * Why not-started at all, rather than resume-at-3-seconds? Resuming from 0:03
 * is indistinguishable from the start, so the prompt is noise; the opening
 * seconds of a file are often a logo or black leader, so the position carries no
 * information; and without the rule, Continue Watching fills with everything the
 * user opened and immediately closed. The residual error (a *genuine* early stop
 * inside the window loses its place) costs a few seconds of re-watching, which is
 * the cheaper of the two mistakes.
 */
export function isNearStart(
  position: number,
  duration: number | undefined,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): boolean {
  if (!Number.isFinite(position) || position <= 0) return true;
  const window = isUnknownDuration(duration)
    ? rules.nearStartSeconds
    : Math.min(rules.nearStartSeconds, (duration as number) * rules.nearStartRatio);
  return position <= window;
}

/**
 * Whether a position counts as finished.
 *
 * A live stream is never finished: there is no end to reach, and a resumed live
 * stream is meaningless because the timeline has moved on. This is the check
 * that keeps the threshold comparison from being applied to `undefined`.
 */
export function isFinishedAt(
  position: number,
  duration: number | undefined,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): boolean {
  if (isUnknownDuration(duration)) return false;
  if (!Number.isFinite(position)) return false;
  return progressFraction(position, duration) >= rules.completionThreshold;
}

/**
 * The Continue Watching predicate.
 *
 * This is a function rather than a query so that every backend applies the same
 * rule; the repository's `ProgressQuery` is the storage-expressible half of it
 * and repositories that cannot push a predicate down use this one in a cursor.
 *
 * The `finished` check is the whole point of the brief's "a resumed-then-finished
 * item must not reappear" requirement. The `position >= duration` check catches
 * the remaining case: a row whose engine reported the exact end without the
 * threshold having been applied (an older row, or a stream that ended before the
 * threshold was reached), which would otherwise sit in Continue Watching
 * offering to resume at the last frame.
 */
export function isResumable(
  progress: PlaybackProgress,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): boolean {
  if (progress.finished) return false;
  if (isUnknownDuration(progress.duration)) return false;
  if (!Number.isFinite(progress.position) || progress.position <= 0) return false;
  if (progress.position >= (progress.duration as number)) return false;
  return !isNearStart(progress.position, progress.duration, rules);
}

/**
 * Apply a player report to the stored row.
 *
 * Three decisions are made here rather than at the call sites:
 *
 *  - A live stream stores `position: 0`. Its position is an offset into a
 *    timeline that will not exist when the user comes back — a resumed live
 *    stream is not the same stream — so storing it would offer "Resume from
 *    12:04" for something that has since moved on. What is kept is
 *    `lastPlayedAt`, which is what a Recently Played row needs.
 *  - A position past the end is clamped to the duration. Decoders and manifest
 *    refreshes both report a position slightly beyond it on the final frame, and
 *    an unclamped value makes a `progress` fraction above 1 that a progress bar
 *    renders as overflow.
 *  - `finished` is recomputed from the threshold on every update, so playing an
 *    item again from the start clears it without anyone having to remember to.
 */
export function applyProgressUpdate(
  previous: PlaybackProgress | undefined,
  update: ProgressUpdate,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
  clock: Clock,
): PlaybackProgress {
  const at = update.at ?? clock();
  const duration = pickDuration(update.duration, previous?.duration);

  if (isUnknownDuration(duration)) {
    return {
      mediaId: update.mediaId,
      position: 0,
      progress: 0,
      lastPlayedAt: at,
      finished: false,
    };
  }

  const known = duration as number;
  const position = clampPosition(update.position, known);

  return {
    mediaId: update.mediaId,
    position,
    duration: known,
    progress: progressFraction(position, known),
    lastPlayedAt: at,
    finished: isFinishedAt(position, known, rules),
  };
}

/**
 * The user marked an item watched.
 *
 * The position moves to the end so the row reads consistently ("1:48:00 /
 * 1:48:00"), and a live stream is left alone because `finished` has no meaning
 * for it.
 */
export function markWatched(
  progress: PlaybackProgress,
  clock: Clock,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): PlaybackProgress {
  if (isUnknownDuration(progress.duration))
    return { ...progress, finished: false, lastPlayedAt: clock() };
  const duration = progress.duration as number;
  return {
    ...progress,
    position: duration,
    duration,
    progress: 1,
    finished: true,
    lastPlayedAt: clock(),
  };
}

/**
 * The user marked an item unwatched.
 *
 * The brief requires that this clears `finished`; clearing *only* that flag
 * would produce exactly the state § 三十四 is guarding against — a row at 96%
 * that is not finished, so Continue Watching offers "Resume from 1:43:00" two
 * minutes before the end. Marking something unwatched is a statement about
 * wanting to watch it again, so the position is cleared with the flag.
 *
 * `lastPlayedAt` is moved to now rather than left alone: the row is being
 * *changed* by the user now, and leaving a stale timestamp would make a fresh
 * "unwatched" item sort into the middle of a list ordered by recency.
 */
export function markUnwatched(progress: PlaybackProgress, clock: Clock): PlaybackProgress {
  return {
    mediaId: progress.mediaId,
    position: 0,
    ...(progress.duration === undefined ? {} : { duration: progress.duration }),
    progress: 0,
    lastPlayedAt: clock(),
    finished: false,
  };
}

/**
 * What to offer the user when they open an item they have partly watched.
 *
 * Returns `undefined` when resuming is not worth offering, which is the same
 * decision `isResumable` makes — a "Resume from 0:03?" prompt and a
 * "Resume from 1:47:58?" prompt are both worse than starting over, and both
 * come from asking "is there a position?" instead of "is there a place?".
 */
export interface ResumeOffer {
  readonly mediaId: string;
  readonly position: number;
  /** Fraction watched, for the progress bar on the prompt. */
  readonly fraction: number;
}

export function resumeOffer(
  progress: PlaybackProgress | undefined,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): ResumeOffer | undefined {
  if (!progress || !isResumable(progress, rules)) return undefined;
  return {
    mediaId: progress.mediaId,
    position: progress.position,
    fraction: progress.progress,
  };
}

/** A progress row for an item that has never been played. */
export function emptyProgress(mediaId: string, clock: Clock): PlaybackProgress {
  return { mediaId, position: 0, progress: 0, lastPlayedAt: clock(), finished: false };
}

// --- Internals -------------------------------------------------------------

/**
 * Prefer the duration the player just reported, but do not let a player that has
 * momentarily lost it erase one the library already knows — a `<video>` element
 * reports `NaN` for the duration until metadata loads, and treating that as
 * "live" would silently drop an item out of Continue Watching.
 */
function pickDuration(
  reported: number | undefined,
  stored: number | undefined,
): number | undefined {
  if (!isUnknownDuration(reported)) return reported;
  if (!isUnknownDuration(stored)) return stored;
  return reported ?? stored;
}

function clampPosition(position: number, duration: number): number {
  if (!Number.isFinite(position) || position <= 0) return 0;
  return Math.min(position, duration);
}

function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COMPLETION_THRESHOLD;
  return Math.min(COMPLETION_THRESHOLD_MAX, Math.max(COMPLETION_THRESHOLD_MIN, value));
}

function clampNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) return DEFAULT_NEAR_START_SECONDS;
  return value;
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value) || value < 0) return DEFAULT_NEAR_START_RATIO;
  return Math.min(1, value);
}
