/**
 * Everything the timeline draws that is not the handle.
 *
 * The track, the played portion, the buffered spans, the chapter ticks and the
 * A-B section are all the same shape — a rectangle from one fraction of the
 * width to another — so they are all one component with one piece of geometry
 * (`rangeStyle` in `src/lib/timeline-metrics.ts`) and five colours. Written out
 * separately they would be five copies of "position ÷ duration as a percentage",
 * and the first one to round differently would be the one that is off by a pixel
 * at the end of a long film.
 *
 * ## Why these are divs and not the slider's own parts
 *
 * The handle is a slider and has to be — it owns the drag, the pointer capture,
 * the keyboard and the `role="slider"` with its four `aria-value*` attributes,
 * and reimplementing that is how a control ends up looking right and behaving
 * wrong. The *painting* is not: a slider's track and fill are one bar in one
 * colour, and a timeline needs five layers behind it. So the layers are drawn
 * here, under a slider whose own track and fill are made transparent by
 * `timeline-scrubber.tsx`, and both halves keep doing the thing they are good
 * at.
 *
 * Everything in this file is `aria-hidden` and `pointer-events-none`. It is a
 * picture of the player's state; the slider above it is the control, and it
 * carries the accessible name and value.
 */

import type { Chapter } from "@luma/media-core";
import { cn } from "@luma/ui";

import type { BufferedRange } from "@luma/player-core";

import type { AbRepeat } from "../hooks/use-player-values";
import { rangeStyle, toPercent, timelineFraction } from "../lib/timeline-metrics";

export interface TimelineTrackProps {
  readonly duration: number;
  /** Where the played portion ends. Already reconciled with any scrub. */
  readonly position: number;
  readonly buffered?: readonly BufferedRange[];
  readonly chapters?: readonly Chapter[];
  readonly abRepeat?: AbRepeat;
  /**
   * Whether the player can seek.
   *
   * Only affects the paint: a disabled timeline keeps showing where playback is,
   * because a progress bar is information before it is a control. It is drawn
   * dimmer so that it does not invite a drag that will do nothing.
   */
  readonly disabled?: boolean;
  readonly className?: string;
}

/** The bar the layers sit on. */
const TRACK_HEIGHT = "h-1";

export function TimelineTrack({
  duration,
  position,
  buffered,
  chapters,
  abRepeat,
  disabled = false,
  className,
}: TimelineTrackProps) {
  const fraction = timelineFraction(position, duration);
  const played = fraction === undefined ? undefined : toPercent(fraction);

  return (
    <div
      data-slot="timeline-track"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2",
        TRACK_HEIGHT,
        className,
      )}
    >
      <div
        data-slot="timeline-rail"
        className={cn(
          "size-full overflow-hidden rounded-pill",
          disabled ? "bg-white/15" : "bg-white/25",
        )}
      >
        <BufferedRanges buffered={buffered} duration={duration} />
        {abRepeat === undefined ? null : (
          <AbSection a={abRepeat.a} b={abRepeat.b} duration={duration} />
        )}
        {played === undefined ? null : (
          <div
            data-slot="timeline-played"
            className="absolute inset-y-0 left-0 bg-accent"
            style={{ width: played }}
          />
        )}
      </div>
      <ChapterMarkers chapters={chapters} duration={duration} />
    </div>
  );
}

interface BufferedRangesProps {
  readonly buffered: readonly BufferedRange[] | undefined;
  readonly duration: number;
}

/**
 * What has been downloaded, behind the played portion.
 *
 * Buffered ranges are absolute times and are mapped with the same `rangeStyle`
 * as everything else, so a range that extends past the reported duration — which
 * a live stream's `buffered` routinely does — is clipped to the bar rather than
 * drawn off the end of it.
 */
function BufferedRanges({ buffered, duration }: BufferedRangesProps) {
  if (buffered === undefined || buffered.length === 0) return null;

  return (
    <div data-slot="timeline-buffered" className="absolute inset-0">
      {buffered.map((range) => (
        <div
          // A buffered list has no ids and its entries are positional spans of
          // one medium; the start time is unique within it by construction,
          // because a `TimeRanges` never holds two overlapping spans.
          key={range.start}
          className="absolute inset-y-0 bg-white/30"
          style={rangeStyle(range.start, range.end, duration)}
        />
      ))}
    </div>
  );
}

interface AbSectionProps {
  readonly a: number | undefined;
  readonly b: number | undefined;
  readonly duration: number;
}

/**
 * The A-B section, once both ends are marked.
 *
 * Drawn *under* the played portion on purpose: the loop's region is where
 * playback is going, and the played portion is where it is, so the moving bar
 * stays the most prominent thing on the track while the section is being
 * listened to over and over.
 */
function AbSection({ a, b, duration }: AbSectionProps) {
  if (a === undefined || b === undefined) return null;

  return (
    <div
      data-slot="timeline-ab"
      className="absolute inset-y-0 bg-warning/50"
      // A reversed or empty section — which the controller's own rules prevent,
      // and which a caller driving this component directly can still produce —
      // comes out as a zero-width span rather than as a negative one.
      style={rangeStyle(Math.min(a, b), Math.max(a, b), duration)}
    />
  );
}

interface ChapterMarkersProps {
  readonly chapters: readonly Chapter[] | undefined;
  readonly duration: number;
}

/**
 * A tick at each chapter start.
 *
 * The first chapter of every file starts at zero, and a tick drawn there is a
 * tick drawn on the left edge of the bar — invisible at best and, at any rounding
 * error, a sliver hanging off the end at worst. It is skipped, which is the same
 * reason every player draws one.
 */
function ChapterMarkers({ chapters, duration }: ChapterMarkersProps) {
  if (chapters === undefined || chapters.length === 0) return null;

  const markers = chapters.filter((chapter) => chapter.startTime > 0);
  if (markers.length === 0) return null;

  return (
    <div data-slot="timeline-chapters" className="absolute inset-0">
      {markers.map((chapter) => {
        const fraction = timelineFraction(chapter.startTime, duration);
        if (fraction === undefined) return null;
        return (
          <div
            key={chapter.startTime}
            className="absolute inset-y-0 w-px bg-white/70"
            style={{ left: toPercent(fraction) }}
          />
        );
      })}
    </div>
  );
}
