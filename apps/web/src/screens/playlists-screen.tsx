import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { type PlaylistDocument, type PlaylistItem, type PlaylistSummary } from "@luma/library-core";
import { filePathSource, urlSource, type MediaSource } from "@luma/media-core";
import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  EmptyState,
  TextField,
  useToast,
} from "@luma/ui";

import { ConfirmDialog } from "../components/confirm-dialog";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  ListMusicIcon,
  PlayCircleIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from "../components/icons";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

export interface PlaylistsScreenProps {
  readonly session: LumaSession;
  readonly selectedPlaylistId?: string;
  readonly onSelectPlaylistId?: (id: string | undefined) => void;
  readonly onPlayEntries: (entries: ReadonlyArray<{ source: MediaSource; title: string }>) => void;
  readonly onEnqueueEntries: (
    entries: ReadonlyArray<{ source: MediaSource; title: string }>,
  ) => void;
  readonly onOpenFile?: () => void;
}

function playlistItemToSource(entry: PlaylistItem): MediaSource {
  if (entry.isUrl) {
    return urlSource(entry.location, { origin: "playlist", displayName: entry.title });
  }
  return filePathSource(entry.location, { origin: "playlist", displayName: entry.title });
}

function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function sanitiseExportBaseName(raw: string): string {
  let stripped = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const ch = raw[i]!;
    if (code <= 0x1f || code === 0x7f || '/\\:*?"<>|'.includes(ch)) {
      stripped += "-";
    } else {
      stripped += ch;
    }
  }
  const cleaned = stripped
    .replace(/-+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 120);
  return cleaned === "" ? "playlist" : cleaned;
}

