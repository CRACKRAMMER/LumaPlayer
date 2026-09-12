/**
 * The transport buttons.
 *
 * Every one of them is `@luma/ui`'s `Button` — the same component, the same
 * variants, the same focus ring, the same disabled treatment — with a glyph from
 * `src/lib/icons.tsx` and a name that cannot be omitted. There is no second
 * button in this package, and that is a deliberate constraint rather than a
 * coincidence: a hand-rolled `<button>` here would be a control that misses the
 * design system's next change.
 *
 * ## Why every button reads the player rather than taking props
 *
 * A `PlayPauseButton` that took `isPlaying` as a prop would be a component whose
 * caller has to know what playback is doing — and the caller is a controls bar,
 * which would then be a component that subscribes to the whole state and
 * re-renders sixty times a second. Each button here subscribes to the narrowest
 * thing it draws (see `use-player-values`), so the play button re-renders when
 * playback starts and stops, and not when the position moves.
 *
 * ## Why `label` is required and `aria-label` is not accepted
 *
 * An icon-only button with no accessible name is announced as "button", and
 * nothing in the type system stops a caller from rendering one. So the prop is
 * `label`, it is required, and the component puts it on `aria-label` itself. The
 * design system's `IconButton` makes the same argument; this is the same rule
 * with a different mechanism, because that component's `icon` prop is typed as a
 * `lucide-react` component and this package does not depend on `lucide-react`
 * (see `src/lib/icons.tsx` for the full reasoning).
 */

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
  FullscreenIcon,
  NextIcon,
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

/**
 * The paint for a control that sits on video rather than on an app surface.
 *
 * The design system's `ghost` variant is built for app chrome — a muted label
 * that darkens on hover — and on top of a video there is no surface to darken
 * toward and no background to have contrast against. The `--player-*` tokens
 * exist for exactly this: they are static across themes, because video has no
 * theme, and they are contrast-checked against a scrim by the tokens package.
 *
 * The focus ring is overridden rather than left alone: its offset is painted in
 * the app's background colour by default, which on video is a pale halo around
 * a control that has nothing to do with the app's surface.
 */
const ON_VIDEO = cn(
  "text-(--player-control-foreground)",
  "hover:bg-white/15 hover:text-(--player-control-foreground)",
  "active:bg-white/20",
  "focus-visible:ring-offset-(--player-control-background)",
  "motion-reduce:transition-none",
);

const log = createLogger("media-ui");

export interface TransportButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
  /** The accessible name. Required — see the note at the top of this file. */
  readonly label: string;
  /** The glyph. Decorative by construction; it carries no name of its own. */
  readonly icon: ReactNode;
  readonly size?: ButtonSize;
  readonly variant?: ButtonVariant;
}

/**
 * A transport button, with its name guaranteed.
 *
 * `type="button"` is set rather than inherited: a player embedded in a form
 * would otherwise have its play button submit the form, which is a bug that is
 * funny exactly once.
 */
export function TransportButton({
  label,
  icon,
  size = "icon-md",
  variant = "ghost",
  className,
  ...props
}: TransportButtonProps) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={label}
      title={label}
      className={cn(ON_VIDEO, className)}
      {...props}
    >
      {icon}
    </Button>
  );
}

/** Play, or pause, whichever the player would do next. */
export function PlayPauseButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const { playing, canTogglePlay, busy } = useTransportState(controller);

  const label = playing ? "Pause" : "Play";

  return (
    <TransportButton
      label={label}
      // The spinner replaces the glyph rather than sitting beside it: a busy
      // player is one where the icon is not yet meaningful, and two controls'
      // worth of artwork in one button is noise on a bar that already has six.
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

/**
 * `previous`, which rewinds before it skips.
 *
 * The controller owns that decision — past three seconds it restarts the current
 * item, before that it goes back one — so the button neither knows nor re-states
 * it.
 */
export function PreviousButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const { canRetreat } = useTransportState(controller);

  return (
    <TransportButton
      label="Previous"
      icon={<PreviousIcon />}
      disabled={!canRetreat}
      onClick={() => invoke(() => controller.previous(), "previous")}
      className={className}
      {...props}
    />
  );
}

/** `next`, disabled when the queue's own `advance` would go nowhere. */
export function NextButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const { canAdvance: hasNext } = useTransportState(controller);

  return (
    <TransportButton
      label="Next"
      icon={<NextIcon />}
      disabled={!hasNext}
      onClick={() => invoke(() => controller.next(), "next")}
      className={className}
      {...props}
    />
  );
}

/** Stop: halt and return to the start, keeping the source loaded. */
export function StopButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const { canStop } = useTransportState(controller);

  return (
    <TransportButton
      label="Stop"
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
  /**
   * How far to jump. Defaults to the keyboard's own step, so the button and the
   * arrow keys cannot mean different things by "seek".
   */
  readonly seconds?: number;
}

