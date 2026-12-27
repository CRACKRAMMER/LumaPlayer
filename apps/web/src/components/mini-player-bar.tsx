import { useLayoutEffect, useRef, useState } from "react";

import { isRemoteSource, resolveTarget } from "@luma/media-core";
import {
  MediaTimeline,
  NextButton,
  PictureInPictureButton,
  PlayPauseButton,
  PlayerControllerProvider,
  PreviousButton,
  VolumeControl,
  useCurrentTime,
  usePlayerQueue,
  usePlayerState,
  usePlayerVolume,
  type TimelineTimeMode,
} from "@luma/media-ui";
import { currentEntry, isLive, playbackDuration } from "@luma/player-core";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@luma/ui";

import { attachMediaElement } from "../lib/attach-media-element";
import { useI18n } from "../lib/i18n";
import { isLikelyAudioSource, isLikelyImageSource } from "../lib/playback-plan-runner";
import type { LumaSession } from "../lib/session";
import { ChevronUpIcon, CloseIcon, FilmIcon, ImageIcon, MusicIcon, QueueIcon } from "./icons";

export interface MiniPlayerBarProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly hasActiveMedia: boolean;
  readonly isPlayerScreen: boolean;
  readonly onExpandPlayer: () => void;
  readonly onOpenQueue: () => void;
  readonly onStopAndClose?: () => void;
}

/**
 * 100% full-width docked playback bar built on `@luma/media-ui` and `@luma/tokens`.
 *
 * Keeps a permanently mounted off-screen parking host so atomic `moveBefore()`
 * reparenting preserves continuous playback across route transitions without
 * triggering browser auto-pause. Subscribing to `useCurrentTime` / `usePlayerState`
 * lives exclusively in the conditionally mounted `MiniPlayerContent` so hidden
 * bars incur zero timeupdate re-renders on `PlayerScreen`.
 */
export function MiniPlayerBar({
  session,
  activeTitle,
  hasActiveMedia,
  isPlayerScreen,
  onExpandPlayer,
  onOpenQueue,
  onStopAndClose,
}: MiniPlayerBarProps) {
  const parkRef = useRef<HTMLDivElement>(null);
  const { element } = session.player;
  const visible = hasActiveMedia && !isPlayerScreen;

  useLayoutEffect(() => {
    const container = parkRef.current;
    if (!visible || container === null) return;
    attachMediaElement(container, element);
    return () => {
      if (element.parentElement === container) {
        container.removeChild(element);
      }
    };
  }, [visible, element]);

  return (
    <>
      <div
        ref={parkRef}
        aria-hidden="true"
        data-slot="mini-player-park"
        className="pointer-events-none fixed bottom-0 left-0 h-px w-px overflow-hidden opacity-0"
      />
      {visible ? (
        <MiniPlayerContent
          session={session}
          activeTitle={activeTitle}
          onExpandPlayer={onExpandPlayer}
          onOpenQueue={onOpenQueue}
          {...(onStopAndClose === undefined ? {} : { onStopAndClose })}
        />
      ) : null}
    </>
  );
}

interface MiniPlayerContentProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly onExpandPlayer: () => void;
  readonly onOpenQueue: () => void;
  readonly onStopAndClose?: () => void;
}

