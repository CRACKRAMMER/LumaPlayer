import { useEffect, useRef } from "react";

import { resolveTarget } from "@luma/media-core";
import { currentEntry } from "@luma/player-core";
import { AudioPlayer } from "@crackrammer/prism-design-media/audio";
import { usePlayerQueue, usePlayerState } from "@luma/media-ui";
import { useMediaControls } from "./playback-controls";
import { Button } from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { ChevronUpIcon, QueueIcon } from "./icons";

export interface MiniPlayerBarProps {
  readonly session: LumaSession;
  readonly activeTitle: string;
  readonly hasActiveMedia: boolean;
  readonly isPlayerScreen: boolean;
  readonly onExpandPlayer: () => void;
  readonly onOpenQueue: () => void;
}

export function MiniPlayerBar({
  session,
  activeTitle,
  hasActiveMedia,
  isPlayerScreen,
  onExpandPlayer,
  onOpenQueue,
}: MiniPlayerBarProps) {
  const { t, locale } = useI18n();
  const controls = useMediaControls(session.player);
  const parkRef = useRef<HTMLDivElement>(null);
  const { controller, element } = session.player;

  // Keep the active node out of the DOM until media is active (preserving empty-state invariants)
  // Park it only when the player route is hidden. Both layouts own the visible
  // surface, including video played in the listening layout.
  const shouldParkSurface = hasActiveMedia && !isPlayerScreen;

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

  // Engine replacement can change the element while the queue is unchanged.
  usePlayerState(controller);
  const queue = usePlayerQueue(controller);
  const activeEntry = currentEntry(queue);

  const resolvedTitle =
    activeEntry?.title ??
    (activeEntry !== undefined ? resolveTarget(activeEntry.source).displayName : activeTitle);
  const resolvedArtist =
    activeEntry?.source.kind === "playlist-entry" ? activeEntry.source.artist : undefined;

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
          <AudioPlayer
            compact
            showRate={false}
            shortcuts={false}
            locale={locale}
            controller={controls}
            title={resolvedTitle}
            artist={resolvedArtist}
            style={{ padding: 0, background: "transparent", color: "inherit", border: "none" }}
            actions={
              <div className="flex items-center gap-1">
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
