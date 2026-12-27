import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { HistoryEntry } from "@luma/library-core";
import type { MediaSource } from "@luma/media-core";
import {
  Button,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  EmptyState,
  SearchField,
  Switch,
  useToast,
} from "@luma/ui";

import { ConfirmDialog } from "../components/confirm-dialog";
import { FilmIcon, FolderIcon, ImageIcon, MusicIcon, PlayCircleIcon, TrashIcon } from "../components/icons";
import { LibraryPagination, LIBRARY_PAGE_SIZE } from "../components/library-pagination";
import { useI18n } from "../lib/i18n";
import { mediaSourceFromRef } from "../lib/playback-preferences";
import type { LumaSession } from "../lib/session";
import { replayableFileHandles } from "../lib/web-local-source";

export interface HistoryScreenProps {
  readonly session: LumaSession;
  readonly onPlaySource: (source: MediaSource, title: string) => void;
  readonly onEnqueueSource?: (source: MediaSource, title: string) => void;
  readonly onOpenFile?: () => void;
}

type DateGroupKey = "today" | "yesterday" | "earlier";

function classifyDateGroup(timestamp: number, now: Date): DateGroupKey {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (timestamp >= startOfToday) return "today";
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  if (timestamp >= startOfYesterday) return "yesterday";
  return "earlier";
}

