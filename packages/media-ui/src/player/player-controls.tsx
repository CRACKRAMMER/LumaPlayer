import type { ReactNode, Ref } from "react";

import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";

import { MediaTimeline, type TimelineTimeMode } from "../timeline/media-timeline";
import {
  FullscreenButton,
  NextButton,
  PageFullscreenButton,
  PictureInPictureButton,
  PlayPauseButton,
  PreviousButton,
  ScreenshotButton,
  SeekButton,
  StopButton,
} from "./buttons";
import { VolumeControl } from "./volume-control";

export interface PlayerControlLabels {
  readonly region?: string;
  readonly play?: string;
  readonly pause?: string;
  readonly previous?: string;
  readonly next?: string;
  readonly stop?: string;
  readonly seekBack?: string;
  readonly seekForward?: string;
  readonly timeline?: string;
  readonly live?: string;
  readonly mute?: string;
  readonly unmute?: string;
  readonly volume?: string;
  readonly screenshot?: string;
  readonly screenshotFailed?: string;
  readonly enterPip?: string;
  readonly exitPip?: string;
  readonly enterPageFullscreen?: string;
  readonly exitPageFullscreen?: string;
  readonly enterFullscreen?: string;
  readonly exitFullscreen?: string;
}

export interface PlayerControlsProps {
  /** Whether the bar is showing. Defaults to `true`. */
  readonly visible?: boolean;
  /** Render as a floating bottom gradient overlay inside the stage. */
  readonly overlay?: boolean;
  /** When false, renders using app surface tokens instead of dark-scrim video tokens. */
  readonly onVideo?: boolean;
  /** Chapter starts, forwarded to the timeline's ticks. */
  readonly chapters?: readonly Chapter[];
  /** Whether the right-hand readout shows total duration or remaining time. */
  readonly timeMode?: TimelineTimeMode;
  /** Optional toggle callback when clicking the right-hand time readout. */
  readonly onToggleTimeMode?: () => void;
  /** Whether infinite/unknown duration may show a red Live indicator. Defaults to `true`. */
  readonly allowLiveMark?: boolean;
  /** Show the volume control. Off for a bar that has no room for a slider. */
  readonly showVolume?: boolean;
  /** Show the stop button. Defaults to true. */
  readonly showStop?: boolean;
  /** Show 5s seek buttons. Defaults to true. */
  readonly showSeekButtons?: boolean;
  /** Show Page Fullscreen button. Defaults to true when `onTogglePageFullscreen` is provided. */
  readonly showPageFullscreen?: boolean;
  /** Whether Page Fullscreen is active. */
  readonly pageFullscreen?: boolean;
  /** Handler to toggle Page Fullscreen. */
  readonly onTogglePageFullscreen?: () => void;
  /** Show system fullscreen button. Defaults to true. */
  readonly showFullscreen?: boolean;
  /** Show Picture-in-Picture button. Defaults to true. */
  readonly showPictureInPicture?: boolean;
  /** Optional custom fullscreen target (e.g. player-layout wrapper to keep subtitles in fullscreen). */
  readonly fullscreenTarget?: () => HTMLElement | null;
  /** Optional externally managed fullscreen active flag (e.g. native Tauri window fullscreen). */
  readonly fullscreenActive?: boolean;
  /** Optional override for toggling system fullscreen (e.g. native `libmpv` window fullscreen). */
  readonly onToggleFullscreen?: () => void;
  /** Save a captured frame. */
  readonly onCapture?: (image: Blob) => void;
  /** Extra controls, placed between the session controls and the timeline. */
  readonly actions?: ReactNode;
  /** Localized labels for every control in the bar. */
  readonly labels?: PlayerControlLabels;
  /** The accessible name for the bar's region. */
  readonly label?: string;
  /** Ref forwarded to the controls container (used by idle visibility holdTarget). */
  readonly containerRef?: Ref<HTMLDivElement>;
  readonly className?: string;
}