function MiniPlayerContent({
  session,
  activeTitle,
  onExpandPlayer,
  onOpenQueue,
  onStopAndClose,
}: MiniPlayerContentProps) {
  const { t } = useI18n();
  const { controller } = session.player;
  const [timeMode, setTimeMode] = useState<TimelineTimeMode>("duration");

  const state = usePlayerState(controller);
  const volume = usePlayerVolume(controller);
  const position = useCurrentTime(controller);
  const queue = usePlayerQueue(controller);
  const activeEntry = currentEntry(queue);

  const resolvedTitle =
    activeEntry?.title ??
    (activeEntry !== undefined ? resolveTarget(activeEntry.source).displayName : activeTitle);
  const resolvedArtist =
    activeEntry?.source.kind === "playlist-entry" ? activeEntry.source.artist : undefined;
  const isImage = activeEntry !== undefined && isLikelyImageSource(activeEntry.source);
  const isAudio = !isImage && activeEntry !== undefined && isLikelyAudioSource(activeEntry.source);
  const isRemote = activeEntry !== undefined && isRemoteSource(activeEntry.source);
  const liveImageSrc =
    isImage && session.player.element instanceof HTMLImageElement && session.player.element.src
      ? session.player.element.src
      : undefined;
  const thumbUrl =
    (activeEntry !== undefined ? session.thumbnails.get(activeEntry.source.id) : undefined) ??
    liveImageSrc;

  const duration = playbackDuration(state);
  const live = !isImage && isRemote && isLive(state);
  const progressPercent =
    live
      ? 100
      : duration !== undefined && Number.isFinite(duration) && duration > 0
        ? Math.max(0, Math.min(100, (position / duration) * 100))
        : 0;

  const isPlaying = state.status === "playing";
  const hasMultipleEntries = queue.entries.length > 1;

  return (
    <PlayerControllerProvider controller={controller}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            data-slot="mini-player-bar"
            data-image-dock={isImage ? "true" : "false"}
            role="region"
            aria-label={t.nav.nowPlaying}
            className="relative w-full shrink-0 border-t border-border bg-surface-elevated/95 text-text backdrop-blur-md"
          >
        {/* Mobile-only 2px top progress bar (omitted for still images) */}
        {!isImage ? (
          <div aria-hidden="true" className="h-0.5 w-full overflow-hidden bg-border md:hidden">
            <div
              className={
                live
                  ? "h-full w-full animate-pulse bg-danger motion-reduce:animate-none"
                  : "h-full bg-accent transition-[width] duration-(--motion-fast)"
              }
              style={live ? undefined : { width: `${progressPercent}%` }}
            />
          </div>
        ) : null}

        <div className="flex h-16 w-full items-center gap-2 px-3 sm:px-4 md:grid md:h-[4.5rem] md:grid-cols-[minmax(0,1fr)_minmax(18rem,2fr)_minmax(0,1fr)] md:gap-4">
          {/* Left zone: cached artwork/icon + title + artist/LIVE/Image */}
          <button
            type="button"
            onClick={onExpandPlayer}
            aria-label={resolvedTitle}
            title={t.nav.nowPlaying}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 text-start transition-colors duration-(--motion-fast) hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:flex-none"
          >
            <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface text-accent">
              {thumbUrl !== undefined ? (
                <img src={thumbUrl} alt="" className="size-full object-cover" />
              ) : isImage ? (
                <ImageIcon className="size-4" />
              ) : isAudio ? (
                <MusicIcon className="size-4" />
              ) : (
                <FilmIcon className="size-4" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-text">{resolvedTitle}</span>
              {isImage ? (
                <span className="block truncate text-xs text-text-muted">{t.player.imageMode}</span>
              ) : resolvedArtist !== undefined ? (
                <span className="block truncate text-xs text-text-muted">{resolvedArtist}</span>
              ) : live ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-danger">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-danger" />
                  {t.mediaUi.controls.live}
                </span>
              ) : null}
            </span>
          </button>

          {/* Center zone: Prev/Next only for images; full transport + scrubbable timeline for audio/video */}
          {isImage ? (
            <div className="flex shrink-0 items-center justify-center gap-1">
              <PreviousButton
                onVideo={false}
                className="max-md:min-h-11 max-md:min-w-11"
                {...(t.mediaUi.controls.previous ? { label: t.mediaUi.controls.previous } : {})}
              />
              <NextButton
                onVideo={false}
                className="max-md:min-h-11 max-md:min-w-11"
                {...(t.mediaUi.controls.next ? { label: t.mediaUi.controls.next } : {})}
              />
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-0.5 md:min-w-0 md:flex-col md:justify-center md:gap-0.5">
              <div className="flex items-center gap-0.5">
                <PreviousButton
                  onVideo={false}
                  className="hidden md:inline-flex"
                  {...(t.mediaUi.controls.previous ? { label: t.mediaUi.controls.previous } : {})}
                />
                <PlayPauseButton
                  onVideo={false}
                  className="max-md:min-h-11 max-md:min-w-11"
                  {...(t.mediaUi.controls.play ? { playLabel: t.mediaUi.controls.play } : {})}
                  {...(t.mediaUi.controls.pause ? { pauseLabel: t.mediaUi.controls.pause } : {})}
                />
                <NextButton
                  onVideo={false}
                  className="max-md:min-h-11 max-md:min-w-11"
                  {...(t.mediaUi.controls.next ? { label: t.mediaUi.controls.next } : {})}
                />
              </div>
              <div className="hidden w-full max-w-2xl md:block">
                <MediaTimeline
                  onVideo={false}
                  allowLiveMark={isRemote}
                  timeMode={timeMode}
                  onToggleTimeMode={() =>
                    setTimeMode((prev) => (prev === "duration" ? "remaining" : "duration"))
                  }
                  {...(t.mediaUi.controls.timeline ? { label: t.mediaUi.controls.timeline } : {})}
                  {...(t.mediaUi.controls.live ? { liveLabel: t.mediaUi.controls.live } : {})}
                />
              </div>
            </div>
          )}

          {/* Right zone: volume + PiP (for audio/video) + Queue + Expand + Stop */}
          <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-1">
            {!isImage ? (
              <VolumeControl
                onVideo={false}
                className="hidden md:flex [&_.luma-volume-slider]:hidden lg:[&_.luma-volume-slider]:inline-flex"
                {...(t.mediaUi.controls.mute ? { muteLabel: t.mediaUi.controls.mute } : {})}
                {...(t.mediaUi.controls.unmute ? { unmuteLabel: t.mediaUi.controls.unmute } : {})}
                {...(t.mediaUi.controls.volume ? { volumeLabel: t.mediaUi.controls.volume } : {})}
              />
            ) : null}
            {!isAudio && !isImage ? (
              <PictureInPictureButton
                onVideo={false}
                className="hidden md:inline-flex"
                {...(t.mediaUi.controls.enterPip ? { enterLabel: t.mediaUi.controls.enterPip } : {})}
                {...(t.mediaUi.controls.exitPip ? { exitLabel: t.mediaUi.controls.exitPip } : {})}
              />
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              aria-label={t.actions.queue}
              title={t.actions.queue}
              onClick={onOpenQueue}
              className="hidden sm:inline-flex"
            >
              <QueueIcon className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              aria-label={t.nav.nowPlaying}
              title={t.nav.nowPlaying}
              onClick={onExpandPlayer}
              className="max-md:min-h-11 max-md:min-w-11"
            >
              <ChevronUpIcon className="size-4" />
            </Button>
            {onStopAndClose !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                aria-label={t.player.stopAndClose}
                title={t.player.stopAndClose}
                onClick={onStopAndClose}
                className="text-text-muted hover:text-text max-md:min-h-11 max-md:min-w-11"
              >
                <CloseIcon className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          {!isImage ? (
            <ContextMenuItem
              onSelect={() => {
                void controller.togglePlay().catch(() => {});
              }}
            >
              {isPlaying
                ? (t.mediaUi.controls.pause ?? "Pause")
                : (t.mediaUi.controls.play ?? "Play")}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            disabled={!hasMultipleEntries}
            onSelect={() => {
              void session.player.previousEntry().catch(() => {});
            }}
          >
            {t.mediaUi.controls.previous ?? "Previous"}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!hasMultipleEntries}
            onSelect={() => {
              void session.player.nextEntry().catch(() => {});
            }}
          >
            {t.mediaUi.controls.next ?? "Next"}
          </ContextMenuItem>
          {!isImage ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                onSelect={() => {
                  void controller.toggleMute().catch(() => {});
                }}
              >
                {volume.muted
                  ? (t.mediaUi.controls.unmute ?? "Unmute")
                  : (t.mediaUi.controls.mute ?? "Mute")}
              </ContextMenuItem>
            </>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onOpenQueue}>{t.actions.queue}</ContextMenuItem>
          <ContextMenuItem onSelect={onExpandPlayer}>{t.nav.nowPlaying}</ContextMenuItem>
          {onStopAndClose !== undefined ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                className="text-danger focus:text-danger"
                onSelect={onStopAndClose}
              >
                {t.player.stopAndClose}
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
    </PlayerControllerProvider>
  );
}
