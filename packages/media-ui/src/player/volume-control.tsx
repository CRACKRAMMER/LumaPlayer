/**
 * Volume: a mute button and a level.
 *
 * The slider is `@luma/ui`'s, so the drag, the pointer capture, the arrow keys,
 * the Home/End keys and `role="slider"` are all Radix's — including the part
 * that matters most here, which is that a focused slider consumes the arrow keys
 * itself. That is also what keeps the player's own keyboard shortcut table from
 * firing on the same press: `ownsKeyHandling` sees `role="slider"` and the
 * player declines the key. Without that guard, one ArrowUp would raise the
 * volume twice.
 *
 * ## Why this one commits on every change, when the timeline does not
 *
 * Scrubbing a timeline issues a network range request or a decoder flush per
 * commit; setting a volume assigns a number on the element. The expensive-commit
 * rule that shapes the timeline is about the cost of the command, not about a
 * general preference for deferring — and a volume slider that only moved the
 * audio when the user let go would be a control that cannot be used to find the
 * right level.
 */

import { Slider, cn } from "@luma/ui";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerVolume } from "../hooks/use-player-values";
import { invoke } from "../lib/invoke";
import { MuteButton } from "./buttons";

/** The interface's own step: 100 positions is finer than a hand can aim. */
export const VOLUME_SLIDER_STEP = 0.01;

export interface VolumeControlProps {
  readonly className?: string;
  /**
   * Show the mute button alone.
   *
   * For the narrow layouts — a phone in portrait, a mini-player — where a
   * horizontal slider has nowhere to be. The button and the slider are one
   * control, so this is a prop rather than two components.
   */
  readonly compact?: boolean;
}

export function VolumeControl({ className, compact = false }: VolumeControlProps) {
  const controller = usePlayerController();
  const { volume } = usePlayerVolume(controller);

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <MuteButton />
      {compact ? null : (
        <Slider
          className={cn(
            "luma-volume-slider w-20",
            // The design system's track is an app-surface colour, which reads as
            // a bright bar on top of video. The fill stays the accent, which is
            // what makes the level readable at 80px wide.
            "[&_[data-slot=slider-track]]:bg-white/25",
            "motion-reduce:transition-none",
          )}
          min={0}
          max={1}
          step={VOLUME_SLIDER_STEP}
          value={volume}
          aria-label="Volume"
          getValueLabel={(value) => `${Math.round(value * 100)}%`}
          onValueChange={(value) => {
            // Reported through `invoke` rather than discarded: the slider's
            // position is the player's own report, so a refused change simply
            // does not move — which is correct, and silent, and exactly the kind
            // of thing that needs to be in the log when someone asks why.
            invoke(() => controller.setVolume(value), "set-volume");
          }}
        />
      )}
    </div>
  );
}