export function PlayerControls({
  visible = true,
  overlay = false,
  onVideo = true,
  chapters,
  timeMode = "remaining",
  onToggleTimeMode,
  allowLiveMark = true,
  showVolume = true,
  showStop = true,
  showSeekButtons = true,
  showPageFullscreen,
  pageFullscreen = false,
  onTogglePageFullscreen,
  showFullscreen = true,
  showPictureInPicture = true,
  fullscreenTarget,
  fullscreenActive,
  onToggleFullscreen,
  onCapture,
  actions,
  labels,
  label,
  containerRef,
  className,
}: PlayerControlsProps) {
  const regionLabel = label ?? labels?.region ?? "Player controls";
  const renderPageFullscreen =
    (showPageFullscreen ?? onTogglePageFullscreen !== undefined) &&
    onTogglePageFullscreen !== undefined;

  const leftTransport = (
    <div className="flex shrink-0 items-center gap-0.5">
      <PreviousButton
        onVideo={onVideo}
        {...(labels?.previous === undefined ? {} : { label: labels.previous })}
      />
      <PlayPauseButton
        onVideo={onVideo}
        {...(labels?.play === undefined ? {} : { playLabel: labels.play })}
        {...(labels?.pause === undefined ? {} : { pauseLabel: labels.pause })}
      />
      <NextButton
        onVideo={onVideo}
        {...(labels?.next === undefined ? {} : { label: labels.next })}
      />
      {showStop ? (
        <StopButton
          onVideo={onVideo}
          {...(labels?.stop === undefined ? {} : { label: labels.stop })}
        />
      ) : null}
      {showSeekButtons ? (
        <>
          <SeekButton
            direction="back"
            onVideo={onVideo}
            {...(labels?.seekBack === undefined ? {} : { label: labels.seekBack })}
            className="luma-extra-control hidden sm:inline-flex"
          />
          <SeekButton
            direction="forward"
            onVideo={onVideo}
            {...(labels?.seekForward === undefined ? {} : { label: labels.seekForward })}
            className="luma-extra-control hidden sm:inline-flex"
          />
        </>
      ) : null}
    </div>
  );

  const timeline = (
    <MediaTimeline
      chapters={chapters}
      timeMode={timeMode}
      allowLiveMark={allowLiveMark}
      {...(onToggleTimeMode === undefined ? {} : { onToggleTimeMode })}
      onVideo={onVideo}
      {...(labels?.timeline === undefined ? {} : { label: labels.timeline })}
      {...(labels?.live === undefined ? {} : { liveLabel: labels.live })}
    />
  );

  const rightUtilities = (
    <div className="flex shrink-0 items-center gap-0.5">
      {actions}
      {showVolume ? (
        <VolumeControl
          onVideo={onVideo}
          {...(labels?.mute === undefined ? {} : { muteLabel: labels.mute })}
          {...(labels?.unmute === undefined ? {} : { unmuteLabel: labels.unmute })}
          {...(labels?.volume === undefined ? {} : { volumeLabel: labels.volume })}
        />
      ) : null}
      {onCapture === undefined ? null : (
        <ScreenshotButton
          onCapture={onCapture}
          onVideo={onVideo}
          {...(labels?.screenshot === undefined ? {} : { label: labels.screenshot })}
          {...(labels?.screenshotFailed === undefined
            ? {}
            : { failedMessage: labels.screenshotFailed })}
          className="luma-extra-control"
        />
      )}
      {showPictureInPicture ? (
        <PictureInPictureButton
          onVideo={onVideo}
          {...(labels?.enterPip === undefined ? {} : { enterLabel: labels.enterPip })}
          {...(labels?.exitPip === undefined ? {} : { exitLabel: labels.exitPip })}
          className="luma-extra-control hidden md:inline-flex"
        />
      ) : null}
      {renderPageFullscreen ? (
        <PageFullscreenButton
          active={pageFullscreen}
          onToggle={onTogglePageFullscreen}
          onVideo={onVideo}
          {...(labels?.enterPageFullscreen === undefined
            ? {}
            : { enterLabel: labels.enterPageFullscreen })}
          {...(labels?.exitPageFullscreen === undefined
            ? {}
            : { exitLabel: labels.exitPageFullscreen })}
          className="luma-extra-control"
        />
      ) : null}
      {showFullscreen ? (
        <FullscreenButton
          onVideo={onVideo}
          fullscreenTarget={fullscreenTarget}
          {...(fullscreenActive === undefined ? {} : { fullscreenActive })}
          {...(onToggleFullscreen === undefined ? {} : { onToggleFullscreen })}
          {...(labels?.enterFullscreen === undefined
            ? {}
            : { enterLabel: labels.enterFullscreen })}
          {...(labels?.exitFullscreen === undefined
            ? {}
            : { exitLabel: labels.exitFullscreen })}
        />
      ) : null}
    </div>
  );

  return (
    <div
      ref={containerRef}
      data-slot="player-controls"
      data-visible={visible}
      data-overlay={overlay ? "true" : undefined}
      role="group"
      aria-label={regionLabel}
      inert={!visible}
      className={cn(
        "z-10 shrink-0 transition-opacity duration-(--motion-normal)",
        overlay
          ? "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-1.5 pb-1.5 pt-8 text-(--player-control-foreground) sm:px-4 sm:pb-3 sm:pt-12"
          : onVideo
            ? "relative bg-(--player-control-background) px-3 py-2 text-(--player-control-foreground)"
            : "relative px-1 py-1 text-text",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      {overlay ? (
        <div
          className={cn(
            "flex flex-col gap-1 sm:gap-1.5",
            visible && "pointer-events-auto",
            className,
          )}
        >
          {timeline}
          <div data-slot="player-control-row" className="flex items-center justify-between gap-0 sm:gap-2">
            {leftTransport}
            {rightUtilities}
          </div>
        </div>
      ) : (
        <div className={cn("flex items-center gap-2", className)}>
          {leftTransport}
          {timeline}
          {rightUtilities}
        </div>
      )}
    </div>
  );
}