function formatEntryTime(timestamp: number, group: DateGroupKey, locale: string): string {
  const date = new Date(timestamp);
  if (group === "today" || group === "yesterday") {
    return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function HistoryScreen({
  session,
  onPlaySource,
  onEnqueueSource,
  onOpenFile,
}: HistoryScreenProps) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const unavailableHint =
    session.platform.kind === "desktop"
      ? t.history.desktopUnavailableHint
      : t.history.sessionUnavailableHint;
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [replayable, setReplayable] = useState<ReadonlySet<string>>(new Set());
  const token = useRef(0);
  const [entries, setEntries] = useState<readonly HistoryEntry[]>([]);
  const [recordingEnabled, setRecordingEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const current = ++token.current;
    try {
      const [list, privacy] = await Promise.all([
        session.library.historyPage({ text: search, page: { limit: LIBRARY_PAGE_SIZE, offset } }),
        session.library.historySettings(),
      ]);
      const [items, handles] = await Promise.all([
        session.library.itemsById([...new Set(list.items.map((entry) => entry.mediaId))]),
        replayableFileHandles(
          session.platform,
          list.items.flatMap(({ sourceRef }) =>
            sourceRef?.kind === "handle" ? [sourceRef.location] : [],
          ),
        ),
      ]);
      if (current !== token.current) return;
      if (list.items.length === 0 && offset > 0) {
        setOffset(Math.max(0, offset - LIBRARY_PAGE_SIZE));
        return;
      }
      const available = new Set(
        items.filter((item) => item.missingAt === undefined).map((item) => item.id),
      );
      for (const entry of list.items) {
        if (entry.sourceRef?.kind === "handle" && handles.has(entry.sourceRef.location)) {
          available.add(entry.mediaId);
        }
      }
      setReplayable(available);
      setTotal(list.total);
      setEntries(list.items);
      setRecordingEnabled(privacy.recordNewPlays);
      setLoading(false);
    } catch {
      if (current === token.current) {
        setLoading(false);
        toast({
          title: locale === "zh-CN" ? "无法读取播放历史" : "Could not load playback history",
          variant: "danger",
        });
      }
    }
  }, [session.library, session.platform, search, offset, locale, toast]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository read
    void reload();
  }, [reload]);

  const handleToggleRecording = async (enabled: boolean): Promise<void> => {
    const previous = recordingEnabled;
    setRecordingEnabled(enabled);
    try {
      await session.library.setHistoryEnabled(enabled);
    } catch {
      setRecordingEnabled(previous);
      toast({
        title: locale === "zh-CN" ? "无法更新历史设置" : "Could not update history setting",
        variant: "danger",
      });
    }
  };

  const canEntryReplay = useCallback(
    (entry: HistoryEntry): boolean => {
      if (session.sourceForId(entry.mediaId) !== undefined) return true;
      if (replayable.has(entry.mediaId)) return true;
      if (entry.sourceRef !== undefined) {
        // Desktop file paths, stream URLs, and persisted Web file handles can all reopen across restarts.
        if (entry.sourceRef.kind === "url") return true;
        if (entry.sourceRef.kind === "file" && session.platform.kind !== "web") return true;
        if (
          entry.sourceRef.kind === "file" &&
          entry.sourceRef.location.startsWith("/@luma-fsa/")
        ) {
          return true;
        }
      }
      return false;
    },
    [replayable, session],
  );

  const resolveReplayableSource = async (entry: HistoryEntry): Promise<MediaSource | undefined> => {
    const cached = session.sourceForId(entry.mediaId);
    if (cached !== undefined) return cached;
    const item = await session.library.item(entry.mediaId);
    if (item !== undefined && item.missingAt === undefined) return item.source;
    if (entry.sourceRef !== undefined) {
      return mediaSourceFromRef(entry.sourceRef, { title: entry.title });
    }
    return undefined;
  };

  const handleReplay = async (entry: HistoryEntry): Promise<void> => {
    try {
      const source = await resolveReplayableSource(entry);
      if (source !== undefined) {
        onPlaySource(source, entry.title);
        return;
      }
      toast({ title: unavailableHint, variant: "info" });
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法重新播放此项目" : "Could not replay this item",
        variant: "danger",
      });
    }
  };

  const handleEnqueueEntry = async (entry: HistoryEntry): Promise<void> => {
    if (onEnqueueSource === undefined) return;
    try {
      const source = await resolveReplayableSource(entry);
      if (source !== undefined) {
        onEnqueueSource(source, entry.title);
        toast({ title: t.library.addedToQueueNotice(entry.title), variant: "info" });
        return;
      }
      toast({ title: unavailableHint, variant: "info" });
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法加入队列" : "Could not enqueue item",
        variant: "danger",
      });
    }
  };

  const handleClearAll = async (): Promise<void> => {
    try {
      await session.library.clearHistory();
      session.clearSessionSources();
      session.clearPersistedSession();
      if (offset === 0) await reload();
      else setOffset(0);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法清空历史记录" : "Could not clear history",
        variant: "danger",
      });
    }
  };

  const grouped = useMemo(() => {
    const now = new Date();
    const buckets: Record<DateGroupKey, HistoryEntry[]> = {
      today: [],
      yesterday: [],
      earlier: [],
    };
    for (const entry of entries) {
      buckets[classifyDateGroup(entry.playedAt, now)].push(entry);
    }
    return (["today", "yesterday", "earlier"] as const)
      .map((key) => ({
        key,
        label:
          key === "today"
            ? t.history.groupToday
            : key === "yesterday"
              ? t.history.groupYesterday
              : t.history.groupEarlier,
        items: buckets[key],
      }))
      .filter((group) => group.items.length > 0);
  }, [entries, t.history.groupEarlier, t.history.groupToday, t.history.groupYesterday]);

  const badgeLabel = (entry: HistoryEntry): string | undefined => {
    if (entry.origin === "url" || entry.sourceRef?.kind === "url") return t.history.sourceUrl;
    if (entry.origin === "library") return t.history.sourceLibrary;
    if (entry.origin !== undefined || entry.sourceRef !== undefined) return t.history.sourceFile;
    return undefined;
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section data-slot="history-screen" className="flex min-h-full flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-xl font-semibold tracking-tight text-text">{t.history.title}</h2>
          <p className="text-sm text-text-muted">{t.history.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-text">
            <Switch
              checked={recordingEnabled}
              onCheckedChange={(checked) => void handleToggleRecording(checked)}
            />
            <span>{t.history.recordingEnabled}</span>
          </label>
          {entries.length > 0 && search === "" ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfirmClearOpen(true)}
              className="gap-1.5 text-danger"
            >
              <TrashIcon className="size-4" />
              <span>{t.history.clearAll}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {!recordingEnabled ? (
        <div className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-2.5 text-sm text-warning">
          {t.history.recordingDisabledHint}
        </div>
      ) : null}

      {entries.length > 0 || search !== "" ? (
        <div className="max-w-md">
          <SearchField
            value={search}
            onValueChange={(next) => {
              setOffset(0);
              setSearch(next);
            }}
            placeholder={t.history.searchPlaceholder}
            aria-label={t.history.searchPlaceholder}
          />
        </div>
      ) : null}

      <LibraryPagination offset={offset} total={total} onChange={setOffset} />
      {loading ? null : entries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface/60 px-6 py-14">
          <EmptyState
            title={search ? t.library.noMatchesTitle : t.history.emptyTitle}
            description={search ? t.library.noMatchesBody : t.history.emptyBody}
          />
        </div>
      ) : (
        <div className="space-y-5">
          {grouped.map((group) => (
            <section key={group.key} className="space-y-2">
              <h3 className="px-1 text-xs font-semibold uppercase tracking-wider text-text-subtle">
                {group.label}
              </h3>
              <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
                {group.items.map((entry) => {
                  const canReplay = canEntryReplay(entry);
                  const thumbUrl = session.thumbnails.get(entry.mediaId);
                  const sourceBadge = badgeLabel(entry);
                  return (
                    <ContextMenu key={entry.id}>
                      <ContextMenuTrigger asChild>
                        <li className="luma-cv-row flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:bg-surface-elevated">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-background text-text-muted">
                          {thumbUrl !== undefined ? (
                            <img src={thumbUrl} alt="" className="size-full object-cover" />
                          ) : entry.kind === "image" ? (
                            <ImageIcon className="size-4 text-accent" />
                          ) : entry.kind === "audio" ? (
                            <MusicIcon className="size-4 text-accent" />
                          ) : (
                            <FilmIcon className="size-4 text-accent" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-text">
                              {entry.title}
                            </span>
                            {entry.completed ? (
                              <span className="shrink-0 rounded-pill bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">
                                {t.history.completedBadge}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                            <span className="tabular-nums">
                              {formatEntryTime(entry.playedAt, group.key, locale)}
                            </span>
                            {sourceBadge === undefined ? null : (
                              <span className="rounded border border-border px-1.5 py-0.5 text-[11px]">
                                {sourceBadge}
                              </span>
                            )}
                            {!canReplay ? (
                              <span className="text-text-subtle">{unavailableHint}</span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          title={canReplay ? t.library.play : unavailableHint}
                          onClick={canReplay ? () => void handleReplay(entry) : onOpenFile}
                          disabled={!canReplay && !onOpenFile}
                          className="gap-1.5"
                        >
                          {canReplay ? <PlayCircleIcon className="size-4" /> : <FolderIcon className="size-4" />}
                          <span>{canReplay ? t.library.play : t.actions.openFile}</span>
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t.history.clearEntry}
                          onClick={() => {
                            void session.library
                              .clearHistoryEntry(entry.id)
                              .then(() => reload())
                              .catch(() =>
                                toast({
                                  title:
                                    locale === "zh-CN" ? "无法移除记录" : "Could not remove entry",
                                  variant: "danger",
                                }),
                              );
                          }}
                          className="text-danger"
                        >
                          <TrashIcon className="size-4" />
                        </Button>
                      </div>
                        </li>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem
                          disabled={!canReplay}
                          onSelect={() => void handleReplay(entry)}
                        >
                          {t.library.play}
                        </ContextMenuItem>
                        {onEnqueueSource !== undefined ? (
                          <ContextMenuItem
                            disabled={!canReplay}
                            onSelect={() => void handleEnqueueEntry(entry)}
                          >
                            {t.library.enqueue}
                          </ContextMenuItem>
                        ) : null}
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          onSelect={() => {
                            void session.library
                              .clearHistoryEntry(entry.id)
                              .then(() => reload())
                              .catch(() => {});
                          }}
                          className="text-danger focus:text-danger"
                        >
                          {t.history.clearEntry}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      <LibraryPagination offset={offset} total={total} onChange={setOffset} />

      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title={t.history.clearAll}
        description={t.history.clearAllConfirm}
        confirmLabel={t.history.clearAll}
        destructive
        onConfirm={handleClearAll}
      />
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuCheckboxItem
          checked={recordingEnabled}
          onCheckedChange={(checked) => void handleToggleRecording(checked === true)}
        >
          {t.history.recordingEnabled}
        </ContextMenuCheckboxItem>
        <ContextMenuItem onSelect={() => void reload()}>{t.contextMenu.refresh}</ContextMenuItem>
        {onOpenFile !== undefined ? (
          <ContextMenuItem onSelect={onOpenFile}>{t.actions.openFile}</ContextMenuItem>
        ) : null}
        {entries.length > 0 ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => setConfirmClearOpen(true)}
              className="text-danger focus:text-danger"
            >
              {t.history.clearAll}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