/** A fixed jump, in one direction. */
export function SeekButton({
  direction,
  seconds = SEEK_STEP_SECONDS,
  ...props
}: SeekButtonProps) {
  const controller = usePlayerController();
  const delta = direction === "back" ? -seconds : seconds;
  const label = `${direction === "back" ? "Back" : "Forward"} ${seconds} seconds`;

  return (
    <TransportButton
      label={label}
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

/**
 * Fullscreen, in both directions.
 *
 * `disabled` comes from the engine's declared capability rather than from a
 * feature test in the browser: an engine that says it cannot go fullscreen is
 * the authority, and `document.fullscreenEnabled` being present says nothing
 * about whether this engine's element can.
 */
export function FullscreenButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const capabilities = usePlayerCapabilities(controller);
  const { isFullscreen, toggle } = useFullscreen(controller);

  const label = isFullscreen ? "Exit fullscreen" : "Fullscreen";

  return (
    <TransportButton
      label={label}
      icon={isFullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
      disabled={!supports(capabilities.fullscreen)}
      onClick={toggle}
      className={className}
      {...props}
    />
  );
}

/**
 * Picture in picture.
 *
 * Mutually exclusive with fullscreen in every browser that implements both, and
 * that is left to the browser: pressing this while fullscreen is either handled
 * or refused by the platform, and a player that disabled the button to prevent
 * it would be preventing something the platform allows.
 */
export function PictureInPictureButton({
  className,
  ...props
}: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const capabilities = usePlayerCapabilities(controller);
  const { isPictureInPicture, toggle } = usePictureInPicture(controller);

  const label = isPictureInPicture ? "Exit picture in picture" : "Picture in picture";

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

/**
 * What to say when a capture produced nothing.
 *
 * The engine knows *why* — `describeCaptureFailure` returns a reason and a
 * sentence — but the `PlayerController` does not forward it: `captureFrame()` is
 * the whole of the capture surface it exposes. So this message is what the UI
 * can honestly say, and it names the two causes a user can act on rather than
 * guessing between them. See the package report: a `describeCaptureFailure` on
 * the controller is the fix, and it is a change to a frozen package.
 */
export const CAPTURE_FAILED_MESSAGE =
  "This frame could not be captured. The video may be cross-origin, or the player may not support screenshots.";

export interface ScreenshotButtonProps
  extends Omit<TransportButtonProps, "label" | "icon" | "onClick"> {
  /** Given the image, to save or to hand to the platform's file dialog. */
  readonly onCapture: (image: Blob) => void;
  /**
   * Told what went wrong, for an app that shows messages its own way.
   *
   * Without it the failure is announced in an `aria-live` region beside the
   * button, which is the least a UI can do — a screenshot button that appears to
   * do nothing at all is the exact outcome the engine's capture diagnostics
   * exist to prevent.
   *
   * Named `onCaptureError` and not `onError` because a `<button>` already has an
   * `onError`, of a completely different shape.
   */
  readonly onCaptureError?: (message: string) => void;
}

/**
 * Capture the current frame.
 *
 * Awaits the controller directly rather than going through `invoke`, because
 * this is the one command with a result the UI has to act on: a blob to save, or
 * a failure to explain.
 */
export function ScreenshotButton({
  onCapture,
  onCaptureError,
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
      // A destroyed controller, or an engine that reports the refusal by
      // throwing. Both are the same thing to the user.
      onCaptureError?.(CAPTURE_FAILED_MESSAGE);
      setMessage(CAPTURE_FAILED_MESSAGE);
      logCaptureFailure(error);
      return;
    }

    if (image === undefined) {
      // The documented refusal: `captureFrame` resolves to `undefined` rather
      // than throwing when the engine cannot produce an image.
      onCaptureError?.(CAPTURE_FAILED_MESSAGE);
      setMessage(CAPTURE_FAILED_MESSAGE);
      return;
    }

    onCapture(image);
  };

  return (
    <>
      <TransportButton
        label="Screenshot"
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

/**
 * The mute toggle on its own.
 *
 * Here rather than in `volume-control.tsx` because it is a transport button that
 * happens to sit next to a slider, and because a controls bar with no room for
 * the slider still wants the mute.
 */
export function MuteButton({ className, ...props }: Omit<TransportButtonProps, "label" | "icon">) {
  const controller = usePlayerController();
  const { volume, muted } = usePlayerVolume(controller);

  const label = muted ? "Unmute" : "Mute";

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

/**
 * A ring that turns while the player is working.
 *
 * Not `@luma/ui`'s `StatusIndicator`: that component renders a mark *and a word*
 * — "Scanning", "Offline" — and its vocabulary is about a library's state, not
 * about a stream buffering. Borrowing it would put the wrong word on a video.
 *
 * The `aria-live` announcement of "loading" belongs to the viewport, which knows
 * what is being loaded; a decorative ring inside a button that already says
 * "Play" adds nothing for a screen reader.
 */
export function Spinner({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        // The `motion-reduce` pair is the design system's own convention for a
        // spinner — see `@luma/ui`'s `StatusIndicator` — and it is the right one
        // here: the ring still reads as a busy indicator when it stops, where a
        // fade or a slide would simply be missing.
        "size-4 animate-spin rounded-pill border-2 border-current border-t-transparent motion-reduce:animate-none",
        className,
      )}
    />
  );
}

function logCaptureFailure(error: unknown): void {
  // Through the module logger rather than the console: `invoke`'s reporting is
  // for a rejection with no handler, and this one has a handler. What is worth
  // recording is that a capture failed at all, not the message — which may name
  // the source, and § 88 keeps those out of logs.
  log.warn("the frame could not be captured", {
    reason: error instanceof Error ? error.name : "unknown",
  });
}
