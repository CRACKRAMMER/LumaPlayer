import { useEffect, useMemo, useRef, useState } from "react";

import type { LibraryFolder, LibraryItem, LibraryItemSort } from "@luma/library-core";
import { itemTitle } from "@luma/library-core";
import type { LibraryItemView } from "@luma/media-ui";
import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  EmptyState,
  SearchField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useToast,
} from "@luma/ui";

import { ConfirmDialog } from "../components/confirm-dialog";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  FileVideoIcon,
  FolderPlusIcon,
  GridIcon,
  HeartIcon,
  LinkIcon,
  MoreHorizontalIcon,
  MusicIcon,
  PlayCircleIcon,
  RefreshIcon,
  RowsIcon,
} from "../components/icons";
import { LibraryPagination } from "../components/library-pagination";
import { MediaThumbnail } from "../components/media-thumbnail";
import { useI18n } from "../lib/i18n";
import {
  loadLibraryViewPreferences,
  saveLibraryViewPreferences,
} from "../lib/playback-preferences";
import type { LumaSession } from "../lib/session";
import { useLibrary } from "../lib/use-library";
import { useThumbnails } from "../lib/use-thumbnails";

export type LibraryKindFilter = "all" | "video" | "audio" | "image" | "favourites";

export interface LibraryViewPreferences {
  readonly search: string;
  readonly kindFilter: LibraryKindFilter;
  readonly folderId: string;
  readonly sort: LibraryItemSort | "last-played";
  readonly presentation: "grid" | "list";
  readonly offset: number;
}

export function defaultLibraryPreferences(
  mode: "all" | "continue" | "favourites",
): LibraryViewPreferences {
  const saved = mode === "all" ? loadLibraryViewPreferences() : undefined;
  return {
    search: "",
    kindFilter: "all",
    folderId: "all",
    sort: mode === "continue" ? "last-played" : (saved?.sort ?? "added-desc"),
    presentation: saved?.viewMode ?? "grid",
    offset: 0,
  };
}

export interface LibraryScreenProps {
  readonly session: LumaSession;
  readonly mode?: "all" | "continue" | "favourites";
  readonly preferences?: LibraryViewPreferences;
  readonly onPreferencesChange?: (next: LibraryViewPreferences) => void;
  readonly foldersRevision?: number;
  readonly onFoldersChanged?: () => void;
  readonly onOpen: (card: LibraryItemView) => void;
  readonly onPlayNext?: (item: LibraryItem) => void;
  readonly onEnqueue?: (item: LibraryItem) => void;
  readonly onOpenFile: () => void;
  readonly onOpenUrl: () => void;
}

export function LibraryScreen(props: LibraryScreenProps) {
  return <LibraryView key={props.mode ?? "all"} {...props} />;
}

