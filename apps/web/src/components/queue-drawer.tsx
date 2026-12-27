import { useState } from "react";
import { MAX_PLAYLIST_ITEMS, type PlaylistItemInit } from "@luma/library-core";
import { resolveTarget } from "@luma/media-core";
import { QueueView, usePlayerQueue, type QueueEntryView } from "@luma/media-ui";
import { orderedEntries, type RepeatMode } from "@luma/player-core";
import {
  Button,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  EmptyState,
  useToast,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { ConfirmDialog } from "./confirm-dialog";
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

export function QueueDrawer({ open, onOpenChange, session, onPlaylistSaved }: QueueDrawerProps) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const [saving, setSaving] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const { toast } = useToast();
  const { controller } = session.player;
  const queue = usePlayerQueue(controller);

  const ordered = orderedEntries(queue);
  const currentId = queue.currentId;

  const items: PlaylistItemInit[] = [];
  const views: readonly QueueEntryView[] = ordered.map((entry) => {
    const artist = entry.source.kind === "playlist-entry" ? entry.source.artist : undefined;
    const resolved = resolveTarget(entry.source);
    const title = entry.title ?? resolved.displayName;
    if (resolved.kind === "file" || resolved.kind === "url") {
      items.push({
        title,
        location: resolved.kind === "file" ? resolved.path : resolved.url,
        ...(artist === undefined ? {} : { artist }),
        ...(entry.duration === undefined ? {} : { durationSeconds: entry.duration }),
        ...(resolved.kind === "url" && resolved.stream ? { isStream: true } : {}),
      });
    }
    return {
      id: entry.id,
      title,
      ...(entry.duration === undefined ? {} : { duration: entry.duration }),
      ...(artist === undefined ? {} : { subtitle: artist }),
    };
  });

  const repeatLabel =
    queue.repeat === "all"
      ? t.queue.repeatAll
      : queue.repeat === "one"
        ? t.queue.repeatOne
        : t.queue.repeatOff;

  const omitted = ordered.length - items.length;
  const tooMany = items.length > MAX_PLAYLIST_ITEMS;
  const canSave = !saving && items.length > 0 && !tooMany;
  const handleSaveAsPlaylist = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    const timestamp = new Date().toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    const name = (zh ? "播放队列 " : "Queue ") + timestamp;
    try {
      await session.library.createPlaylist({ name, items });
    } catch {
      toast({ title: zh ? "播放列表保存失败" : "Could not save playlist", variant: "danger" });
      return;
    } finally {
      setSaving(false);
    }
    onPlaylistSaved?.();
    toast({ title: t.queue.savedPlaylistNotice(name), variant: "success" });
  };

  return (
    <>
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          side="right"
          closeLabel={t.actions.close}
          className="w-full max-w-md p-3 sm:p-5 [&>[data-slot=dialog-body]]:flex-1"
        >
          <div className="min-w-0 space-y-1">
            <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
              <QueueIcon className="shrink-0 text-accent" />
              <span>{t.queue.title}</span>
              <span className="rounded-pill bg-surface px-2 py-0.5 text-xs font-medium text-text-muted">
                {ordered.length}
              </span>
            </DrawerTitle>
            <DrawerDescription className="sr-only">
              {t.common.queueCount(ordered.length)}
            </DrawerDescription>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={queue.shuffle.enabled ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={queue.shuffle.enabled}
              disabled={ordered.length < 2 && !queue.shuffle.enabled}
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
          </div>
          <div className="min-h-28 flex-1 overflow-auto rounded-xl border border-border bg-surface/60">
            <QueueView
              entries={views}
              currentId={currentId}
              height="fill"
              {...(zh
                ? {
                    labels: {
                      untitled: "未命名曲目",
                      playing: "当前播放",
                      moveUp: (title: string) => "上移「" + title + "」",
                      moveDown: (title: string) => "下移「" + title + "」",
                      remove: (title: string) => "从队列移除「" + title + "」",
                    },
                  }
                : {})}
              label={t.queue.title}
              onSelect={(id) => {
                void session.player.jumpToEntry(id).catch(() => {
                  toast({
                    title: zh ? "无法切换到此项目" : "Could not jump to this item",
                    variant: "danger",
                  });
                });
              }}
              onRemove={(id) => {
                try {
                  controller.removeFromQueue(id);
                } catch {
                  toast({
                    title: zh ? "无法移除队列项目" : "Could not remove queue item",
                    variant: "danger",
                  });
                }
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
          {ordered.length > 0 && (
            <div className="shrink-0 space-y-2">
              {(tooMany || omitted > 0) && (
                <p role="status" className="text-xs leading-5 text-text-muted">
                  {tooMany
                    ? zh
                      ? `播放列表最多可保存 ${MAX_PLAYLIST_ITEMS} 项。`
                      : `Playlists can hold up to ${MAX_PLAYLIST_ITEMS} items.`
                    : zh
                      ? `${omitted} 项临时文件仅在本次会话可用，无法保存到播放列表。`
                      : `${omitted} temporary file(s) cannot be saved to a playlist. They remain available in this session.`}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canSave}
                  size="sm"
                  onClick={() => void handleSaveAsPlaylist()}
                  className="gap-1.5"
                >
                  <PlusIcon className="size-4" />
                  <span>
                    {omitted > 0 && items.length > 0
                      ? zh
                        ? `仅保存 ${items.length} 项`
                        : `Save ${items.length} only`
                      : t.queue.saveAsPlaylist}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmClearOpen(true)}
                  aria-label={t.queue.clear}
                  className="gap-1.5 text-danger"
                >
                  <TrashIcon className="size-4" />
                  <span>{t.queue.clear}</span>
                </Button>
              </div>
            </div>
          )}
        </DrawerContent>
      </Drawer>

      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title={t.queue.clear}
        description={t.queue.clearConfirm}
        confirmLabel={t.queue.clear}
        destructive
        onConfirm={() => {
          try {
            controller.clearQueue();
          } catch {
            toast({
              title: zh ? "无法清空队列" : "Could not clear queue",
              variant: "danger",
            });
          }
        }}
      />
    </>
  );
}
