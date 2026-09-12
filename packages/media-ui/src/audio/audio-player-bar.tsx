/*
 * The audio player bar.
 *
 * ## Presentational, and why the volume row is not `VolumeControl`
 *
 * This bar takes values and callbacks rather than a `PlayerController`, for the
 * reasons set out at the top of `src/music/queue-view.tsx`: it renders in a test
 * or a story with no engine, and it does not have to change when the player-core
 * contract does.
 *
 * The consequence worth naming is the volume row. `@luma/media-ui` already has a
 * `VolumeControl` — the one in `src/player/`, which reads the controller from
 * context and is the right control for the video controls bar. This is the
 * *prop-driven* variant: `volume`, `muted` in, `onVolumeChange`, `onMutedChange`
 * out, so an audio-only surface can be driven by whatever is playing — an
 * `<audio>` element, a remote speaker, a controller that is not mounted yet.
 * They are not duplicates; they are the same idea at two different distances
 * from the player. A third one would be a mistake, and this comment exists so
 * the next person does not write it.
 *
 * ## Live streams, and the two bugs a seek bar has
 *
 * `duration` is `Infinity` for a live stream — `@luma/player-core` uses exactly
 * that, and it is not an error value. A `<Slider max={Infinity}>` does not fail
 * loudly; Radix divides by the range and the thumb lands at `NaN`, which
 * positions at zero and then refuses to move. So the bar asks `isSeekable`
 * first and renders a "Live" label instead of a control it cannot honour.
 *
 * The second bug is the same class: a duration of `0` or `NaN` — an unprobed
 * file, a failed load — makes `max === min`, and a slider with no range is a
 * control the user can grab and cannot use. That case gets the same treatment.
 *
 * ## Untrusted text (§66)
 *
 * `title` and `subtitle` are tag values from a downloaded file. They are React
 * children here and nothing else: no `dangerouslySetInnerHTML`, no attribute
 * that is parsed as markup. See `now-playing.tsx` for the full reasoning.
 */

import { Button, Slider, StatusIndicator, cn } from "@luma/ui";
import { formatClock, formatTimeRange } from "@luma/shared";

import { AlbumArt } from "../music/album-art";

import type { ComponentProps, ReactNode } from "react";

/**
 * The seek slider's granularity, in seconds.
 *
 * One second, not a frame: this bar seeks on `onValueCommit`, so a finer step
 * buys precision the gesture cannot express, and it makes the keyboard's arrow
 * keys take a whole flight of steps to cross a normal track.
 */
const SEEK_STEP_SECONDS = 1;

/**
 * The volume slider's granularity.
 *
 * One percent. Perceptual volume is roughly logarithmic and a linear slider is
 * already a compromise; a finer step than the ear can resolve would only make
 * the arrow keys tedious.
 */
const VOLUME_STEP = 0.01;

/** The volume range, as the engine reports it. Not a percentage. */
const VOLUME_MIN = 0;
const VOLUME_MAX = 1;

/**
 * `title` is omitted because it is the track's, not the DOM tooltip's, and
 * `onVolumeChange` because React already declares one — a `MediaEventHandler`
 * for a `<video>`/`<audio>` element's own `volumechange`, whose first argument
 * is a `SyntheticEvent` rather than a number. Keeping both would be a type that
 * cannot be satisfied by either intent; the DOM's is meaningless on a `<div>`,
 * so it is the one that goes.
 */
export interface AudioPlayerBarProps
  extends Omit<ComponentProps<"div">, "title" | "onVolumeChange"> {
  /** The track title, as the file's tags gave it. Untrusted. */
  readonly title: string;
  /** The artist, album, or whatever the caller wants under the title. */
  readonly subtitle?: string;
  readonly artworkSrc?: string;
  /** The playhead, in seconds. */
  readonly position: number;
  /** The total length, in seconds. `Infinity` for a live stream. */
  readonly duration: number;
  /** The engine is working on something the user is waiting for. */
  readonly busy?: boolean;
  /** The player is not in a state where its controls mean anything. */
  readonly disabled?: boolean;
  /** 0–1, as the engine last reported it — not as the user last requested it. */
  readonly volume: number;
  readonly muted: boolean;
  /**
   * Called once per seek gesture, not once per pixel.
   *
   * `Slider`'s `onValueCommit` and not its `onValueChange`: a seek issued on
   * every frame of a drag is a seek storm, and an engine that is asked to seek
   * faster than it can finish never reports a settled position. The keyboard is
   * unaffected — a key press is already the end of a gesture.
   */
  readonly onSeek?: (seconds: number) => void;
  /** Called continuously while the volume is dragged, so the change is audible. */
  readonly onVolumeChange?: (volume: number) => void;
  readonly onMutedChange?: (muted: boolean) => void;
  /** Transport controls — the caller's, because this bar does not own playback. */
  readonly actions?: ReactNode;
}

