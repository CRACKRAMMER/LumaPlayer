import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";

import { supports } from "@luma/player-core";
import { createLogger } from "@luma/shared";
import { Button, cn, type ButtonSize, type ButtonVariant } from "@luma/ui";

import { usePlayerController } from "../hooks/use-player-controller";
import { useFullscreen } from "../hooks/use-fullscreen";
import { usePictureInPicture } from "../hooks/use-picture-in-picture";
import { usePlayerCapabilities, usePlayerVolume, useTransportState } from "../hooks/use-player-values";
import { SEEK_STEP_SECONDS } from "../lib/keyboard";
import { invoke } from "../lib/invoke";
import {
  CameraIcon,
  ExitFullscreenIcon,
  ExitPageFullscreenIcon,
  FullscreenIcon,
  NextIcon,
  PageFullscreenIcon,
  PauseIcon,
  PictureInPictureIcon,
  PlayIcon,
  PreviousIcon,
  SeekBackIcon,
  SeekForwardIcon,
  StopIcon,
  VolumeIcon,
  VolumeLowIcon,
  VolumeMutedIcon,
} from "../lib/icons";

const ON_VIDEO = cn(
  "text-(--player-control-foreground)",
  "hover:bg-white/15 hover:text-(--player-control-foreground)",
  "active:bg-white/20",
  "focus-visible:ring-offset-(--player-control-background)",
  "motion-reduce:transition-none",
);

const ON_SURFACE = cn(
  "text-text hover:bg-surface-hover hover:text-text",
  "motion-reduce:transition-none",
);

const log = createLogger("media-ui");

export interface TransportButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
  readonly label: string;
  readonly icon: ReactNode;
  readonly size?: ButtonSize;
  readonly variant?: ButtonVariant;
  /** When true (default), styles the button for a dark scrim over video; when false, uses app surface tokens. */
  readonly onVideo?: boolean;
}

export function TransportButton({
  label,
  icon,
  size = "icon-md",
  variant = "ghost",
  onVideo = true,
  className,
  onClick,
  ...props
}: TransportButtonProps) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={label}
      title={label}
      className={cn(onVideo ? ON_VIDEO : ON_SURFACE, className)}
      onClick={(event) => {
        onClick?.(event);
        // Release focus after pointer clicks (`detail > 0`) so pressing Space
        // right after clicking Mute/Fullscreen/Seek toggles playback instead of
        // re-activating the button. Keyboard activation (`detail === 0`) keeps
        // focus intact for screen-reader and Tab navigation.
        if (event.detail > 0) {
          event.currentTarget.blur();
        }
      }}
      {...props}
    >
      {icon}
    </Button>
  );
}

export interface PlayPauseButtonProps extends Omit<TransportButtonProps, "label" | "icon"> {
  readonly playLabel?: string;
  readonly pauseLabel?: string;
}

export function PlayPauseButton({
  playLabel = "Play",
  pauseLabel = "Pause",
  className,
  ...props
}: PlayPauseButtonProps) {
  const controller = usePlayerController();
  const { playing, canTogglePlay, busy } = useTransportState(controller);

  const label = playing ? pauseLabel : playLabel;

  return (
    <TransportButton
      label={label}
      icon={
        busy && !playing ? (
          <Spinner />
        ) : playing ? (
          <PauseIcon />
        ) : (
          <PlayIcon />
        )
      }
      disabled={!canTogglePlay}
      onClick={() => invoke(() => controller.togglePlay(), "toggle-play")}
      className={className}
      {...props}
    />
  );
}

export interface LabeledTransportButtonProps extends Omit<TransportButtonProps, "label" | "icon"> {
  readonly label?: string;
}

export function PreviousButton({
  label = "Previous",
  className,
  ...props
}: LabeledTransportButtonProps) {
  const controller = usePlayerController();
  const { canRetreat } = useTransportState(controller);

  return (
    <TransportButton
      label={label}
      icon={<PreviousIcon />}
      disabled={!canRetreat}
      onClick={() => invoke(() => controller.previous(), "previous")}
      className={className}
      {...props}
    />
  );
}

export function NextButton({
  label = "Next",
  className,
  ...props
}: LabeledTransportButtonProps) {
  const controller = usePlayerController();
  const { canAdvance: hasNext } = useTransportState(controller);

  return (
    <TransportButton
      label={label}
      icon={<NextIcon />}
      disabled={!hasNext}
      onClick={() => invoke(() => controller.next(), "next")}
      className={className}
      {...props}
    />
  );
}

export function StopButton({
  label = "Stop",
  className,
  ...props
}: LabeledTransportButtonProps) {
  const controller = usePlayerController();
  const { canStop } = useTransportState(controller);

  return (
    <TransportButton
      label={label}
      icon={<StopIcon />}
      disabled={!canStop}
      onClick={() => invoke(() => controller.stop(), "stop")}
      className={className}
      {...props}
    />
  );
}

export interface SeekButtonProps extends Omit<TransportButtonProps, "label" | "icon" | "onClick"> {
  readonly direction: "back" | "forward";
  readonly seconds?: number;
  readonly label?: string;
}

export function SeekButton({
  direction,
  seconds = SEEK_STEP_SECONDS,
  label,
  ...props
}: SeekButtonProps) {
  const controller = usePlayerController();
  const delta = direction === "back" ? -seconds : seconds;
  const accessibleLabel =
    label ?? `${direction === "back" ? "Back" : "Forward"} ${seconds} seconds`;

  return (
    <TransportButton
      label={accessibleLabel}
      icon={
        direction === "back" ? (
          <SeekBackIcon seconds={seconds} />
        ) : (
          <SeekForwardIcon seconds={seconds} />
        )
      }
      onClick={() => invoke(() => controller.seekBy(delta), "seek-by")}
      {...props}
    />
  );
}