function LibraryView({
  session,
  mode = "all",
  preferences,
  onPreferencesChange,
  foldersRevision = 0,
  onFoldersChanged,
  onOpen,
  onPlayNext,
  onEnqueue,
  onOpenFile,
  onOpenUrl,
}: LibraryScreenProps) {
  const { t, locale } = useI18n();
  const { toast } = useToast();

  const [localPrefs, setLocalPrefs] = useState<LibraryViewPreferences>(() =>
    defaultLibraryPreferences(mode),
  );
  const prefs = preferences ?? localPrefs;
  const updatePrefs = (patch: Partial<LibraryViewPreferences>): void => {
    const next = { ...prefs, ...patch };
    if (onPreferencesChange !== undefined) onPreferencesChange(next);
    else setLocalPrefs(next);
    if (
      mode === "all" &&
      session.platform.kind !== "memory" &&
      (patch.presentation !== undefined || patch.sort !== undefined)
    ) {
      saveLibraryViewPreferences({
        viewMode: next.presentation,
        sort: next.sort === "last-played" ? "added-desc" : next.sort,
      });
    }
  };

  const { search, kindFilter, folderId, sort, presentation, offset } = prefs;
  const [searchDraft, setSearchDraft] = useState(search);
  const [prevSearchProp, setPrevSearchProp] = useState(search);
  const [folderToRemove, setFolderToRemove] = useState<LibraryFolder | undefined>(undefined);
  const [openMenuCardId, setOpenMenuCardId] = useState<string | null>(null);
  const itemContainerRef = useRef<HTMLDivElement>(null);

  // Sync external search resets (e.g. Clear filters) without calling setState in an effect.
  if (search !== prevSearchProp) {
    setPrevSearchProp(search);
    setSearchDraft(search);
  }

  // 150ms debounced search query so typing never spams IndexedDB queries.
  useEffect(() => {
    if (searchDraft === search) return;
    const handle = window.setTimeout(() => {
      updatePrefs({ search: searchDraft, offset: 0 });
    }, 150);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  const effectiveKind =
    mode === "all" && (kindFilter === "video" || kindFilter === "audio" || kindFilter === "image")
      ? kindFilter
      : undefined;
  const effectiveFavourite =
    mode === "favourites" || (mode === "all" && kindFilter === "favourites");
  const effectiveFolder = folderId === "all" ? undefined : folderId;

  const {
    folders,
    folderAccess,
    items,
    rawItems,
    continueWatching,
    total,
    watched,
    playlists,
    state,
    scanning,
    scanError,
    reload,
    addFolder,
    removeFolder,
    requestFolderPermission,
    rescan,
    toggleFavourite,
    markWatched,
    markUnwatched,
    forgetItem,
    addItemToPlaylist,
  } = useLibrary(session, {
    search,
    ...(effectiveKind === undefined ? {} : { kind: effectiveKind }),
    favouriteOnly: effectiveFavourite,
    ...(effectiveFolder === undefined ? {} : { folderId: effectiveFolder }),
    ...(sort === "last-played" ? {} : { sort }),
    offset,
    continueOnly: mode === "continue",
    formatResumeLabel: t.player.resumeFrom,
    untitledLabel: t.common.untitled,
  });

  // Reload whenever folders are added/removed/rescanned from the sidebar.
  const prevRevision = useRef(foldersRevision);
  useEffect(() => {
    if (foldersRevision !== prevRevision.current) {
      prevRevision.current = foldersRevision;
      void reload();
    }
  }, [foldersRevision, reload]);

  const thumbnails = useThumbnails(session, rawItems);
  const rawById = useMemo(() => new Map(rawItems.map((item) => [item.id, item])), [rawItems]);
  const displayedItems = mode === "continue" ? continueWatching : items;

  const activeFolderObj = useMemo(
    () => (folderId === "all" ? undefined : folders.find((f) => f.id === folderId)),
    [folderId, folders],
  );

  const foldersNeedingPermission = folders.filter(
    (folder) => folderAccess.get(folder.id) === "prompt",
  );
  const foldersUnavailable = folders.filter((folder) => {
    const access = folderAccess.get(folder.id);
    return access === "missing" || access === "denied";
  });

  const heading =
    mode === "continue"
      ? t.continueScreen.title
      : mode === "favourites"
        ? t.favouritesScreen.title
        : activeFolderObj !== undefined
          ? activeFolderObj.name
          : t.library.title;

  const subtitle =
    mode === "continue"
      ? t.continueScreen.subtitle
      : mode === "favourites"
        ? t.favouritesScreen.subtitle
        : undefined;

  const hasFiltersActive = search.trim() !== "" || kindFilter !== "all" || folderId !== "all";
  const isCleanEmptyLibrary =
    mode === "all" &&
    folders.length === 0 &&
    displayedItems.length === 0 &&
    continueWatching.length === 0 &&
    state.status !== "loading" &&
    !hasFiltersActive;

  const handleAddFolder = async (): Promise<void> => {
    const created = await addFolder();
    if (created !== undefined) {
      onFoldersChanged?.();
    }
  };

  const handleForgetItem = async (card: LibraryItemView, indexInList: number): Promise<void> => {
    try {
      await forgetItem(card.id);
      toast({
        title: t.library.itemRemovedNotice(card.title),
        variant: "info",
      });
      requestAnimationFrame(() => {
        const buttons =
          itemContainerRef.current?.querySelectorAll<HTMLButtonElement>(
            '[data-slot="library-item-open"]',
          );
        if (!buttons || buttons.length === 0) return;
        const target = buttons[Math.min(indexInList, buttons.length - 1)];
        target?.focus();
      });
    } catch {
      toast({
        title: locale === "zh-CN" ? "移除项目失败" : "Could not remove item",
        variant: "danger",
      });
    }
  };

  const renderDropdownMenuItems = (card: LibraryItemView, indexInList: number) => {
    const raw = rawById.get(card.id);
    const finished = watched.has(card.id);
    const canReveal = session.platform.capabilities.revealInFolder && raw?.source.kind === "file";

    return (
      <>
        <DropdownMenuItem onSelect={() => onOpen(card)}>
          {card.resume ? t.library.resume : t.library.play}
        </DropdownMenuItem>
        {raw !== undefined && onPlayNext !== undefined ? (
          <DropdownMenuItem
            onSelect={() => {
              onPlayNext(raw);
              toast({ title: t.library.addedToQueueNotice(card.title), variant: "info" });
            }}
          >
            {t.library.playNext}
          </DropdownMenuItem>
        ) : null}
        {raw !== undefined && onEnqueue !== undefined ? (
          <DropdownMenuItem
            onSelect={() => {
              onEnqueue(raw);
              toast({ title: t.library.addedToQueueNotice(card.title), variant: "info" });
            }}
          >
            {t.library.enqueue}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void toggleFavourite(card.id)}>
          {card.favourite ? t.library.removeFavourite : t.library.addFavourite}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void (finished ? markUnwatched(card.id) : markWatched(card.id));
          }}
        >
          {finished ? t.library.markUnwatched : t.library.markWatched}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{t.library.addToPlaylist}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {playlists.length === 0 ? (
              <DropdownMenuItem disabled>{t.library.noPlaylistsYet}</DropdownMenuItem>
            ) : (
              playlists.map((pl) => (
                <DropdownMenuItem
                  key={pl.id}
                  onSelect={() => {
                    void addItemToPlaylist(pl.id, card.id).then((added) => {
                      if (added) {
                        toast({
                          title: t.library.addedToPlaylistNotice(pl.name),
                          variant: "success",
                        });
                      }
                    });
                  }}
                >
                  {pl.name}
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {canReveal && raw?.source.kind === "file" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                if (raw.source.kind === "file") {
                  void session.platform.system.revealInFolder(raw.source.path).catch(() => {});
                }
              }}
            >
              {t.library.revealInFolder}
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void handleForgetItem(card, indexInList)}>
          {t.library.forgetItem}
        </DropdownMenuItem>
      </>
    );
  };

  const renderContextMenuItems = (card: LibraryItemView, indexInList: number) => {
    const raw = rawById.get(card.id);
    const finished = watched.has(card.id);
    const canReveal = session.platform.capabilities.revealInFolder && raw?.source.kind === "file";

    return (
      <>
        <ContextMenuItem onSelect={() => onOpen(card)}>
          {card.resume ? t.library.resume : t.library.play}
        </ContextMenuItem>
        {raw !== undefined && onPlayNext !== undefined ? (
          <ContextMenuItem
            onSelect={() => {
              onPlayNext(raw);
              toast({ title: t.library.addedToQueueNotice(card.title), variant: "info" });
            }}
          >
            {t.library.playNext}
          </ContextMenuItem>
        ) : null}
        {raw !== undefined && onEnqueue !== undefined ? (
          <ContextMenuItem
            onSelect={() => {
              onEnqueue(raw);
              toast({ title: t.library.addedToQueueNotice(card.title), variant: "info" });
            }}
          >
            {t.library.enqueue}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void toggleFavourite(card.id)}>
          {card.favourite ? t.library.removeFavourite : t.library.addFavourite}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void (finished ? markUnwatched(card.id) : markWatched(card.id));
          }}
        >
          {finished ? t.library.markUnwatched : t.library.markWatched}
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>{t.library.addToPlaylist}</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {playlists.length === 0 ? (
              <ContextMenuItem disabled>{t.library.noPlaylistsYet}</ContextMenuItem>
            ) : (
              playlists.map((pl) => (
                <ContextMenuItem
                  key={pl.id}
                  onSelect={() => {
                    void addItemToPlaylist(pl.id, card.id).then((added) => {
                      if (added) {
                        toast({
                          title: t.library.addedToPlaylistNotice(pl.name),
                          variant: "success",
                        });
                      }
                    });
                  }}
                >
                  {pl.name}
                </ContextMenuItem>
              ))
            )}
          </ContextMenuSubContent>
        </ContextMenuSub>
        {canReveal && raw?.source.kind === "file" ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => {
                if (raw.source.kind === "file") {
                  void session.platform.system.revealInFolder(raw.source.path).catch(() => {});
                }
              }}
            >
              {t.library.revealInFolder}
            </ContextMenuItem>
          </>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void handleForgetItem(card, indexInList)}>
          {t.library.forgetItem}
        </ContextMenuItem>
      </>
    );
  };

  const renderCard = (card: LibraryItemView, indexInList: number, compactShelf = false) => {
    const raw = rawById.get(card.id);
    const thumbUrl = thumbnails.get(card.id) ?? card.artworkUrl;
    const isAudio = card.kind === "audio";
    const isImage = card.kind === "image";
    const isWatched = watched.has(card.id) && card.resume === undefined;
    const isMissing = raw?.missingAt !== undefined;
    const menuKey = `${compactShelf ? "cw" : "lib"}-${card.id}`;
    const isMenuOpen = openMenuCardId === menuKey;

    return (
      <ContextMenu key={menuKey}>
        <ContextMenuTrigger asChild>
          <article
            className={cn(
              "luma-cv-card group relative flex flex-col overflow-hidden rounded-xl border border-border bg-surface transition-colors duration-(--motion-fast)",
              "hover:border-accent/40 hover:bg-surface-elevated",
              compactShelf ? "w-56 shrink-0" : "min-w-0",
              isMissing && "opacity-75",
            )}
          >
        <button
          type="button"
          data-slot="library-item-open"
          onClick={() => onOpen(card)}
          aria-label={[card.title, card.subtitle, card.durationLabel].filter(Boolean).join(" · ")}
          className="flex flex-1 flex-col text-start outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-background/80">
            {isAudio && thumbUrl !== undefined ? (
              <div className="flex size-full items-center justify-center bg-gradient-to-br from-surface-elevated via-surface to-background p-2">
                <img
                  src={thumbUrl}
                  alt=""
                  loading="lazy"
                  className="aspect-square h-full rounded-lg object-cover shadow-md transition-transform duration-(--motion-normal) group-hover:scale-[1.03]"
                />
              </div>
            ) : (
              <MediaThumbnail
                src={thumbUrl}
                isAudio={isAudio}
                isImage={isImage}
                className="transition-transform duration-(--motion-normal) group-hover:scale-[1.02]"
              />
            )}

            <span className="absolute bottom-2 end-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-xs">
              {isImage ? t.player.imageMode : card.durationLabel}
            </span>

            <div className="absolute start-2 top-2 flex items-center gap-1">
              {card.favourite ? (
                <span
                  aria-label={t.library.filterFavourites}
                  className="rounded-full bg-black/65 p-1 text-accent backdrop-blur-xs"
                >
                  <HeartIcon filled className="size-3.5" />
                </span>
              ) : null}
              {isWatched ? (
                <span className="inline-flex items-center gap-1 rounded-pill bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-success backdrop-blur-xs">
                  <CheckCircleIcon className="size-3" />
                  <span>{t.library.watchedBadge}</span>
                </span>
              ) : null}
              {isMissing ? (
                <span className="inline-flex items-center gap-1 rounded-pill bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-warning backdrop-blur-xs">
                  <AlertTriangleIcon className="size-3" />
                  <span>{t.library.missingBadge}</span>
                </span>
              ) : null}
            </div>

            {card.resume !== undefined ? (
              <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                <div
                  className="h-full bg-accent"
                  style={{
                    width: `${Math.min(100, Math.max(4, Math.round(card.resume.fraction * 100)))}%`,
                  }}
                />
              </div>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
            <span className="truncate text-sm font-medium text-text">{card.title}</span>
            {card.subtitle !== undefined ? (
              <span className="truncate text-xs text-text-muted">{card.subtitle}</span>
            ) : card.metaLabel !== undefined ? (
              <span className="truncate text-xs text-text-muted">{card.metaLabel}</span>
            ) : null}
            {card.resumeLabel !== undefined ? (
              <span className="mt-auto pt-1 text-xs font-medium text-accent">
                {card.resumeLabel}
              </span>
            ) : null}
          </div>
        </button>

        <div
          className={cn(
            "absolute end-2 top-2 transition-opacity duration-(--motion-fast)",
            isMenuOpen
              ? "opacity-100"
              : "opacity-0 focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          <DropdownMenu
            modal={false}
            open={isMenuOpen}
            onOpenChange={(open) => setOpenMenuCardId(open ? menuKey : null)}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="secondary"
                aria-label={`${card.title} ${locale === "zh-CN" ? "操作" : "actions"}`}
                className="size-8 rounded-lg border-white/15 bg-black/65 text-white backdrop-blur-xs hover:bg-black/85 hover:text-white"
              >
                <MoreHorizontalIcon className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            {isMenuOpen ? (
              <DropdownMenuContent align="end">
                {renderDropdownMenuItems(card, indexInList)}
              </DropdownMenuContent>
            ) : null}
          </DropdownMenu>
        </div>
          </article>
        </ContextMenuTrigger>
        <ContextMenuContent>{renderContextMenuItems(card, indexInList)}</ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section data-slot="library-screen" className="flex min-h-full flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-xl font-semibold tracking-tight text-text">{heading}</h2>
            {activeFolderObj !== undefined ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => updatePrefs({ folderId: "all", offset: 0 })}
                className="h-7 px-2 text-xs text-text-muted"
              >
                {t.library.allFolders}
              </Button>
            ) : null}
          </div>
          {subtitle === undefined ? null : <p className="text-sm text-text-muted">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {folders.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={scanning}
              onClick={() => void rescan(effectiveFolder)}
              className="gap-1.5"
            >
              <RefreshIcon className={cn("size-4", scanning && "animate-spin")} />
              <span>{t.library.rescanAll}</span>
            </Button>
          ) : null}
          {mode === "all" && folders.length > 0 ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={scanning || !session.platform.capabilities.directoryScanning}
              onClick={() => void handleAddFolder()}
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-4" />
              <span>{t.library.addFolder}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {foldersNeedingPermission.length > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-2.5 text-sm text-text"
        >
          <span>{t.library.folderNeedsPermission}</span>
          <div className="flex flex-wrap gap-1.5">
            {foldersNeedingPermission.map((folder) => (
              <Button
                key={folder.id}
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  void requestFolderPermission(folder.id).then((granted) => {
                    onFoldersChanged?.();
                    toast({
                      title: granted ? t.player.folderAccessGranted : t.player.folderAccessDenied,
                      variant: granted ? "success" : "warning",
                    });
                  });
                }}
              >
                {t.library.grantAccess} · {folder.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {foldersUnavailable.length > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-2.5 text-sm text-text"
        >
          <span className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 shrink-0 text-danger" />
            <span>
              {t.library.folderUnavailable}: {foldersUnavailable.map((f) => f.name).join(", ")}
            </span>
          </span>
          <div className="flex flex-wrap gap-1.5">
            {foldersUnavailable.map((folder) => (
              <Button
                key={folder.id}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setFolderToRemove(folder)}
                className="text-danger"
              >
                {t.actions.remove} · {folder.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {scanning ? (
        <div
          role="status"
          className="rounded-xl border border-accent/30 bg-accent/10 px-4 py-2.5 text-sm text-text"
        >
          {t.library.scanning}
        </div>
      ) : null}

      {scanError !== undefined ? (
        <div
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-2.5 text-sm text-danger"
        >
          {scanError}
        </div>
      ) : null}

      {mode === "all" && continueWatching.length > 0 && !hasFiltersActive && offset === 0 ? (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-text">{t.library.continueWatchingHeading}</h3>
            <span className="text-xs text-text-muted">
              {t.common.itemsCount(continueWatching.length)}
            </span>
          </div>
          <div className="flex gap-3 overflow-x-auto overscroll-x-contain pb-2">
            {continueWatching.map((entry, idx) => renderCard(entry, idx, true))}
          </div>
        </section>
      ) : null}

      {!isCleanEmptyLibrary ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-surface/80 p-2.5">
          <div className="min-w-52 flex-1">
            <SearchField
              value={searchDraft}
              onValueChange={setSearchDraft}
              placeholder={t.library.searchPlaceholder}
              aria-label={t.library.searchPlaceholder}
            />
          </div>

          {mode === "all" ? (
            <div className="flex flex-wrap items-center gap-1">
              {(["all", "video", "audio", "image", "favourites"] as const).map((filter) => {
                const active = kindFilter === filter;
                const label =
                  filter === "all"
                    ? t.library.filterAll
                    : filter === "video"
                      ? t.library.filterVideo
                      : filter === "audio"
                        ? t.library.filterAudio
                        : filter === "image"
                          ? t.library.filterImage
                          : t.library.filterFavourites;
                return (
                  <Button
                    key={filter}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => updatePrefs({ kindFilter: filter, offset: 0 })}
                    className="h-8 px-2.5 text-xs"
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {mode === "all" && folders.length > 1 ? (
              <Select
                value={folderId}
                onValueChange={(next) => updatePrefs({ folderId: next, offset: 0 })}
              >
                <SelectTrigger size="sm" className="w-36" aria-label={t.library.allFolders}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t.library.allFolders}</SelectItem>
                  {folders.map((folder) => (
                    <SelectItem key={folder.id} value={folder.id}>
                      {folder.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            <Select
              value={sort}
              onValueChange={(next) => updatePrefs({ sort: next as typeof sort, offset: 0 })}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={t.library.sortTitle}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="added-desc">{t.library.sortAdded}</SelectItem>
                {mode === "continue" && (
                  <SelectItem value="last-played">{t.library.sortRecent}</SelectItem>
                )}
                <SelectItem value="updated-desc">{t.library.sortUpdated}</SelectItem>
                <SelectItem value="title-asc">{t.library.sortTitle}</SelectItem>
                <SelectItem value="duration-desc">{t.library.sortDuration}</SelectItem>
              </SelectContent>
            </Select>

            <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
              <Button
                type="button"
                size="icon-sm"
                variant={presentation === "grid" ? "secondary" : "ghost"}
                aria-label={t.library.viewGrid}
                aria-pressed={presentation === "grid"}
                onClick={() => updatePrefs({ presentation: "grid" })}
                className="size-7"
              >
                <GridIcon className="size-4" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant={presentation === "list" ? "secondary" : "ghost"}
                aria-label={t.library.viewList}
                aria-pressed={presentation === "list"}
                onClick={() => updatePrefs({ presentation: "list" })}
                className="size-7"
              >
                <RowsIcon className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <LibraryPagination
        offset={offset}
        total={total}
        onChange={(nextOffset) => updatePrefs({ offset: nextOffset })}
      />

      {state.status === "loading" ? (
        <div
          role="status"
          aria-label={t.library.title}
          className="h-36 animate-pulse rounded-2xl bg-surface motion-reduce:animate-none"
        />
      ) : state.status === "error" ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger"
        >
          <span>{state.message}</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
            {t.library.rescanAll}
          </Button>
        </div>
      ) : isCleanEmptyLibrary ? (
        <section className="relative isolate flex min-h-[21rem] items-center overflow-hidden rounded-3xl border border-border bg-gradient-to-br from-surface via-surface-elevated to-accent/15 p-6 text-text shadow-sm sm:min-h-[25rem] sm:p-12">
          <svg
            aria-hidden="true"
            viewBox="0 0 400 400"
            className="pointer-events-none absolute -right-28 -top-20 -z-10 w-80 text-accent opacity-20 sm:-right-10 sm:top-1/2 sm:w-1/2 sm:-translate-y-1/2 sm:opacity-30"
          >
            {Array.from({ length: 20 }, (_, i) => (
              <circle
                key={i}
                cx="200"
                cy="200"
                r={76 + i * 6}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.5 - i * 0.02}
              />
            ))}
            <circle cx="200" cy="200" r="64" fill="currentColor" fillOpacity=".15" />
            <path
              d="M184 171Q180 169 180 175V225Q180 231 184 229L229 204Q236 200 229 196Z"
              fill="currentColor"
            />
          </svg>
          <div className="w-full sm:max-w-[60%]">
            <div className="mb-5 inline-flex size-11 items-center justify-center rounded-2xl border border-border bg-surface text-accent shadow-xs">
              <MusicIcon className="size-5" />
            </div>
            <h3 className="text-2xl font-semibold tracking-tight text-text sm:text-3xl">
              {t.library.emptyTitle}
            </h3>
            <p className="mt-3 max-w-md text-sm leading-6 text-text-muted">
              {session.platform.capabilities.directoryScanning
                ? t.library.emptyBody
                : t.library.emptyBrowserHint}
            </p>
            <div className="mt-7 flex flex-wrap gap-2.5">
              <Button type="button" variant="primary" onClick={onOpenFile} className="gap-2 rounded-full px-5">
                <FileVideoIcon className="size-4" />
                {t.actions.openFile}
              </Button>
              {session.platform.capabilities.directoryScanning && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleAddFolder()}
                  className="gap-2 rounded-full px-4"
                >
                  <FolderPlusIcon className="size-4" />
                  {t.library.addFolder}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                onClick={onOpenUrl}
                className="gap-2 rounded-full px-4"
              >
                <LinkIcon className="size-4" />
                {t.actions.openUrl}
              </Button>
            </div>
            <p className="mt-5 hidden text-xs text-text-subtle sm:block">{t.library.dropHint}</p>
          </div>
        </section>
      ) : displayedItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface/50 px-6 py-12">
          <EmptyState
            title={
              hasFiltersActive
                ? t.library.noMatchesTitle
                : mode === "continue"
                  ? t.continueScreen.emptyTitle
                  : mode === "favourites"
                    ? t.favouritesScreen.emptyTitle
                    : t.library.emptyFolderTitle
            }
            description={
              hasFiltersActive
                ? t.library.noMatchesBody
                : mode === "continue"
                  ? t.continueScreen.emptyBody
                  : mode === "favourites"
                    ? t.favouritesScreen.emptyBody
                    : t.library.emptyFolderBody
            }
            action={
              hasFiltersActive ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    updatePrefs({ search: "", kindFilter: "all", folderId: "all", offset: 0 })
                  }
                >
                  {t.library.clearFilters}
                </Button>
              ) : mode === "all" && folders.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={scanning}
                  onClick={() => void rescan(effectiveFolder)}
                >
                  {t.library.rescanAll}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : presentation === "grid" ? (
        <div
          ref={itemContainerRef}
          className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4"
        >
          {displayedItems.map((card, index) => renderCard(card, index))}
        </div>
      ) : (
        <div
          ref={itemContainerRef}
          className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface"
        >
          {displayedItems.map((card, index) => {
            const raw = rawById.get(card.id);
            const rawTitle = raw ? itemTitle(raw) : card.title;
            const thumbUrl = thumbnails.get(card.id) ?? card.artworkUrl;
            const isAudio = card.kind === "audio";
            const isImage = card.kind === "image";
            const isWatched = watched.has(card.id) && card.resume === undefined;
            const isMissing = raw?.missingAt !== undefined;
            const menuKey = `row-${card.id}`;
            const isMenuOpen = openMenuCardId === menuKey;

            return (
              <ContextMenu key={card.id}>
                <ContextMenuTrigger asChild>
                  <div
                    className={cn(
                      "luma-cv-row flex items-center justify-between gap-3 px-3 py-2.5 transition-colors duration-(--motion-fast) hover:bg-surface-elevated sm:px-4",
                      isMissing && "opacity-75",
                    )}
                  >
                <button
                  type="button"
                  data-slot="library-item-open"
                  onClick={() => onOpen(card)}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <span className="relative h-10 w-16 shrink-0 overflow-hidden rounded-lg bg-background">
                    <MediaThumbnail
                      src={thumbUrl}
                      isAudio={isAudio}
                      isImage={isImage}
                      iconClassName="size-4"
                    />
                    {card.resume !== undefined ? (
                      <span className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                        <span
                          className="block h-full bg-accent"
                          style={{
                            width: `${Math.min(100, Math.max(4, Math.round(card.resume.fraction * 100)))}%`,
                          }}
                        />
                      </span>
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-text">{rawTitle}</span>
                      {isWatched ? (
                        <span className="shrink-0 rounded-pill bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success">
                          {t.library.watchedBadge}
                        </span>
                      ) : null}
                      {isMissing ? (
                        <span className="shrink-0 rounded-pill bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
                          {t.library.missingBadge}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                      <span className="truncate">
                        {card.metaLabel ?? card.subtitle ?? card.durationLabel}
                      </span>
                      {card.resumeLabel !== undefined ? (
                        <span className="font-medium text-accent">{card.resumeLabel}</span>
                      ) : null}
                    </span>
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  <span className="hidden font-mono text-xs text-text-muted sm:inline">
                    {isImage ? t.player.imageMode : card.durationLabel}
                  </span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={
                      card.favourite ? t.library.removeFavourite : t.library.addFavourite
                    }
                    onClick={() => void toggleFavourite(card.id)}
                    className={card.favourite ? "text-accent" : "text-text-muted"}
                  >
                    <HeartIcon filled={card.favourite} className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.library.play}
                    onClick={() => onOpen(card)}
                  >
                    <PlayCircleIcon className="size-4" />
                  </Button>
                  <DropdownMenu
                    modal={false}
                    open={isMenuOpen}
                    onOpenChange={(open) => setOpenMenuCardId(open ? menuKey : null)}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`${rawTitle} ${locale === "zh-CN" ? "操作" : "actions"}`}
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    {isMenuOpen ? (
                      <DropdownMenuContent align="end">
                        {renderDropdownMenuItems(card, index)}
                      </DropdownMenuContent>
                    ) : null}
                  </DropdownMenu>
                </div>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent>{renderContextMenuItems(card, index)}</ContextMenuContent>
              </ContextMenu>
            );
          })}
        </div>
      )}

      <LibraryPagination
        offset={offset}
        total={total}
        onChange={(nextOffset) => updatePrefs({ offset: nextOffset })}
      />

      {folderToRemove !== undefined ? (
        <ConfirmDialog
          open={folderToRemove !== undefined}
          onOpenChange={(open) => {
            if (!open) setFolderToRemove(undefined);
          }}
          title={t.library.removeFolder}
          description={t.library.removeFolderConfirm(folderToRemove.name)}
          confirmLabel={t.actions.remove}
          destructive
          onConfirm={async () => {
            const target = folderToRemove;
            setFolderToRemove(undefined);
            try {
              await removeFolder(target.id);
            } catch {
              toast({
                title: locale === "zh-CN" ? "移除文件夹失败" : "Could not remove folder",
                variant: "danger",
              });
              return;
            }
            if (target.id === folderId || folders.length <= 2) {
              updatePrefs({ folderId: "all", offset: 0 });
            } else {
              updatePrefs({ offset: 0 });
            }
            onFoldersChanged?.();
          }}
        />
      ) : null}
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onOpenFile}>{t.actions.openFile}</ContextMenuItem>
        <ContextMenuItem onSelect={onOpenUrl}>{t.actions.openUrl}</ContextMenuItem>
        {session.platform.capabilities.directoryScanning ? (
          <ContextMenuItem disabled={scanning} onSelect={() => void handleAddFolder()}>
            {t.library.addFolder}
          </ContextMenuItem>
        ) : null}
        {folders.length > 0 ? (
          <ContextMenuItem disabled={scanning} onSelect={() => void rescan(effectiveFolder)}>
            {t.library.rescanAll}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>{t.contextMenu.viewMode}</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup
              value={presentation}
              onValueChange={(next) => updatePrefs({ presentation: next as "grid" | "list" })}
            >
              <ContextMenuRadioItem value="grid">{t.library.viewGrid}</ContextMenuRadioItem>
              <ContextMenuRadioItem value="list">{t.library.viewList}</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>{t.contextMenu.sortBy}</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuRadioGroup
              value={sort}
              onValueChange={(next) => updatePrefs({ sort: next as typeof sort, offset: 0 })}
            >
              <ContextMenuRadioItem value="added-desc">{t.library.sortAdded}</ContextMenuRadioItem>
              {mode === "continue" ? (
                <ContextMenuRadioItem value="last-played">{t.library.sortRecent}</ContextMenuRadioItem>
              ) : null}
              <ContextMenuRadioItem value="updated-desc">{t.library.sortUpdated}</ContextMenuRadioItem>
              <ContextMenuRadioItem value="title-asc">{t.library.sortTitle}</ContextMenuRadioItem>
              <ContextMenuRadioItem value="duration-desc">{t.library.sortDuration}</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        {mode === "all" ? (
          <ContextMenuSub>
            <ContextMenuSubTrigger>{t.contextMenu.filterBy}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuRadioGroup
                value={kindFilter}
                onValueChange={(next) =>
                  updatePrefs({ kindFilter: next as LibraryKindFilter, offset: 0 })
                }
              >
                <ContextMenuRadioItem value="all">{t.library.filterAll}</ContextMenuRadioItem>
                <ContextMenuRadioItem value="video">{t.library.filterVideo}</ContextMenuRadioItem>
                <ContextMenuRadioItem value="audio">{t.library.filterAudio}</ContextMenuRadioItem>
                <ContextMenuRadioItem value="image">{t.library.filterImage}</ContextMenuRadioItem>
                <ContextMenuRadioItem value="favourites">
                  {t.library.filterFavourites}
                </ContextMenuRadioItem>
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : null}
        {hasFiltersActive ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() =>
                updatePrefs({ search: "", kindFilter: "all", folderId: "all", offset: 0 })
              }
            >
              {t.library.clearFilters}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
