import { Slider, cn } from "@luma/ui";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerVolume } from "../hooks/use-player-values";
import { invoke } from "../lib/invoke";
import { MuteButton } from "./buttons";

/** The interface's own step: 100 positions is finer than a hand can aim. */
export const VOLUME_SLIDER_STEP = 0.01;

export interface VolumeControlProps {
  readonly className?: string;
  readonly compact?: boolean;
  readonly onVideo?: boolean;
  readonly muteLabel?: string;
  readonly unmuteLabel?: string;
  readonly volumeLabel?: string;
}

export function VolumeControl({
  className,
  compact = false,
  onVideo = true,
  muteLabel,
  unmuteLabel,
  volumeLabel = "Volume",
}: VolumeControlProps) {
  const controller = usePlayerController();
  const { volume } = usePlayerVolume(controller);

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <MuteButton
        onVideo={onVideo}
        {...(muteLabel === undefined ? {} : { muteLabel })}
        {...(unmuteLabel === undefined ? {} : { unmuteLabel })}
      />
      {compact ? null : (
        <Slider
          className={cn(
            "luma-volume-slider w-20",
            onVideo && "[&_[data-slot=slider-track]]:bg-white/25",
            "motion-reduce:transition-none",
          )}
          min={0}
          max={1}
          step={VOLUME_SLIDER_STEP}
          value={volume}
          aria-label={volumeLabel}
          getValueLabel={(value) => `${Math.round(value * 100)}%`}
          onValueChange={(value) => {
            invoke(() => controller.setVolume(value), "set-volume");
          }}
        />
      )}
    </div>
  );
}
