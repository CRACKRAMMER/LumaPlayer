import { useMemo } from "react";
import { MediaPlayer, type MediaController } from "@crackrammer/prism-design-media/controls";
import { VideoActions } from "@crackrammer/prism-design-media/video";
import "@crackrammer/prism-design-media/styles.css";
import type { Chapter } from "@luma/media-core";
import { ScreenshotButton, SeekButton } from "@luma/media-ui";
import { mediaControls } from "@luma/player-core";
import { useI18n } from "../lib/i18n";
import type { PlayerFrame } from "../lib/player-frame";

export function useMediaControls(frame: PlayerFrame): MediaController {
  return useMemo(
    () => ({
      ...mediaControls(frame.controller),
      previous: () => frame.previousEntry(),
      next: () => frame.nextEntry(),
    }),
    [frame],
  );
}

export function PlaybackControls({
  frame,
  chapters,
  onCapture,
  theater = false,
}: {
  frame: PlayerFrame;
  chapters: readonly Chapter[];
  onCapture: (image: Blob) => void;
  theater?: boolean;
}) {
  const { locale } = useI18n();
  const controller = useMediaControls(frame);
  const isVideo = frame.element.tagName === "VIDEO";
  return (
    <MediaPlayer.Root
      controller={controller}
      shortcuts={false}
      locale={locale}
      style={{
        color: "white",
        background: theater ? "#181820" : "transparent",
        padding: theater ? "4px 12px 8px" : 0,
      }}
    >
      <MediaPlayer.Controls
        showRate={false}
        chapters={chapters.map((ch) => ({ start: ch.startTime, title: ch.title }))}
        actions={
          <>
            {theater && (
              <>
                <SeekButton direction="back" className="luma-extra-control hidden sm:inline-flex" />
                <SeekButton
                  direction="forward"
                  className="luma-extra-control hidden sm:inline-flex"
                />
              </>
            )}
            {isVideo && (
              <ScreenshotButton
                onCapture={onCapture}
                className="luma-extra-control hidden sm:inline-flex"
              />
            )}
            <VideoActions surface={frame.element} />
          </>
        }
      />
    </MediaPlayer.Root>
  );
}
