import { useState, useSyncExternalStore, type ReactNode } from "react";

import type { Chapter } from "@luma/media-core";
import {
  FullscreenButton,
  MediaTimeline,
  MuteButton,
  NextButton,
  PlayPauseButton,
  PreviousButton,
  usePlayerController,
  usePlayerQueue,
  type TimelineTimeMode,
} from "@luma/media-ui";
import { currentPosition, type RepeatMode } from "@luma/player-core";
import { Button, cn } from "@luma/ui";

import { useI18n } from "../lib/i18n";
import { QueueIcon, RepeatIcon, ShuffleIcon } from "./icons";

const PORTRAIT = "(orientation: portrait) and (max-width: 900px)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(PORTRAIT);
  query?.addEventListener("change", onChange);
  document.addEventListener("fullscreenchange", onChange);
  return () => {
    query?.removeEventListener("change", onChange);
    document.removeEventListener("fullscreenchange", onChange);
  };
}

export function usePortraitPlayer(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(PORTRAIT)?.matches === true && !document.fullscreenElement,
    () => false,
  );
}

interface PortraitControlsProps {
  readonly title: string;
  readonly detail: string;
  readonly chapters: readonly Chapter[];
  readonly actions: ReactNode;
  readonly allowLiveMark: boolean;
  readonly panelOpen: boolean;
  readonly onTogglePanel: () => void;
  readonly nextRepeat: (mode: RepeatMode) => RepeatMode;
  readonly fullscreenTarget: () => HTMLElement | null;
  readonly onNativeFullscreen?: () => void;
}

/** Keep transport reachable outside the picture without mounting a second player. */
export function PortraitControls({
  title,
  detail,
  chapters,
  actions,
  allowLiveMark,
  panelOpen,
  onTogglePanel,
  nextRepeat,
  fullscreenTarget,
  onNativeFullscreen,
}: PortraitControlsProps) {
  const { t } = useI18n();
  const labels = t.mediaUi.controls;
  const controller = usePlayerController();
  const queue = usePlayerQueue(controller);
  const [timeMode, setTimeMode] = useState<TimelineTimeMode>("duration");
  const repeatLabel =
    queue.repeat === "all" ? t.queue.repeatAll : queue.repeat === "one" ? t.queue.repeatOne : t.queue.repeatOff;
  const index = currentPosition(queue);
  const count = queue.entries.length;

  return (
    <div
      data-slot="portrait-controls"
      className="flex min-w-0 flex-col gap-3 px-2 pt-1 pb-2 sm:px-4"
      role="group"
      aria-label={labels.region}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight" title={title}>{title}</h2>
          {detail ? <p className="mt-0.5 truncate text-sm text-text-muted">{detail}</p> : null}
        </div>
        <Button
          variant={panelOpen ? "secondary" : "ghost"}
          aria-label={t.player.sidePanel}
          aria-pressed={panelOpen}
          onClick={onTogglePanel}
          className="min-h-11 shrink-0 gap-2 rounded-full px-3 text-xs tabular-nums"
        >
          <QueueIcon className="size-5" />
          {index >= 0 && count > 0 ? `${index + 1} / ${count}` : t.player.sidePanelQueue}
        </Button>
      </div>
      <MediaTimeline
        onVideo={false}
        allowLiveMark={allowLiveMark}
        chapters={chapters}
        label={labels.timeline}
        liveLabel={labels.live}
        timeMode={timeMode}
        onToggleTimeMode={() => setTimeMode((mode) => mode === "duration" ? "remaining" : "duration")}
      />
      <div data-slot="portrait-transport" className="mx-auto flex w-full max-w-md items-center justify-between">
        <Button
          variant="ghost"
          size="icon-md"
          className={cn("size-11 rounded-full", queue.shuffle.enabled ? "text-accent" : "text-text-muted")}
          aria-label={t.queue.shuffle}
          aria-pressed={queue.shuffle.enabled}
          disabled={count < 2 && !queue.shuffle.enabled}
          onClick={() => controller.setShuffle(!queue.shuffle.enabled)}
        >
          <ShuffleIcon className="size-5" />
        </Button>
        <PreviousButton onVideo={false} className="size-12 rounded-full [&_svg]:size-6" label={labels.previous} />
        <PlayPauseButton
          onVideo={false}
          className="size-16 rounded-full bg-accent-solid text-accent-solid-foreground shadow-lg hover:bg-accent-solid/90 hover:text-accent-solid-foreground [&_svg]:size-7"
          playLabel={labels.play}
          pauseLabel={labels.pause}
        />
        <NextButton onVideo={false} className="size-12 rounded-full [&_svg]:size-6" label={labels.next} />
        <Button
          variant="ghost"
          size="icon-md"
          className={cn("relative size-11 rounded-full", queue.repeat !== "off" ? "text-accent" : "text-text-muted")}
          aria-label={repeatLabel}
          aria-pressed={queue.repeat !== "off"}
          onClick={() => controller.setRepeat(nextRepeat(queue.repeat))}
        >
          <RepeatIcon className="size-5" />
          {queue.repeat === "one" ? (
            <span aria-hidden="true" className="absolute top-1 right-1 text-[10px] font-bold">1</span>
          ) : null}
        </Button>
      </div>
      <div data-slot="portrait-tools" className="flex flex-wrap items-center justify-evenly rounded-2xl bg-surface px-1 py-1">
        {actions}
        <MuteButton onVideo={false} muteLabel={labels.mute} unmuteLabel={labels.unmute} />
        <FullscreenButton
          onVideo={false}
          fullscreenTarget={fullscreenTarget}
          {...(onNativeFullscreen === undefined ? {} : { onToggleFullscreen: onNativeFullscreen })}
          enterLabel={labels.enterFullscreen}
          exitLabel={labels.exitFullscreen}
        />
      </div>
    </div>
  );
}
