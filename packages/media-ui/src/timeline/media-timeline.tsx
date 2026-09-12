/**
 * The timeline: a position, a handle, and everything that can be read off them.
 *
 * This is the component that owns the scrubbing contract — it is where
 * `use-timeline-scrub` is called and where the three answers it produces (draw
 * the handle here, do not seek, seek once) are handed to the parts that act on
 * them. The parts themselves are presentational and take numbers:
 *
 *     MediaTimeline      the contract, the controller, the layout
 *     TimelineScrubber   the handle — the design system's Slider, configured
 *     TimelineTrack      the paint — rail, played, buffered, chapters, A-B
 *     TimeDisplay        the two readouts
 *
 * ## Live media
 *
 * A live stream has no duration, no fraction and nothing to seek: `canSeek` is
 * false for it by design, and a handle drawn at zero would be a handle that
 * permanently says the broadcast is at its beginning. So there is no slider at
 * all — not a disabled one — and the elapsed time is accompanied by a live mark
 * instead of a total.
 *
 * ## Scratch mode
 *
 * While the user is dragging, or while the seek they released is still settling,
 * the handle shows what `use-timeline-scrub` says rather than what the engine
 * reports, and a bubble above it shows the same number as text. The bubble is
 * `aria-hidden`: the slider's own `aria-valuetext` already announces the value,
 * and a second announcement of the same number is a screen reader reading the
 * timeline twice per arrow press.
 */

import { isLive, playbackDuration, canSeek as canSeekState } from "@luma/player-core";
import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerAbRepeat, usePlayerBuffered } from "../hooks/use-player-values";
import { useTimelineScrub } from "../hooks/use-timeline-scrub";
import { formatTimelineTime, type TimeDisplayMode } from "../lib/time";
import { timelineFraction, toPercent } from "../lib/timeline-metrics";
import { TimeDisplay } from "./time-display";
import { TimelineScrubber } from "./timeline-scrubber";
import { TimelineTrack } from "./timeline-track";

/** What the right-hand readout shows. Elapsed is always on the left. */
export type TimelineTimeMode = Exclude<TimeDisplayMode, "elapsed">;

export interface MediaTimelineProps {
  /** Chapter starts, for the ticks. `normaliseChapters` output. */
  readonly chapters?: readonly Chapter[];
  /** Whether the right-hand readout counts down or shows the total. */
  readonly timeMode?: TimelineTimeMode;
  /** Draw the two readouts. Off, for a bar with no room for them. */
  readonly showTime?: boolean;
  /** The accessible name for the seek control. */
  readonly label?: string;
  readonly className?: string;
}

export function MediaTimeline({
  chapters,
  timeMode = "remaining",
  showTime = true,
  label = "Playback position",
  className,
}: MediaTimelineProps) {
  const controller = usePlayerController();
  const buffered = usePlayerBuffered(controller);
  const abRepeat = usePlayerAbRepeat(controller);
  const { state, position, scrubbing, settling, preview, commit, cancel } =
    useTimelineScrub(controller);

  const duration = playbackDuration(state);
  const live = isLive(state);
  const seekable = canSeekState(state);

  // Three different numbers, deliberately. `readout` is what the times say and
  // keeps `Infinity` so that `formatClock` renders its reserved placeholder for
  // a duration nobody knows. `scale` is the geometry, and it is `0` when there
  // is no length to measure against: a live stream has none, and a bar drawn at
  // `position / 1` would sit permanently full rather than saying nothing.
  // `sliderSpan` is the handle's range, which must be positive even for a
  // disabled handle — a slider from 0 to 0 has no range to be drawn across.
  const readout = duration ?? Number.POSITIVE_INFINITY;
  const scale = duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : 0;
  const sliderSpan = scale > 0 ? scale : 1;

  const bubbleLeft = toPercent(timelineFraction(position, scale) ?? 0);
  const showBubble = seekable && (scrubbing || settling) && !live;

  return (
    <div
      data-slot="media-timeline"
      data-status={state.status}
      data-scrub={scrubbing ? "preview" : settling ? "settling" : "idle"}
      className={cn("flex min-w-0 flex-1 items-center gap-3", className)}
    >
      {showTime ? (
        <TimeDisplay position={position} duration={readout} mode="elapsed" />
      ) : null}

      <div className="relative flex-1">
        <TimelineTrack
          duration={scale}
          position={position}
          buffered={buffered}
          chapters={chapters}
          abRepeat={abRepeat}
          disabled={!seekable}
        />
        {/*
          No handle at all on a live stream — not a disabled one. A handle is a
          promise that dragging it does something, and there is nothing here to
          drag it through. The bar above is still drawn, because "where is this
          in the buffer" is the one thing a live stream can honestly show.
        */}
        {live ? null : (
          <TimelineScrubber
            className="relative"
            position={position}
            duration={sliderSpan}
            disabled={!seekable}
            label={label}
            onPreview={preview}
            onCommit={commit}
            onCancel={cancel}
          />
        )}
        {showBubble ? (
          <div
            data-slot="timeline-preview"
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute -top-8 z-10 -translate-x-1/2",
              "rounded-control bg-(--player-control-background) px-2 py-0.5",
              "text-xs tabular-nums text-(--player-control-foreground)",
            )}
            style={{ left: bubbleLeft }}
          >
            {formatTimelineTime(position, readout)}
          </div>
        ) : null}
      </div>

      {live ? (
        <LiveMark />
      ) : showTime ? (
        <TimeDisplay position={position} duration={readout} mode={timeMode} />
      ) : null}
    </div>
  );
}

/**
 * The word "LIVE", and nothing else.
 *
 * No elapsed time beside it: on a live stream the elapsed time is the length of
 * the program, which nobody watching a live stream needs. The state's own
 * status is what decides whether it is drawn at all, and the caller has already
 * asked.
 */
function LiveMark() {
  return (
    <span
      data-slot="timeline-live"
      className="flex shrink-0 items-center gap-1.5 text-xs font-medium tracking-wide uppercase"
    >
      <span
        aria-hidden="true"
        className="size-2 animate-pulse rounded-pill bg-danger motion-reduce:animate-none"
      />
      Live
    </span>
  );
}
