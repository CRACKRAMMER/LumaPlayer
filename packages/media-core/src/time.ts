/**
 * Media-specific time arithmetic.
 *
 * `@luma/shared` already owns clock formatting (`formatClock`, `parseClock`,
 * frame stepping). What lives here is the part that only makes sense once there
 * is media involved: buffered ranges, seekable ranges, the live edge, and the
 * resume/completion rules of the brief's Continue Watching feature.
 *
 * The distinction worth stating once, because it is the source of most bugs in
 * this area: **`HTMLMediaElement` exposes three different time axes** — the
 * media timeline (`duration`, `currentTime`), the seekable ranges, and the
 * buffered ranges — and none of them is guaranteed to include the others. A
 * live stream has a moving seekable window that starts after zero; an
 * unseekable stream has an empty seekable list. Code that assumes
 * `seekable.start(0) === 0` breaks on both.
 */

/**
 * Progress above this fraction counts as watched, and Continue Watching drops
 * the item.
 *
 * Set just below 1 because the last seconds of a file are routinely credits, and
 * because `ended` does not always fire (a closed tab, a decoder that stops one
 * frame short). The brief specifies 95%.
 */
export const COMPLETION_THRESHOLD = 0.95;

/**
 * Progress below which an item is not offered for resume.
 *
 * Opening a file and closing it a few seconds later is not "watching"; offering
 * to resume three seconds in is the behaviour users describe as "it thinks I
 * watched this".
 */
export const RESUME_MIN_PROGRESS_SECONDS = 30;

/** How close to the live edge counts as being live, in seconds. */
export const LIVE_EDGE_TOLERANCE = 12;

export interface TimeRange {
  /** Seconds from the start of the media timeline. */
  readonly start: number;
  readonly end: number;
}

/**
 * A minimal structural view of the DOM's `TimeRanges`.
 *
 * Deliberately not `TimeRanges` itself so this module loads in Node, in a
 * worker, and against a mock in tests.
 */
export interface TimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

/** Read a `TimeRanges` object into plain data, dropping malformed entries. */
export function toTimeRanges(ranges: TimeRangesLike | undefined | null): readonly TimeRange[] {
  if (!ranges) return [];

  const out: TimeRange[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    let start: number;
    let end: number;
    try {
      start = ranges.start(index);
      end = ranges.end(index);
    } catch {
      // A detached TimeRanges object throws on access; nothing to read.
      break;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start, end });
  }
  return out;
}

/**
 * Sort and coalesce overlapping or touching ranges.
 *
 * Browsers hand back buffered ranges that are frequently adjacent
 * (`[0,10], [10,20]`) because two separate fetches each appended a range. The
 * seek bar draws a sliver of unbuffered gap at the join if this is not merged,
 * and "is this position buffered" answers wrongly at exactly 10 s.
 */
export function mergeTimeRanges(ranges: readonly TimeRange[]): readonly TimeRange[] {
  if (ranges.length <= 1) return ranges;

  const sorted = [...ranges]
    .filter(
      (range) =>
        Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start,
    )
    .sort((a, b) => a.start - b.start);

  const merged: TimeRange[] = [];
  let current = sorted[0];
  if (!current) return [];

  for (let index = 1; index < sorted.length; index += 1) {
    const next = sorted[index];
    if (!next) continue;

    if (next.start <= current.end) {
      current = { start: current.start, end: Math.max(current.end, next.end) };
    } else {
      merged.push(current);
      current = next;
    }
  }
  merged.push(current);
  return merged;
}

/** The range containing `time`, if any. Ranges must already be merged. */
export function rangeContaining(ranges: readonly TimeRange[], time: number): TimeRange | undefined {
  return ranges.find((range) => time >= range.start && time < range.end);
}

/**
 * Whether a position can be seeked to without a round trip.
 *
 * Used to decide between an instant seek and showing a spinner — not to
 * *prevent* the seek, because seeking outside the buffered range is normal and
 * the browser will fetch.
 */
export function isBuffered(ranges: readonly TimeRange[], time: number): boolean {
  return rangeContaining(ranges, time) !== undefined;
}

/**
 * How many seconds of media are buffered ahead of `time`.
 *
 * Walked rather than binary-searched because the merged list is short (a
 * handful of ranges in practice), and it is called per `progress` event.
 */
export function bufferedAhead(ranges: readonly TimeRange[], time: number): number {
  const range = rangeContaining(ranges, time);
  return range ? range.end - time : 0;
}

/** Total buffered seconds across all ranges. */
export function totalBuffered(ranges: readonly TimeRange[]): number {
  return ranges.reduce((sum, range) => sum + (range.end - range.start), 0);
}

