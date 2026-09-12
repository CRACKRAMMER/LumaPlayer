/**
 * The handle.
 *
 * `@luma/ui`'s `Slider`, configured for a timeline. Everything hard about it —
 * pointer capture, the drag leaving the element, the arrow keys, Home and End,
 * `role="slider"`, the four `aria-value*` attributes, the announced value — is
 * the design system's, and this component adds exactly three things:
 *
 *  1. **Its own paint is removed.** The track and the fill are made transparent
 *     so the five layers drawn by `timeline-track.tsx` show through. A slider's
 *     track is one bar; a timeline is a stack, and only one of the two can be on
 *     top.
 *  2. **The step is by duration.** `timelineStep` scales the keyboard's
 *     granularity from 0.1 s on a clip to 5 s on a feature, because one number
 *     cannot serve both.
 *  3. **A cancelled pointer is handled.** If the browser takes the pointer away
 *     mid-drag — a touch scroll, a system gesture — no commit arrives, and the
 *     handle would sit at a position nothing will ever seek to. `pointercancel`
 *     releases it back to the player.
 *
 * It is given its values rather than reading the controller, so it can be
 * rendered — and tested — against a number.
 */

import { Slider, cn } from "@luma/ui";

import { formatTimelineTime } from "../lib/time";
import { timelineStep } from "../lib/timeline-metrics";

export interface TimelineScrubberProps {
  /** Where the handle is drawn, in seconds. Already reconciled with any scrub. */
  readonly position: number;
  /** A finite, positive duration. Live media has no handle; see `MediaTimeline`. */
  readonly duration: number;
  readonly disabled?: boolean;
  /** The accessible name. Defaults to "Playback position". */
  readonly label?: string;
  /** The handle moved. Must not seek. */
  readonly onPreview: (position: number) => void;
  /** The interaction ended. One seek per call. */
  readonly onCommit: (position: number) => void;
  /** The interaction was cancelled. Return to the player's position. */
  readonly onCancel: () => void;
  readonly className?: string;
}

export function TimelineScrubber({
  position,
  duration,
  disabled = false,
  label = "Playback position",
  onPreview,
  onCommit,
  onCancel,
  className,
}: TimelineScrubberProps) {
  // `duration` is guaranteed by the caller, and the clamp is what keeps a
  // released-beyond-the-end value — which the scrub latch can briefly hold —
  // from being handed to Radix as a value outside its own range.
  const value = Math.min(Math.max(position, 0), duration);

  return (
    <Slider
      className={cn(
        "relative",
        // The design system's own paint, removed rather than recoloured: the
        // layers underneath are the timeline, and a track painted over them
        // would hide the buffered spans and the chapter ticks entirely.
        "[&_[data-slot=slider-track]]:bg-transparent",
        "[&_[data-slot=slider-range]]:bg-transparent",
        // A pause on hover, because a 1px-tall target is not one a hand can
        // find. The transition is added here — the design system's thumb has
        // none — so it is given the design system's timing explicitly:
        // `--motion-fast` is 100ms and collapses to 1ms under
        // `prefers-reduced-motion`, where Tailwind's own default of 150ms would
        // have been the one animation in the package that ignored the request.
        "[&_[data-slot=slider-thumb]]:transition-transform",
        "[&_[data-slot=slider-thumb]]:duration-(--motion-fast)",
        "hover:[&_[data-slot=slider-thumb]]:scale-125",
        "data-[disabled]:opacity-100",
        className,
      )}
      min={0}
      max={duration}
      step={timelineStep(duration)}
      value={value}
      disabled={disabled}
      aria-label={label}
      getValueLabel={(seconds) => formatTimelineTime(seconds, duration)}
      onValueChange={onPreview}
      onValueCommit={onCommit}
      onPointerCancel={onCancel}
    />
  );
}
