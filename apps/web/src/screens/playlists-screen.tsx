import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { type PlaylistDocument, type PlaylistItem, type PlaylistSummary } from "@luma/library-core";
import { filePathSource, urlSource, type MediaSource } from "@luma/media-core";
import { Button, cn, EmptyState, TextField, useToast } from "@luma/ui";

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
  readonly onPlayEntries: (entries: ReadonlyArray<{ source: MediaSource; title: string }>) => void;
  readonly onEnqueueEntries: (
    entries: ReadonlyArray<{ source: MediaSource; title: string }>,
  ) => void;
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

export function PlaylistsScreen({
  session,
  onPlayEntries,
  onEnqueueEntries,
}: PlaylistsScreenProps) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const request = useRef(0);

  const [summaries, setSummaries] = useState<readonly PlaylistSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [selectedDoc, setSelectedDoc] = useState<PlaylistDocument | undefined>(undefined);
  const [newName, setNewName] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);

  const selectedIdRef = useRef<string | undefined>(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const refresh = useCallback(
    async (preferId?: string): Promise<void> => {
      const token = ++request.current;
      const summaries = await session.library.playlistSummaries();
      if (token !== request.current) return;
      setSummaries(summaries);

      const nextId = preferId ?? selectedIdRef.current ?? summaries[0]?.id;
      const targetId = summaries.some((pl) => pl.id === nextId) ? nextId : summaries[0]?.id;
      if (targetId !== selectedIdRef.current) setRenaming(false);
      setSelectedId(targetId);

      if (targetId === undefined) {
        setSelectedDoc(undefined);
      } else {
        const doc = await session.library.playlist(targetId);
        if (token === request.current) setSelectedDoc(doc);
      }
    },
    [session.library],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectPlaylist = async (id: string): Promise<void> => {
    const token = ++request.current;
    setSelectedDoc(undefined);
    setSelectedId(id);
    setRenaming(false);
    const doc = await session.library.playlist(id);
    if (token === request.current) setSelectedDoc(doc);
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (trimmed === "") return;
    const created = await session.library.createPlaylist({ name: trimmed });
    setNewName("");
    await refresh(created.id);
  };

  const handleImportFile = async (): Promise<void> => {
    try {
      const file = await session.platform.dialogs.openPlaylist();
      if (!file) return;
      const imported = await session.library.importPlaylist(file.text, { importedFrom: file.name });
      toast({
        title: t.playlists.importedNotice(
          imported.document.entries.length,
          imported.warnings.length,
        ),
        variant: "success",
      });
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
        suggestedName: (selectedDoc.name || "playlist") + ".m3u8",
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
    if (selectedDoc === undefined) return;
    const trimmed = renameDraft.trim();
    if (trimmed === "") return;
    await session.library.renamePlaylist(selectedDoc.id, trimmed);
    setRenaming(false);
    await refresh(selectedDoc.id);
  };

  const handleDelete = async (): Promise<void> => {
    if (selectedDoc === undefined) return;
    const confirmed = await session.platform.dialogs.confirm({
      title: t.playlists.deletePlaylist,
      message:
        locale === "zh-CN"
          ? "删除播放列表「" + selectedDoc.name + "」？原文件将保留。"
          : "Delete “" + selectedDoc.name + "”? Your media files will be kept.",
      confirmLabel: t.actions.delete,
      destructive: true,
    });
    if (!confirmed) return;
    await session.library.deletePlaylist(selectedDoc.id);
    await refresh(undefined);
  };

  const toPlayableList = (entries: readonly PlaylistItem[], startAt = 0) =>
    entries.slice(startAt).map((entry) => ({
      source: playlistItemToSource(entry),
      title: entry.title,
    }));

  return (
    <section data-slot="playlists-screen" className="flex min-h-0 flex-1 flex-col gap-5">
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

      <div className="grid min-h-0 flex-1 gap-5 grid-cols-[minmax(0,1fr)] lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-3.5">
          <form onSubmit={handleCreate} className="flex gap-2">
            <TextField
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder={t.playlists.createPlaceholder}
              aria-label={t.playlists.createPlaceholder}
              className="min-w-0 flex-1"
            />
            <Button type="submit" size="sm" variant="primary" className="shrink-0 gap-1">
              <PlusIcon className="size-4" />
              <span>{t.actions.create}</span>
            </Button>
          </form>

          {summaries.length === 0 ? (
            <EmptyState
              title={t.playlists.emptyListTitle}
              description={t.playlists.emptyListBody}
              className="py-10"
            />
          ) : (
            <ul className="max-h-52 lg:max-h-[60vh] space-y-1 overflow-y-auto overscroll-contain">
              {summaries.map((summary) => {
                const active = summary.id === selectedDoc?.id;
                return (
                  <li key={summary.id}>
                    <button
                      type="button"
                      onClick={() => void selectPlaylist(summary.id)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-start text-sm transition-colors",
                        "focus-visible:outline-2 focus-visible:outline-accent",
                        active
                          ? "bg-accent/15 font-medium text-accent"
                          : "text-text hover:bg-surface-elevated",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ListMusicIcon className="size-4 shrink-0" />
                        <span className="truncate">{summary.name}</span>
                      </span>
                      <span className="shrink-0 text-xs text-text-muted">{summary.entryCount}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <div className="flex min-w-0 flex-col rounded-2xl border border-border bg-surface p-4">
          {selectedDoc === undefined ? (
            <EmptyState
              title={t.playlists.emptyListTitle}
              description={t.playlists.emptyListBody}
              className="my-auto py-16"
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                <div className="min-w-0 basis-full lg:flex-1">
                  {renaming ? (
                    <form
                      onSubmit={handleRenameSubmit}
                      className="flex max-w-sm items-center gap-2"
                    >
                      <TextField
                        autoFocus
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                      />
                      <Button type="submit" size="sm" variant="primary">
                        {t.actions.save}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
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
                    onClick={() => void handleDelete()}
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
                    <li key={entry.id} className="flex items-center justify-between gap-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => onPlayEntries(toPlayableList(selectedDoc.entries, index))}
                        className="flex min-w-0 flex-1 items-center gap-3 text-start focus-visible:outline-2 focus-visible:outline-accent"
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
                          <span className="me-2 hidden sm:inline font-mono text-xs text-text-muted">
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
                              .then(() => refresh(selectedDoc.id));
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
                              .then(() => refresh(selectedDoc.id));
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
                              .then(() => refresh(selectedDoc.id));
                          }}
                          className="text-danger"
                        >
                          <TrashIcon className="size-4" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
