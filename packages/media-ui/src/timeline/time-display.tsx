/**
 * A `position / duration` readout.
 *
 * Presentational on purpose: it takes numbers and renders a string, so it can be
 * rendered in a test against a value instead of against a player. The
 * formatting itself is in `src/lib/time.ts`, which is where the two decisions
 * that are about a *player* rather than about time — which side the numbers go
 * on, and whether hours are forced — are made and tested.
 *
 * `tabular-nums` is not decoration. A readout that updates four times a second
 * in a proportional font changes width on every update, and everything laid out
 * beside it moves with it — which in a control bar means the timeline shuffles
 * sideways once a second while a video plays.
 */

import { cn } from "@luma/ui";

import { formatTimelineTime, type TimeDisplayMode } from "../lib/time";

export interface TimeDisplayProps {
  readonly position: number;
  /** May be `Infinity` for a live stream; the formatter renders its placeholder. */
  readonly duration: number;
  readonly mode?: TimeDisplayMode;
  readonly className?: string;
}

export function TimeDisplay({
  position,
  duration,
  mode = "elapsed",
  className,
}: TimeDisplayProps) {
  return (
    <span
      data-slot="time-display"
      data-mode={mode}
      className={cn(
        "shrink-0 text-xs tabular-nums text-(--player-control-foreground)",
        // The readout sits over video with nothing behind it, so it carries its
        // own contrast rather than relying on the scrim: the scrim is behind the
        // control bar, and a timeline placed outside one has none.
        "px-1",
        className,
      )}
    >
      {formatTimelineTime(position, duration, mode)}
    </span>
  );
}
