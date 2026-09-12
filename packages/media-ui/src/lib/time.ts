/**
 * Time strings for the player's readouts.
 *
 * `@luma/shared` already owns clock formatting — `formatClock`, `formatDuration`,
 * `formatTimeRange` — and `@luma/media-core` owns the media-side arithmetic
 * (`remainingTime`). What is left for this module is the two decisions those
 * cannot make, because both are about *a player's* layout rather than about
 * time:
 *
 *  1. Which side of the readout the numbers go on, and whether "remaining" is
 *     negative, per the convention every video player shares.
 *  2. Whether hours are forced, so that the readout does not change width when
 *     the position crosses an hour boundary. A clock that goes from `59:59` to
 *     `1:00:00` shoves the controls beside it sideways mid-playback.
 *
 * Nothing here formats a clock itself. A second implementation of `HH:MM:SS`
 * would be a second set of rounding rules, and the first place they would
 * disagree is the last second of a long file.
 */

import { remainingTime } from "@luma/media-core";
import { UNKNOWN_TIME, formatClock } from "@luma/shared";

/** Which way round a `position / duration` readout goes. */
export type TimeDisplayMode = "elapsed" | "remaining" | "duration";

/**
 * A position and a duration, formatted for a player's readout.
 *
 * `remaining` is negative — `-1:24:10` — because that is the convention, and
 * because an unsigned number beside an unsigned elapsed time is ambiguous: the
 * reader has to know which readout mode they are looking at to interpret it.
 *
 * Hours are forced once either number needs them, so both sides of the readout
 * are the same width and the layout does not shift at the hour boundary. A live
 * stream has no `formatClock` answer for its duration, so the duration side
 * falls back to `@luma/shared`'s placeholder rather than to a made-up number.
 */
export function formatTimelineTime(
  position: number,
  duration: number,
  mode: TimeDisplayMode = "elapsed",
): string {
  const forceHours = needsHours(position) || needsHours(duration);

  if (mode === "remaining") {
    const left = remainingTime(duration, position);
    if (left === undefined) return UNKNOWN_TIME;
    return `-${formatClock(left, { forceHours })}`;
  }

  if (mode === "duration") return formatClock(duration, { forceHours });

  return formatClock(position, { forceHours });
}

/** `1:24:10 / 2:30:00`, for a screen reader or a compact readout. */
export function formatTimeRangeLabel(position: number, duration: number): string {
  const forceHours = needsHours(position) || needsHours(duration);
  return `${formatClock(position, { forceHours })} / ${formatClock(duration, { forceHours })}`;
}

/** What a timeline announces for one position, e.g. `"1:24:10"`. */
export function formatPositionLabel(position: number): string {
  return formatClock(position);
}

function needsHours(seconds: number): boolean {
  return Number.isFinite(seconds) && seconds >= 3600;
}