export function PlaylistsScreen({
  session,
  selectedPlaylistId,
  onSelectPlaylistId,
  onPlayEntries,
  onEnqueueEntries,
  onOpenFile,
}: PlaylistsScreenProps) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const request = useRef(0);

  const [summaries, setSummaries] = useState<readonly PlaylistSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(selectedPlaylistId);
  const [selectedDoc, setSelectedDoc] = useState<PlaylistDocument | undefined>(undefined);
  const [newName, setNewName] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [savingRename, setSavingRename] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const selectedIdRef = useRef<string | undefined>(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const refresh = useCallback(
    async (preferId?: string): Promise<void> => {
      const token = ++request.current;
      try {
        const nextSummaries = await session.library.playlistSummaries();
        if (token !== request.current) return;
        setSummaries(nextSummaries);

        const nextId = preferId ?? selectedIdRef.current ?? nextSummaries[0]?.id;
        const targetId = nextSummaries.some((pl) => pl.id === nextId)
          ? nextId
          : nextSummaries[0]?.id;
        if (targetId !== selectedIdRef.current) setRenaming(false);
        setSelectedId(targetId);

        if (targetId === undefined) {
          setSelectedDoc(undefined);
        } else {
          const doc = await session.library.playlist(targetId);
          if (token === request.current) setSelectedDoc(doc);
        }
        setLoaded(true);
      } catch {
        if (token === request.current) {
          setLoaded(true);
          toast({
            title: locale === "zh-CN" ? "无法读取播放列表" : "Could not load playlists",
            variant: "danger",
          });
        }
      }
    },
    [session.library, locale, toast],
  );

  // Initial load and external route-driven playlist selection only (avoids double-fetch race).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refresh awaits storage before updating state
    void refresh(selectedPlaylistId);
  }, [refresh, selectedPlaylistId]);

  const selectPlaylist = (id: string): void => {
    if (id === selectedId) return;
    setSelectedId(id);
    setRenaming(false);
    // If parent manages selectedPlaylistId via route, let the effect load it once;
    // otherwise fetch directly without clearing the current doc first (no flicker).
    if (onSelectPlaylistId !== undefined) {
      onSelectPlaylistId(id);
      return;
    }
    const token = ++request.current;
    void session.library
      .playlist(id)
      .then((doc) => {
        if (token === request.current) setSelectedDoc(doc);
      })
      .catch(() => {
        if (token === request.current) {
          toast({
            title: locale === "zh-CN" ? "无法打开此播放列表" : "Could not open playlist",
            variant: "danger",
          });
        }
      });
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (creating) return;
    const trimmed = newName.trim();
    if (trimmed === "") return;
    setCreating(true);
    try {
      const created = await session.library.createPlaylist({ name: trimmed });
      setNewName("");
      onSelectPlaylistId?.(created.id);
      await refresh(created.id);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法创建播放列表" : "Could not create playlist",
        variant: "danger",
      });
    } finally {
      setCreating(false);
    }
  };

  const handleImportFile = async (): Promise<void> => {
    try {
      const file = await session.platform.dialogs.openPlaylist();
      if (!file) return;
      const imported = await session.library.importPlaylist(file.text, {
        importedFrom: file.name,
        allowLocalPaths: session.platform.kind !== "web",
      });
      if (imported.rejected !== undefined) {
        toast({
          title: t.playlists.importRejectedNotice,
          variant: "warning",
        });
        return;
      }
      toast({
        title: t.playlists.importedNotice(
          imported.document.entries.length,
          imported.warnings.length,
        ),
        variant: "success",
      });
      onSelectPlaylistId?.(imported.document.id);
      await refresh(imported.document.id);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法导入播放列表" : "Could not import playlist",
        variant: "danger",
      });
    }
  };

  const handleExport = async (): Promise<void> => {
    if (!selectedDoc) return;
    try {
      const text = await session.library.exportPlaylist(selectedDoc.id);
      if (text === undefined) return;
      await session.platform.dialogs.saveText({
        suggestedName: `${sanitiseExportBaseName(selectedDoc.name)}.m3u8`,
        text,
        mimeType: "audio/x-mpegurl;charset=utf-8",
      });
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法导出播放列表" : "Could not export playlist",
        variant: "danger",
      });
    }
  };

  const handleRenameSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (selectedDoc === undefined || savingRename) return;
    const trimmed = renameDraft.trim();
    if (trimmed === "") return;
    setSavingRename(true);
    try {
      await session.library.renamePlaylist(selectedDoc.id, trimmed);
      setRenaming(false);
      await refresh(selectedDoc.id);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法重命名播放列表" : "Could not rename playlist",
        variant: "danger",
      });
    } finally {
      setSavingRename(false);
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (selectedDoc === undefined) return;
    try {
      await session.library.deletePlaylist(selectedDoc.id);
      onSelectPlaylistId?.(undefined);
      await refresh(undefined);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法删除播放列表" : "Could not delete playlist",
        variant: "danger",
      });
    }
  };

  const toPlayableList = (entries: readonly PlaylistItem[], startAt = 0) =>
    entries.slice(startAt).map((entry) => ({
      source: playlistItemToSource(entry),
      title: entry.title,
    }));

  const handlePlaySummary = async (summaryId: string, enqueueOnly = false): Promise<void> => {
    try {
      const doc =
        selectedDoc?.id === summaryId ? selectedDoc : await session.library.playlist(summaryId);
      if (doc === undefined || doc.entries.length === 0) return;
      const list = toPlayableList(doc.entries);
      if (enqueueOnly) onEnqueueEntries(list);
      else onPlayEntries(list);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法打开此播放列表" : "Could not open playlist",
        variant: "danger",
      });
    }
  };

  const handleExportById = async (playlistId: string, name: string): Promise<void> => {
    try {
      const text = await session.library.exportPlaylist(playlistId);
      if (text === undefined) return;
      await session.platform.dialogs.saveText({
        suggestedName: `${sanitiseExportBaseName(name)}.m3u8`,
        text,
        mimeType: "audio/x-mpegurl;charset=utf-8",
      });
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法导出播放列表" : "Could not export playlist",
        variant: "danger",
      });
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section data-slot="playlists-screen" className="flex min-h-full flex-1 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-xl font-semibold tracking-tight text-text">{t.playlists.title}</h2>
          <p className="text-sm text-text-muted">{t.playlists.subtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleImportFile()}
            className="gap-1.5"
          >
            <UploadIcon className="size-4" />
            <span>{t.playlists.importM3u}</span>
          </Button>
        </div>
      </div>

      {loaded && summaries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-6 rounded-2xl border border-dashed border-border bg-surface/60 px-6 py-14">
          <EmptyState
            title={t.playlists.emptyListTitle}
            description={t.playlists.emptyListBody}
          />
          <form
            onSubmit={(event) => void handleCreate(event)}
            className="flex w-full max-w-md items-center gap-2"
          >
            <TextField
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={t.playlists.createPlaceholder}
              aria-label={t.playlists.createPlaceholder}
              className="min-w-0 flex-1"
            />
            <Button
              type="submit"
              size="md"
              variant="primary"
              disabled={creating || newName.trim() === ""}
              className="shrink-0 gap-1.5"
            >
              <PlusIcon className="size-4" />
              <span>{t.actions.create}</span>
            </Button>
          </form>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-3.5">
            <form onSubmit={(event) => void handleCreate(event)} className="flex items-center gap-2">
              <TextField
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder={t.playlists.createPlaceholder}
                aria-label={t.playlists.createPlaceholder}
                className="min-w-0 flex-1"
              />
              <Button
                type="submit"
                size="md"
                variant="primary"
                disabled={creating || newName.trim() === ""}
                className="shrink-0 gap-1"
              >
                <PlusIcon className="size-4" />
                <span>{t.actions.create}</span>
              </Button>
            </form>

            <ul className="max-h-52 space-y-1 overflow-y-auto overscroll-contain lg:max-h-[60vh]">
              {summaries.map((summary) => {
                const active = summary.id === (selectedDoc?.id ?? selectedId);
                return (
                  <ContextMenu key={summary.id}>
                    <ContextMenuTrigger asChild>
                      <li>
                        <button
                          type="button"
                          aria-current={active ? "true" : undefined}
                          onClick={() => selectPlaylist(summary.id)}
                          className={cn(
                            "flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-start text-sm transition-colors duration-(--motion-fast)",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                            active
                              ? "bg-accent/15 font-medium text-accent"
                              : "text-text hover:bg-surface-elevated",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ListMusicIcon className="size-4 shrink-0" />
                            <span className="truncate">{summary.name}</span>
                          </span>
                          <span className="shrink-0 text-xs tabular-nums text-text-muted">
                            {summary.entryCount}
                          </span>
                        </button>
                      </li>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      {summary.entryCount > 0 ? (
                        <>
                          <ContextMenuItem onSelect={() => void handlePlaySummary(summary.id, false)}>
                            {t.playlists.playAll}
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => void handlePlaySummary(summary.id, true)}>
                            {t.playlists.enqueueAll}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      ) : null}
                      <ContextMenuItem
                        onSelect={() => {
                          selectPlaylist(summary.id);
                          setRenameDraft(summary.name);
                          setRenaming(true);
                        }}
                      >
                        {t.actions.rename}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onSelect={() => void handleExportById(summary.id, summary.name)}
                      >
                        {t.playlists.exportM3u}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => {
                          selectPlaylist(summary.id);
                          setDeleteDialogOpen(true);
                        }}
                        className="text-danger focus:text-danger"
                      >
                        {t.playlists.deletePlaylist}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </ul>
          </aside>

          <div className="flex min-w-0 flex-col rounded-2xl border border-border bg-surface p-4">
            {selectedDoc === undefined ? null : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                  <div className="min-w-0 basis-full lg:flex-1">
                    {renaming ? (
                      <form
                        onSubmit={(event) => void handleRenameSubmit(event)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            setRenaming(false);
                          }
                        }}
                        className="flex max-w-sm items-center gap-2"
                      >
                        <TextField
                          autoFocus
                          aria-label={t.playlists.renamePrompt}
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                        />
                        <Button
                          type="submit"
                          size="md"
                          variant="primary"
                          disabled={savingRename || renameDraft.trim() === ""}
                        >
                          {t.actions.save}
                        </Button>
                        <Button
                          type="button"
                          size="md"
                          variant="ghost"
                          onClick={() => setRenaming(false)}
                        >
                          {t.actions.cancel}
                        </Button>
                      </form>
                    ) : (
                      <div>
                        <h3 className="truncate text-lg font-semibold text-text">
                          {selectedDoc.name}
                        </h3>
                        <p className="text-xs text-text-muted">
                          {t.common.itemsCount(selectedDoc.entries.length)}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedDoc.entries.length > 0 ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          onClick={() => onPlayEntries(toPlayableList(selectedDoc.entries))}
                          className="gap-1.5"
                        >
                          <PlayCircleIcon className="size-4" />
                          <span>{t.playlists.playAll}</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => onEnqueueEntries(toPlayableList(selectedDoc.entries))}
                        >
                          {t.playlists.enqueueAll}
                        </Button>
                      </>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setRenameDraft(selectedDoc.name);
                        setRenaming(true);
                      }}
                    >
                      {t.actions.rename}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleExport()}
                      className="gap-1.5"
                    >
                      <DownloadIcon className="size-4" />
                      <span>{t.playlists.exportM3u}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleteDialogOpen(true)}
                      className="text-danger"
                    >
                      {t.playlists.deletePlaylist}
                    </Button>
                  </div>
                </div>

                {selectedDoc.entries.length === 0 ? (
                  <EmptyState
                    title={t.playlists.emptyTracksTitle}
                    description={t.playlists.emptyTracksBody}
                    className="my-auto py-16"
                  />
                ) : (
                  <ul className="divide-y divide-border overflow-y-auto overscroll-contain pt-2">
                    {selectedDoc.entries.map((entry, index) => (
                      <ContextMenu key={entry.id}>
                        <ContextMenuTrigger asChild>
                          <li className="flex items-center justify-between gap-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => onPlayEntries(toPlayableList(selectedDoc.entries, index))}
                          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                        >
                          <span className="w-6 shrink-0 text-center font-mono text-xs text-text-muted">
                            {index + 1}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-text">
                              {entry.title}
                            </span>
                            {entry.artist !== undefined ? (
                              <span className="block truncate text-xs text-text-muted">
                                {entry.artist}
                              </span>
                            ) : null}
                          </span>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {entry.durationSeconds !== undefined ? (
                            <span className="me-2 hidden font-mono text-xs text-text-muted sm:inline">
                              {formatDuration(entry.durationSeconds)}
                            </span>
                          ) : null}
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={index === 0}
                            aria-label={t.playlists.moveUp}
                            onClick={() => {
                              void session.library
                                .movePlaylistItem(selectedDoc.id, index, index - 1)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() =>
                                  toast({
                                    title:
                                      locale === "zh-CN" ? "无法调整顺序" : "Could not reorder item",
                                    variant: "danger",
                                  }),
                                );
                            }}
                          >
                            <ChevronUpIcon className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={index === selectedDoc.entries.length - 1}
                            aria-label={t.playlists.moveDown}
                            onClick={() => {
                              void session.library
                                .movePlaylistItem(selectedDoc.id, index, index + 1)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() =>
                                  toast({
                                    title:
                                      locale === "zh-CN" ? "无法调整顺序" : "Could not reorder item",
                                    variant: "danger",
                                  }),
                                );
                            }}
                          >
                            <ChevronDownIcon className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t.playlists.removeTrack}
                            onClick={() => {
                              void session.library
                                .removePlaylistItem(selectedDoc.id, entry.id)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() =>
                                  toast({
                                    title:
                                      locale === "zh-CN" ? "无法移除曲目" : "Could not remove track",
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
                            onSelect={() => onPlayEntries(toPlayableList(selectedDoc.entries, index))}
                          >
                            {t.contextMenu.playFromHere}
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() =>
                              onEnqueueEntries([
                                { source: playlistItemToSource(entry), title: entry.title },
                              ])
                            }
                          >
                            {t.library.enqueue}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem
                            disabled={index === 0}
                            onSelect={() => {
                              void session.library
                                .movePlaylistItem(selectedDoc.id, index, index - 1)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() => {});
                            }}
                          >
                            {t.playlists.moveUp}
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={index === selectedDoc.entries.length - 1}
                            onSelect={() => {
                              void session.library
                                .movePlaylistItem(selectedDoc.id, index, index + 1)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() => {});
                            }}
                          >
                            {t.playlists.moveDown}
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                          <ContextMenuItem
                            onSelect={() => {
                              void session.library
                                .removePlaylistItem(selectedDoc.id, entry.id)
                                .then(() => refresh(selectedDoc.id))
                                .catch(() => {});
                            }}
                            className="text-danger focus:text-danger"
                          >
                            {t.playlists.removeTrack}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {selectedDoc !== undefined ? (
        <ConfirmDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          title={t.playlists.deletePlaylist}
          description={t.playlists.deletePlaylistConfirm(selectedDoc.name)}
          confirmLabel={t.actions.delete}
          destructive
          onConfirm={handleConfirmDelete}
        />
      ) : null}
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => void handleImportFile()}>
          {t.playlists.importM3u}
        </ContextMenuItem>
        {selectedDoc !== undefined ? (
          <ContextMenuItem onSelect={() => void handleExport()}>
            {t.playlists.exportM3u}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => void refresh(selectedId)}>
          {t.contextMenu.refresh}
        </ContextMenuItem>
        {onOpenFile !== undefined ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onOpenFile}>{t.actions.openFile}</ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
