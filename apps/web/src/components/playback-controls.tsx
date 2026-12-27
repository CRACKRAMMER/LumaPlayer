import { useState, type ReactNode, type Ref } from "react";

import type { Chapter } from "@luma/media-core";
import { PlayerControls, type TimelineTimeMode } from "@luma/media-ui";

import { useI18n } from "../lib/i18n";
import type { PlayerFrame } from "../lib/player-frame";

export interface PlaybackControlsProps {
  readonly frame: PlayerFrame;
  readonly chapters: readonly Chapter[];
  readonly audioOnly?: boolean;
  readonly allowLiveMark?: boolean;
  readonly onCapture?: (image: Blob) => void;
  readonly actions?: ReactNode;
  readonly visible?: boolean;
  readonly pageFullscreen?: boolean;
  readonly onTogglePageFullscreen?: () => void;
  readonly fullscreenTarget?: () => HTMLElement | null;
  readonly fullscreenActive?: boolean;
  readonly onToggleFullscreen?: () => void;
  readonly containerRef?: Ref<HTMLDivElement>;
}

/**
 * Unified floating cinema transport overlay rendered over the player stage.
 */
export function PlaybackControls({
  frame,
  chapters,
  audioOnly = false,
  allowLiveMark = true,
  onCapture,
  actions,
  visible = true,
  pageFullscreen = false,
  onTogglePageFullscreen,
  fullscreenTarget,
  fullscreenActive,
  onToggleFullscreen,
  containerRef,
}: PlaybackControlsProps) {
  const { t } = useI18n();
  const [timeMode, setTimeMode] = useState<TimelineTimeMode>("duration");
  const isHtmlVideo = frame.element.tagName === "VIDEO";
  const isNativeMpvVideo = frame.engineKind() === "mpv" && !audioOnly;
  const isVideo = isHtmlVideo || isNativeMpvVideo;

  return (
    <PlayerControls
      containerRef={containerRef}
      visible={visible}
      overlay={true}
      onVideo={true}
      chapters={chapters}
      allowLiveMark={allowLiveMark}
      timeMode={timeMode}
      onToggleTimeMode={() =>
        setTimeMode((prev) => (prev === "duration" ? "remaining" : "duration"))
      }
      showStop={false}
      showSeekButtons={true}
      showPageFullscreen={onTogglePageFullscreen !== undefined}
      pageFullscreen={pageFullscreen}
      onTogglePageFullscreen={onTogglePageFullscreen}
      showFullscreen={true}
      showPictureInPicture={isHtmlVideo && !audioOnly && document.pictureInPictureEnabled === true}
      fullscreenTarget={fullscreenTarget}
      {...(fullscreenActive === undefined ? {} : { fullscreenActive })}
      {...(onToggleFullscreen === undefined ? {} : { onToggleFullscreen })}
      onCapture={isVideo ? onCapture : undefined}
      actions={actions}
      labels={t.mediaUi.controls}
    />
  );
}