/**
 * Whether a duration describes something a seek bar can be drawn over.
 *
 * Both halves matter. A live stream is `Infinity` and a not-yet-probed file can
 * be `0` or `NaN`; in every one of those cases the range is degenerate and the
 * honest answer is to show the state instead of the control.
 */
function isSeekable(duration: number): boolean {
  return Number.isFinite(duration) && duration > 0;
}

export function AudioPlayerBar({
  title,
  subtitle,
  artworkSrc,
  position,
  duration,
  busy = false,
  disabled = false,
  volume,
  muted,
  onSeek,
  onVolumeChange,
  onMutedChange,
  actions,
  className,
  ...props
}: AudioPlayerBarProps) {
  const seekable = isSeekable(duration);
  const interactive = !disabled;

  return (
    <div
      {...props}
      data-slot="audio-player-bar"
      data-muted={muted ? "true" : undefined}
      className={cn(
        "flex flex-col gap-2 rounded-panel border border-border bg-surface p-3",
        className,
      )}
    >
      <div className="flex items-center gap-3">
        <AlbumArt src={artworkSrc} alt="" size="sm" />

        <div className="flex min-w-0 flex-1 flex-col">
          <span data-slot="audio-player-bar-title" className="truncate text-sm text-text">
            {title}
          </span>
          {subtitle !== undefined && subtitle.trim() !== "" ? (
            <span className="truncate text-xs text-text-muted">{subtitle}</span>
          ) : null}
        </div>

        {busy ? (
          // The design system's own status mark, in the state that means "working
          // on it". Spelling "Buffering" into the bar as plain text would lose
          // the shape channel, which is the one that survives forced-colors mode.
          <StatusIndicator state="scanning">Buffering</StatusIndicator>
        ) : null}

        {actions !== undefined ? (
          <div data-slot="audio-player-bar-actions" className="flex shrink-0 items-center gap-1">
            {actions}
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-3">
        {seekable ? (
          <>
            <span
              data-slot="audio-player-bar-time"
              className="shrink-0 text-xs tabular-nums text-text-muted"
            >
              {formatTimeRange(position, duration)}
            </span>
            <Slider
              className="flex-1"
              aria-label="Seek"
              min={0}
              max={duration}
              step={SEEK_STEP_SECONDS}
              // Clamped, because a position can legitimately exceed a duration
              // that shrank — a re-probe of a file reported a shorter length —
              // and a controlled value outside `[min, max]` makes the thumb jump
              // to an end while the label still reads the old number.
              value={Math.min(Math.max(position, 0), duration)}
              disabled={!interactive || onSeek === undefined}
              getValueLabel={formatClock}
              onValueCommit={onSeek}
            />
          </>
        ) : (
          <>
            <span
              data-slot="audio-player-bar-time"
              className="shrink-0 text-xs tabular-nums text-text-muted"
            >
              {formatClock(position)}
            </span>
            <span data-slot="audio-player-bar-live" className="text-xs text-text-subtle">
              Live
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={!interactive || onMutedChange === undefined}
          // The label is the *action*, not the state: a button labelled "Muted"
          // leaves the user guessing whether it reports or does. `aria-pressed`
          // is the state, and it is a separate channel for exactly that reason.
          aria-pressed={muted}
          onClick={() => onMutedChange?.(!muted)}
        >
          {muted ? "Unmute" : "Mute"}
        </Button>

        <Slider
          className="max-w-40 flex-1"
          aria-label="Volume"
          min={VOLUME_MIN}
          max={VOLUME_MAX}
          step={VOLUME_STEP}
          value={Math.min(Math.max(volume, VOLUME_MIN), VOLUME_MAX)}
          disabled={!interactive || onVolumeChange === undefined}
          // A level, spoken as a level. The raw `0.4` would be announced as
          // "0.4", which is a number nobody says out loud about volume.
          getValueLabel={(value) => `${Math.round(value * 100)}%`}
          onValueChange={onVolumeChange}
        />
      </div>
    </div>
  );
}
