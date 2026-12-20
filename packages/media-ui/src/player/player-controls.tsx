/**
 * The control bar.
 *
 * A row: transport on the left, the timeline taking whatever is left, the
 * session controls on the right. Nothing here decides anything about playback —
 * each control reads the player for itself, which is what keeps this component
 * from subscribing to the whole state and re-rendering every button sixty times
 * a second.
 *
 * ## Visibility is a prop, not a subscription
 *
 * `visible` is owned by `PlayerRoot`, because the thing being watched for
 * stillness is the *player* — pointer movement over the picture has to bring the
 * bar back — and the picture is a sibling of this component, not a child of it.
 * A controls bar that hid itself on its own would only notice the pointer while
 * the pointer was over the bar.
 *
 * ## Why `inert`
 *
 * A bar faded to `opacity-0` is invisible and fully tabbable: a keyboard user
 * tabs into a row of buttons they cannot see, and the focus ring they depend on
 * goes with them. `inert` takes the whole subtree out of the tab order and out
 * of the accessibility tree while it is hidden. The idle hook never hides the
 * bar while focus is inside it, so this is the second half of one rule rather
 * than a way of hiding something a user is using.
 */

import type { ReactNode } from "react";

import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";

import { MediaTimeline } from "../timeline/media-timeline";
import {
  FullscreenButton,
  NextButton,
  PictureInPictureButton,
  PlayPauseButton,
  PreviousButton,
  ScreenshotButton,
  SeekButton,
  StopButton,
} from "./buttons";
import { VolumeControl } from "./volume-control";

export interface PlayerControlsProps {
  /** Whether the bar is showing. Defaults to `true`. */
  readonly visible?: boolean;
  /** Chapter starts, forwarded to the timeline's ticks. */
  readonly chapters?: readonly Chapter[];
  /** Show the volume control. Off for a bar that has no room for a slider. */
  readonly showVolume?: boolean;
  /**
   * Save a captured frame. The screenshot button is only rendered when this is
   * given, because the image has to go somewhere and only the app knows where.
   */
  readonly onCapture?: (image: Blob) => void;
  /** Extra controls, placed between the session controls and the timeline. */
  readonly actions?: ReactNode;
  /** The accessible name for the bar's region. */
  readonly label?: string;
  readonly className?: string;
}

export function PlayerControls({
  visible = true,
  chapters,
  showVolume = true,
  onCapture,
  actions,
  label = "Player controls",
  className,
}: PlayerControlsProps) {
  return (
    <div
      data-slot="player-controls"
      data-visible={visible}
      role="group"
      aria-label={label}
      inert={!visible}
      className={cn(
        "relative z-10 shrink-0",
        // The scrim rather than a solid bar: controls that sit on a black stripe
        // read as chrome bolted to the bottom of the picture, and the picture is
        // what the user came for. The token is contrast-checked against the
        // controls' foreground by the tokens package.
        "bg-(--player-control-background) text-(--player-control-foreground)",
        "px-3 py-2",
        // The fade, on the design system's timing so that a reduced-motion user
        // gets the 1ms the tokens collapse it to.
        "transition-opacity duration-(--motion-normal)",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <div className={cn("flex items-center gap-2", className)}>
        <div className="flex shrink-0 items-center gap-0.5">
          <PreviousButton />
          <PlayPauseButton />
          <NextButton />
          <StopButton />
          <SeekButton direction="back" className="luma-extra-control hidden sm:inline-flex" />
          <SeekButton direction="forward" className="luma-extra-control hidden sm:inline-flex" />
        </div>

        <MediaTimeline chapters={chapters} />

        <div className="flex shrink-0 items-center gap-0.5">
          {actions}
          {showVolume ? <VolumeControl /> : null}
          {onCapture === undefined ? null : <ScreenshotButton onCapture={onCapture} className="luma-extra-control" />}
          <PictureInPictureButton className="luma-extra-control hidden md:inline-flex" />
          <FullscreenButton />
        </div>
      </div>
    </div>
  );
}
