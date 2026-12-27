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

import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { isLive, playbackDuration, canSeek as canSeekState } from "@luma/player-core";
import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerAbRepeat, usePlayerBuffered } from "../hooks/use-player-values";
import { useTimelineScrub } from "../hooks/use-timeline-scrub";
import { formatTimelineTime, type TimeDisplayMode } from "../lib/time";
import { fractionFromPointer, timelineFraction, timelinePosition, toPercent } from "../lib/timeline-metrics";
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
  /** Optional click handler on the right-hand readout to toggle total vs remaining time. */
  readonly onToggleTimeMode?: () => void;
  /** Draw the two readouts. Off, for a bar with no room for them. */
  readonly showTime?: boolean;
  /** When true (default), styles the rail and readouts for dark video overlays; when false, uses app surface tokens. */
  readonly onVideo?: boolean;
  /** The accessible name for the seek control. */
  readonly label?: string;
  /** Text rendered in the live badge for live streams. Defaults to `"Live"`. */
  readonly liveLabel?: string;
  /**
   * Whether an infinite/unknown duration should display a live-broadcast badge.
   * Pass `false` for local files so a 0-duration or unprobed local file never
   * displays a misleading red "Live" indicator. Defaults to `true`.
   */
  readonly allowLiveMark?: boolean;
  readonly className?: string;
}

export function MediaTimeline({
  chapters,
  timeMode = "remaining",
  onToggleTimeMode,
  showTime = true,
  onVideo = true,
  label = "Playback position",
  liveLabel = "Live",
  allowLiveMark = true,
  className,
}: MediaTimelineProps) {
  const controller = usePlayerController();
  const buffered = usePlayerBuffered(controller);
  const abRepeat = usePlayerAbRepeat(controller);
  const { state, position, scrubbing, settling, preview, commit, cancel } =
    useTimelineScrub(controller);
  const trackContainerRef = useRef<HTMLDivElement>(null);
  const [hoverPosition, setHoverPosition] = useState<number | null>(null);

  const duration = playbackDuration(state);
  const live = allowLiveMark && isLive(state);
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

  const handleTrackPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!seekable || live || scale <= 0 || event.pointerType === "touch") return;
      const node = trackContainerRef.current;
      if (node === null) return;
      const fraction = fractionFromPointer(event.clientX, node.getBoundingClientRect());
      if (fraction === undefined) return;
      setHoverPosition(timelinePosition(fraction, scale));
    },
    [live, scale, seekable],
  );

  const handleTrackPointerLeave = useCallback(() => {
    setHoverPosition(null);
  }, []);

  const isScrubPreview = scrubbing || settling;
  const previewTime = isScrubPreview ? position : hoverPosition;
  const showBubble = seekable && !live && previewTime !== null;
  const bubbleFraction = previewTime === null ? 0 : (timelineFraction(previewTime, scale) ?? 0);
  const bubbleLeft = toPercent(bubbleFraction);
  const previewChapter =
    previewTime !== null && chapters !== undefined && chapters.length > 0
      ? findChapterAt(chapters, previewTime)
      : undefined;

  return (
    <div
      data-slot="media-timeline"
      data-status={state.status}
      data-scrub={scrubbing ? "preview" : settling ? "settling" : "idle"}
      className={cn("group/timeline flex min-w-0 flex-1 items-center gap-3", className)}
    >
      {showTime ? (
        <TimeDisplay
          position={position}
          duration={readout}
          mode="elapsed"
          className={onVideo ? undefined : "text-text-muted"}
        />
      ) : null}

      <div
        ref={trackContainerRef}
        className="relative flex-1"
        onPointerMove={handleTrackPointerMove}
        onPointerLeave={handleTrackPointerLeave}
      >
        <TimelineTrack
          duration={scale}
          position={position}
          buffered={buffered}
          chapters={chapters}
          abRepeat={abRepeat}
          disabled={!seekable}
          onVideo={onVideo}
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
        {showBubble && previewTime !== null ? (
          <div
            data-slot="timeline-preview"
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap",
              previewChapter !== undefined ? "-top-12" : "-top-8",
              "flex flex-col items-center rounded-control px-2 py-0.5 text-xs tabular-nums",
              onVideo
                ? "bg-black/85 text-(--player-control-foreground) shadow-md backdrop-blur-sm"
                : "border border-border bg-surface-elevated text-text shadow-md",
            )}
            style={{ left: bubbleLeft }}
          >
            {previewChapter !== undefined ? (
              <span className="max-w-44 truncate text-[11px] font-medium opacity-90">
                {previewChapter.title}
              </span>
            ) : null}
            <span>{formatTimelineTime(previewTime, readout)}</span>
          </div>
        ) : null}
      </div>

      {live ? (
        <LiveMark label={liveLabel} />
      ) : showTime ? (
        onToggleTimeMode !== undefined ? (
          <button
            type="button"
            data-slot="time-mode-toggle"
            onClick={(event) => {
              onToggleTimeMode();
              if (event.detail > 0) event.currentTarget.blur();
            }}
            className={cn(
              "shrink-0 cursor-pointer rounded-control transition-colors duration-(--motion-fast)",
              onVideo ? "hover:bg-white/15" : "hover:bg-surface-hover",
            )}
          >
            <TimeDisplay
              position={position}
              duration={readout}
              mode={timeMode}
              className={onVideo ? undefined : "text-text-muted"}
            />
          </button>
        ) : (
          <TimeDisplay
            position={position}
            duration={readout}
            mode={timeMode}
            className={onVideo ? undefined : "text-text-muted"}
          />
        )
      ) : null}
    </div>
  );
}

function findChapterAt(chapters: readonly Chapter[], time: number): Chapter | undefined {
  let active: Chapter | undefined;
  for (const chapter of chapters) {
    if (chapter.startTime <= time) {
      if (active === undefined || chapter.startTime >= active.startTime) {
        active = chapter;
      }
    }
  }
  return active;
}

function LiveMark({ label }: { readonly label: string }) {
  return (
    <span
      data-slot="timeline-live"
      className="flex shrink-0 items-center gap-1.5 text-xs font-medium tracking-wide uppercase"
    >
      <span
        aria-hidden="true"
        className="size-2 animate-pulse rounded-pill bg-danger motion-reduce:animate-none"
      />
      {label}
    </span>
  );
}
