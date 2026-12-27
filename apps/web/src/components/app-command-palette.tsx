import { useEffect, useMemo, useState } from "react";

import { itemTitle, type LibraryItem, type PlaylistSummary } from "@luma/library-core";
import { CommandPalette, type CommandItem } from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

export interface AppCommandEntry {
  readonly item: CommandItem;
  readonly run: () => void;
}

export interface AppCommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleHelp: () => void;
  readonly entries: readonly AppCommandEntry[];
  readonly session?: LumaSession;
  readonly onOpenLibraryItem?: (item: LibraryItem) => void;
  readonly onOpenPlaylist?: (playlistId: string) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function AppCommandPalette({
  open,
  onOpenChange,
  onToggleHelp,
  entries,
  session,
  onOpenLibraryItem,
  onOpenPlaylist,
}: AppCommandPaletteProps) {
  const { t } = useI18n();
  const [libraryItems, setLibraryItems] = useState<readonly LibraryItem[]>([]);
  const [playlists, setPlaylists] = useState<readonly PlaylistSummary[]>([]);

  // Load recent library media & playlists only when the palette opens.
  useEffect(() => {
    if (!open || session === undefined) return;
    let cancelled = false;
    void Promise.all([
      session.library.items({ sort: "updated-desc", page: { limit: 40, offset: 0 } }),
      session.library.playlistSummaries(),
    ])
      .then(([page, nextPlaylists]) => {
        if (cancelled) return;
        setLibraryItems(page.items.filter((item) => item.missingAt === undefined));
        setPlaylists(nextPlaylists);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, session]);

  const { items, handlers } = useMemo(() => {
    const map = new Map<string, () => void>();
    const list: CommandItem[] = [];
    for (const entry of entries) {
      list.push(entry.item);
      map.set(entry.item.id, entry.run);
    }

    if (onOpenLibraryItem !== undefined) {
      for (const media of libraryItems) {
        const id = `library-item:${media.id}`;
        const label = itemTitle(media);
        list.push({
          id,
          label,
          group: t.commandPalette.groupLibrary,
          keywords: [
            media.kind,
            ...(media.metadata.artist ? [media.metadata.artist] : []),
            ...(media.metadata.album ? [media.metadata.album] : []),
          ],
        });
        map.set(id, () => onOpenLibraryItem(media));
      }
    }

    if (onOpenPlaylist !== undefined) {
      for (const playlist of playlists) {
        const id = `playlist:${playlist.id}`;
        list.push({
          id,
          label: playlist.name,
          group: t.commandPalette.groupPlaylists,
          keywords: [t.nav.playlists],
        });
        map.set(id, () => onOpenPlaylist(playlist.id));
      }
    }

    return { items: list, handlers: map };
  }, [
    entries,
    libraryItems,
    onOpenLibraryItem,
    onOpenPlaylist,
    playlists,
    t.commandPalette.groupLibrary,
    t.commandPalette.groupPlaylists,
    t.nav.playlists,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
        return;
      }

      if (
        event.key === "?" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isEditableElement(event.target) &&
        !document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"]',
        )
      ) {
        event.preventDefault();
        onToggleHelp();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange, onToggleHelp]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      items={items}
      title={t.actions.commandPalette}
      placeholder={t.commandPalette.placeholder}
      emptyMessage={t.commandPalette.empty}
      onSelect={(item) => {
        handlers.get(item.id)?.();
      }}
    />
  );
}