// --- Seeking ---------------------------------------------------------------

/**
 * Clamp a target position into the seekable window.
 *
 * Returns `undefined` when nothing is seekable — a live stream before the
 * manifest has a window, or a source that has not loaded. The caller must treat
 * that as "cannot seek yet" rather than silently seeking to 0, which is a
 * visible jump to the start of the file.
 */
export function clampToSeekable(seekable: readonly TimeRange[], time: number): number | undefined {
  if (seekable.length === 0) return undefined;

  const first = seekable[0];
  const last = seekable[seekable.length - 1];
  if (!first || !last) return undefined;

  if (time <= first.start) return first.start;
  if (time >= last.end) return last.end;
  if (isBuffered(seekable, time)) return time;

  // Inside the seekable span but in a hole: snap forward to the next range,
  // which is closer to where the user pointed than snapping back.
  const next = seekable.find((range) => range.start > time);
  return next ? next.start : last.end;
}

export function isSeekable(seekable: readonly TimeRange[]): boolean {
  return seekable.length > 0;
}

// --- Live ------------------------------------------------------------------

export interface LiveState {
  /** True when the media has no fixed duration, i.e. it is a live stream. */
  readonly isLive: boolean;
  /** Seconds behind the live edge; 0 when at the edge. */
  readonly offsetFromEdge: number;
  /** True when close enough to the edge to be considered "live". */
  readonly atEdge: boolean;
}

/**
 * Classify live playback.
 *
 * `duration` is `Infinity` for a genuine live stream in every engine, but is
 * also `NaN` before metadata loads and can be a large finite number for a
 * DVR-style stream with a long window. Treating `NaN` as live would show a LIVE
 * badge during loading, so it is explicitly not live.
 */
export function liveState(
  duration: number,
  currentTime: number,
  seekable: readonly TimeRange[] = [],
  tolerance = LIVE_EDGE_TOLERANCE,
): LiveState {
  const isLive = duration === Number.POSITIVE_INFINITY;

  if (!isLive) {
    return { isLive: false, offsetFromEdge: 0, atEdge: false };
  }

  const edge = liveEdge(seekable);
  const offset = edge === undefined ? 0 : Math.max(0, edge - currentTime);
  return { isLive: true, offsetFromEdge: offset, atEdge: offset <= tolerance };
}

/** The most recent seekable instant, which is what "the live edge" means. */
export function liveEdge(seekable: readonly TimeRange[]): number | undefined {
  const last = seekable[seekable.length - 1];
  return last ? last.end : undefined;
}

// --- Progress, resume and completion ---------------------------------------

/** Progress through the media as a 0–1 fraction. `undefined` when unknown. */
export function playbackProgress(duration: number, currentTime: number): number | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  if (!Number.isFinite(currentTime)) return undefined;
  return Math.min(1, Math.max(0, currentTime / duration));
}

/**
 * Whether an item should be offered in Continue Watching.
 *
 * Checks both ends: too early is noise, near the end is finished. The `ended`
 * flag is honoured separately because a file played to its end can sit at 94%
 * if the container's duration is slightly long.
 */
export function shouldResume(duration: number, currentTime: number, ended = false): boolean {
  if (ended) return false;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (currentTime < RESUME_MIN_PROGRESS_SECONDS) return false;
  const progress = playbackProgress(duration, currentTime);
  return progress !== undefined && progress < COMPLETION_THRESHOLD;
}

/** Whether an item counts as watched through. */
export function isComplete(duration: number, currentTime: number, ended = false): boolean {
  if (ended) return true;
  const progress = playbackProgress(duration, currentTime);
  return progress !== undefined && progress >= COMPLETION_THRESHOLD;
}

/**
 * Where to start playback.
 *
 * Two guards that are not obvious:
 *  - A stored position beyond `duration` is stale (the file was replaced with a
 *    shorter cut) and must not be used, or playback starts at the end.
 *  - A stored position in the last few seconds is effectively finished; starting
 *    there gives a black screen and an immediate `ended`.
 */
export function resumePosition(
  duration: number,
  storedPosition: number | undefined,
  ended = false,
): number {
  if (storedPosition === undefined || !Number.isFinite(storedPosition) || storedPosition <= 0)
    return 0;
  if (ended || !Number.isFinite(duration) || duration <= 0) return 0;
  if (storedPosition >= duration) return 0;
  if (isComplete(duration, storedPosition)) return 0;
  if (storedPosition < RESUME_MIN_PROGRESS_SECONDS) return 0;
  return storedPosition;
}

/** Seconds left, for the `-12:34` remaining-time display. */
export function remainingTime(duration: number, currentTime: number): number | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  return Math.max(0, duration - currentTime);
}