export interface PageFullscreenButtonProps
  extends Omit<TransportButtonProps, "label" | "icon" | "onClick"> {
  readonly active?: boolean;
  readonly onToggle?: () => void;
  readonly enterLabel?: string;
  readonly exitLabel?: string;
}

export function PageFullscreenButton({
  active = false,
  onToggle,
  enterLabel = "Page fullscreen",
  exitLabel = "Exit page fullscreen",
  className,
  ...props
}: PageFullscreenButtonProps) {
  const label = active ? exitLabel : enterLabel;

  return (
    <TransportButton
      data-slot="page-fullscreen-button"
      aria-pressed={active}
      label={label}
      icon={active ? <ExitPageFullscreenIcon /> : <PageFullscreenIcon />}
      disabled={onToggle === undefined}
      onClick={onToggle}
      className={className}
      {...props}
    />
  );
}

export interface FullscreenButtonProps extends Omit<TransportButtonProps, "label" | "icon"> {
  readonly enterLabel?: string;
  readonly exitLabel?: string;
  readonly fullscreenTarget?: () => HTMLElement | null;
  readonly fullscreenActive?: boolean;
  readonly onToggleFullscreen?: () => void;
}

export function FullscreenButton({
  enterLabel = "Fullscreen",
  exitLabel = "Exit fullscreen",
  fullscreenTarget,
  fullscreenActive,
  onToggleFullscreen,
  className,
  ...props
}: FullscreenButtonProps) {
  const controller = usePlayerController();
  const capabilities = usePlayerCapabilities(controller);
  const { isFullscreen, toggle } = useFullscreen(controller, fullscreenTarget);

  const active = fullscreenActive ?? isFullscreen;
  const label = active ? exitLabel : enterLabel;

  return (
    <TransportButton
      data-slot="fullscreen-button"
      aria-pressed={active}
      label={label}
      icon={active ? <ExitFullscreenIcon /> : <FullscreenIcon />}
      disabled={
        !supports(capabilities.fullscreen) &&
        fullscreenTarget === undefined &&
        onToggleFullscreen === undefined
      }
      onClick={onToggleFullscreen ?? toggle}
      className={className}
      {...props}
    />
  );
}

export interface PictureInPictureButtonProps extends Omit<TransportButtonProps, "label" | "icon"> {
  readonly enterLabel?: string;
  readonly exitLabel?: string;
}

export function PictureInPictureButton({
  enterLabel = "Picture in picture",
  exitLabel = "Exit picture in picture",
  className,
  ...props
}: PictureInPictureButtonProps) {
  const controller = usePlayerController();
  const capabilities = usePlayerCapabilities(controller);
  const { isPictureInPicture, toggle } = usePictureInPicture(controller);

  const label = isPictureInPicture ? exitLabel : enterLabel;

  return (
    <TransportButton
      label={label}
      icon={<PictureInPictureIcon />}
      disabled={!supports(capabilities.pictureInPicture)}
      onClick={toggle}
      className={className}
      {...props}
    />
  );
}

export const CAPTURE_FAILED_MESSAGE =
  "This frame could not be captured. The video may be cross-origin, or the player may not support screenshots.";

export interface ScreenshotButtonProps
  extends Omit<TransportButtonProps, "label" | "icon" | "onClick"> {
  readonly onCapture: (image: Blob) => void;
  readonly onCaptureError?: (message: string) => void;
  readonly label?: string;
  readonly failedMessage?: string;
}

export function ScreenshotButton({
  onCapture,
  onCaptureError,
  label = "Screenshot",
  failedMessage = CAPTURE_FAILED_MESSAGE,
  className,
  ...props
}: ScreenshotButtonProps) {
  const controller = usePlayerController();
  const capabilities = usePlayerCapabilities(controller);
  const [message, setMessage] = useState<string | null>(null);

  const capture = async (): Promise<void> => {
    setMessage(null);
    let image: Blob | undefined;
    try {
      image = await controller.captureFrame();
    } catch (error) {
      onCaptureError?.(failedMessage);
      setMessage(failedMessage);
      logCaptureFailure(error);
      return;
    }

    if (image === undefined) {
      onCaptureError?.(failedMessage);
      setMessage(failedMessage);
      return;
    }

    onCapture(image);
  };

  return (
    <>
      <TransportButton
        label={label}
        icon={<CameraIcon />}
        disabled={!supports(capabilities.screenshot)}
        onClick={() => {
          void capture();
        }}
        className={className}
        {...props}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {message ?? ""}
      </span>
    </>
  );
}

export interface MuteButtonProps extends Omit<TransportButtonProps, "label" | "icon"> {
  readonly muteLabel?: string;
  readonly unmuteLabel?: string;
}

export function MuteButton({
  muteLabel = "Mute",
  unmuteLabel = "Unmute",
  className,
  ...props
}: MuteButtonProps) {
  const controller = usePlayerController();
  const { volume, muted } = usePlayerVolume(controller);

  const label = muted ? unmuteLabel : muteLabel;

  return (
    <TransportButton
      label={label}
      icon={muted ? <VolumeMutedIcon /> : volume < 0.5 ? <VolumeLowIcon /> : <VolumeIcon />}
      onClick={() => invoke(() => controller.toggleMute(), "toggle-mute")}
      className={className}
      {...props}
    />
  );
}

export function Spinner({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-4 animate-spin rounded-pill border-2 border-current border-t-transparent motion-reduce:animate-none",
        className,
      )}
    />
  );
}

function logCaptureFailure(error: unknown): void {
  log.warn("the frame could not be captured", {
    reason: error instanceof Error ? error.name : "unknown",
  });
}
