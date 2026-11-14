import { useEffect, useRef } from "react";

import { resolveTarget } from "@luma/media-core";
import { currentEntry } from "@luma/player-core";
import {
  AudioPlayerBar,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  useCurrentTime,
  usePlayerQueue,
  usePlayerState,
  usePlayerVolume,
  useTransportState,
} from "@luma/media-ui";
import { Button } from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { ChevronUpIcon, QueueIcon } from "./icons";

export interface MiniPlayerBarProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly hasActiveMedia: boolean;
  readonly isPlayerScreen: boolean;
  readonly playerViewMode: "video" | "music";
  readonly onExpandPlayer: () => void;
  readonly onOpenQueue: () => void;
}

export function MiniPlayerBar({
  session,
  activeTitle,
  hasActiveMedia,
  isPlayerScreen,
  playerViewMode,
  onExpandPlayer,
  onOpenQueue,
}: MiniPlayerBarProps) {
  const { t } = useI18n();
  const parkRef = useRef<HTMLDivElement>(null);
  const { controller, element } = session.player;

  // Keep `<video>` out of the DOM until media is active (preserving empty-state invariants)
  // and park it offscreen whenever Video Mode viewport is not owning it so playback continues
  // seamlessly across screens and Music Mode.
  const shouldParkSurface = hasActiveMedia && (!isPlayerScreen || playerViewMode === "music");

  useEffect(() => {
    const container = parkRef.current;
    if (!shouldParkSurface || container === null) return;
    if (element.parentElement !== container) {
      container.replaceChildren(element);
    }
    return () => {
      if (element.parentElement === container) {
        container.replaceChildren();
      }
    };
  }, [shouldParkSurface, element]);

  const status = usePlayerState(controller);
  const currentTime = useCurrentTime(controller);
  const volumeState = usePlayerVolume(controller);
  const transport = useTransportState(controller);
  const queue = usePlayerQueue(controller);
  const activeEntry = currentEntry(queue);

  const resolvedTitle =
    activeEntry?.title ??
    (activeEntry !== undefined ? resolveTarget(activeEntry.source).displayName : activeTitle);
  const resolvedArtist =
    activeEntry?.source.kind === "playlist-entry" ? activeEntry.source.artist : undefined;

  const duration =
    "duration" in status && typeof status.duration === "number" && Number.isFinite(status.duration)
      ? status.duration
      : 0;

  return (
    <>
      {shouldParkSurface ? (
        <div
          ref={parkRef}
          aria-hidden="true"
          className="pointer-events-none fixed bottom-0 left-0 h-px w-px overflow-hidden opacity-0"
        />
      ) : null}

      {hasActiveMedia && !isPlayerScreen ? (
        <div
          data-slot="mini-player-bar"
          className="shrink-0 border-t border-border bg-surface-elevated/95 px-4 py-2 backdrop-blur-md"
        >
          <AudioPlayerBar
            title={resolvedTitle}
            {...(resolvedArtist === undefined ? {} : { subtitle: resolvedArtist })}
            position={currentTime}
            duration={duration}
            busy={transport.busy}
            volume={volumeState.volume}
            muted={volumeState.muted}
            onSeek={(seconds) => {
              void controller.seek(seconds);
            }}
            onVolumeChange={(volume) => {
              void controller.setVolume(volume);
            }}
            onMutedChange={(muted) => {
              void controller.setMuted(muted);
            }}
            actions={
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!transport.canRetreat}
                  aria-label={t.commandPalette.previousTrack}
                  onClick={() => {
                    void session.player.previousEntry();
                  }}
                >
                  <PreviousIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="icon-sm"
                  disabled={!transport.canTogglePlay}
                  aria-label={t.commandPalette.togglePlay}
                  onClick={() => {
                    void controller.togglePlay();
                  }}
                >
                  {transport.playing ? (
                    <PauseIcon className="size-4" />
                  ) : (
                    <PlayIcon className="size-4" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={!transport.canAdvance}
                  aria-label={t.commandPalette.nextTrack}
                  onClick={() => {
                    void session.player.nextEntry();
                  }}
                >
                  <NextIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t.actions.queue}
                  onClick={onOpenQueue}
                >
                  <QueueIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t.nav.nowPlaying}
                  onClick={onExpandPlayer}
                >
                  <ChevronUpIcon className="size-4" />
                </Button>
              </div>
            }
          />
        </div>
      ) : null}
    </>
  );
}
