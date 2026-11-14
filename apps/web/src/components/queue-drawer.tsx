import { resolveTarget } from "@luma/media-core";
import { QueueView, usePlayerQueue, type QueueEntryView } from "@luma/media-ui";
import { orderedEntries, type RepeatMode } from "@luma/player-core";
import {
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  EmptyState,
  useToast,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { PlusIcon, QueueIcon, RepeatIcon, ShuffleIcon, TrashIcon } from "./icons";

export interface QueueDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly session: LumaSession;
  readonly onPlaylistSaved?: () => void;
}

const REPEAT_CYCLE: readonly RepeatMode[] = ["off", "all", "one"];

function nextRepeat(current: RepeatMode): RepeatMode {
  const index = REPEAT_CYCLE.indexOf(current);
  return REPEAT_CYCLE[(index + 1) % REPEAT_CYCLE.length] ?? "off";
}

export function QueueDrawer({
  open,
  onOpenChange,
  session,
  onPlaylistSaved,
}: QueueDrawerProps) {
  const { t } = useI18n();
  const { toast } = useToast();
  const { controller } = session.player;
  const queue = usePlayerQueue(controller);

  const ordered = orderedEntries(queue);
  const currentId = queue.currentId;

  const views: readonly QueueEntryView[] = ordered.map((entry) => {
    const artist = entry.source.kind === "playlist-entry" ? entry.source.artist : undefined;
    return {
      id: entry.id,
      title: entry.title ?? resolveTarget(entry.source).displayName,
      ...(artist === undefined ? {} : { subtitle: artist }),
    };
  });

  const repeatLabel =
    queue.repeat === "all"
      ? t.queue.repeatAll
      : queue.repeat === "one"
        ? t.queue.repeatOne
        : t.queue.repeatOff;

  const handleSaveAsPlaylist = async (): Promise<void> => {
    const items = ordered
      .map((entry) => {
        const resolved = resolveTarget(entry.source);
        const location =
          resolved.kind === "file"
            ? resolved.path
            : resolved.kind === "url"
              ? resolved.url
              : undefined;
        if (location === undefined) return undefined;
        const artist = entry.source.kind === "playlist-entry" ? entry.source.artist : undefined;
        return {
          location,
          title: entry.title ?? resolved.displayName,
          ...(artist === undefined ? {} : { artist }),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== undefined);

    if (items.length === 0) return;
    const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const name = `Queue ${timestamp}`;
    await session.library.createPlaylist({ name, items });
    onPlaylistSaved?.();
    toast({ title: t.queue.savedPlaylistNotice(name), variant: "success" });
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent side="right" className="flex w-full max-w-md flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
              <QueueIcon className="shrink-0 text-accent" />
              <span>{t.queue.title}</span>
              <span className="rounded-pill bg-surface px-2 py-0.5 text-xs font-medium text-text-muted">
                {ordered.length}
              </span>
            </DrawerTitle>
            <DrawerDescription className="text-xs text-text-muted">
              {t.common.queueCount(ordered.length)}
            </DrawerDescription>
          </div>
          <DrawerClose asChild>
            <Button type="button" variant="ghost" size="sm">
              {t.actions.close}
            </Button>
          </DrawerClose>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={queue.shuffle.enabled ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={queue.shuffle.enabled}
            onClick={() => controller.setShuffle(!queue.shuffle.enabled)}
            className="gap-1.5"
          >
            <ShuffleIcon className="size-4" />
            <span>{t.queue.shuffle}</span>
          </Button>
          <Button
            type="button"
            variant={queue.repeat !== "off" ? "secondary" : "ghost"}
            size="sm"
            onClick={() => controller.setRepeat(nextRepeat(queue.repeat))}
            className="gap-1.5"
          >
            <RepeatIcon className="size-4" />
            <span>{repeatLabel}</span>
          </Button>
          <div className="ms-auto flex items-center gap-1.5">
            {orderedEntries.length > 0 ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleSaveAsPlaylist()}
                  className="gap-1.5"
                >
                  <PlusIcon className="size-4" />
                  <span>{t.queue.saveAsPlaylist}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void controller.clearQueue()}
                  aria-label={t.queue.clear}
                  className="gap-1.5 text-danger"
                >
                  <TrashIcon className="size-4" />
                  <span>{t.queue.clear}</span>
                </Button>
              </>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-surface/60">
          <QueueView
            entries={views}
            currentId={currentId}
            height={420}
            label={t.queue.title}
            onSelect={(id) => {
              void session.player.jumpToEntry(id);
            }}
            onRemove={(id) => {
              void controller.removeFromQueue(id);
            }}
            onMove={(id, toIndex) => {
              controller.moveInQueue(id, toIndex);
            }}
            emptyState={
              <EmptyState
                title={t.queue.emptyTitle}
                description={t.queue.emptyBody}
                className="py-12"
              />
            }
          />
        </div>
      </DrawerContent>
    </Drawer>
  );
}
