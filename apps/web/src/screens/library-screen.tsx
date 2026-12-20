import { useState } from "react";

import type { LibraryItem, LibraryItemSort } from "@luma/library-core";
import { itemTitle } from "@luma/library-core";
import { libraryItemView, type LibraryItemView } from "@luma/media-ui";
import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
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
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@luma/ui";

import {
  FileVideoIcon,
  FilmIcon,
  FolderPlusIcon,
  GridIcon,
  HeartIcon,
  LinkIcon,
  MoreHorizontalIcon,
  MusicIcon,
  PlayCircleIcon,
  RefreshIcon,
  RowsIcon,
  TrashIcon,
} from "../components/icons";
import { LibraryPagination } from "../components/library-pagination";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { useLibrary } from "../lib/use-library";
import { useThumbnails } from "../lib/use-thumbnails";

export interface LibraryScreenProps {
  readonly session: LumaSession;
  readonly mode?: "all" | "continue" | "favourites";
  readonly onOpen: (card: LibraryItemView) => void;
  readonly onPlayNext?: (item: LibraryItem) => void;
  readonly onEnqueue?: (item: LibraryItem) => void;
  readonly onOpenFile: () => void;
  readonly onOpenUrl: () => void;
}

type KindFilter = "all" | "video" | "audio" | "favourites";

export function LibraryScreen(props: LibraryScreenProps) {
  return <LibraryView key={props.mode} {...props} />;
}

function LibraryView({
  session,
  mode = "all",
  onOpen,
  onPlayNext,
  onEnqueue,
  onOpenFile,
  onOpenUrl,
}: LibraryScreenProps) {
  const { t, locale } = useI18n();
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [folderId, setFolderId] = useState<string>("all");
  const [sort, setSort] = useState<LibraryItemSort | "last-played">(
    mode === "continue" ? "last-played" : "added-desc",
  );
  const [presentation, setPresentation] = useState<"grid" | "list">("grid");

  const effectiveKind =
    mode === "all" && (kindFilter === "video" || kindFilter === "audio") ? kindFilter : undefined;
  const effectiveFavourite =
    mode === "favourites" || (mode === "all" && kindFilter === "favourites");
  const effectiveFolder = folderId === "all" ? undefined : folderId;

  const {
    folders,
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
  });

  const thumbnails = useThumbnails(session, rawItems);
  const rawById = new Map(rawItems.map((item) => [item.id, item]));
  const displayedItems = mode === "continue" ? continueWatching : items;

  const heading =
    mode === "continue"
      ? t.continueScreen.title
      : mode === "favourites"
        ? t.favouritesScreen.title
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
    state.status !== "loading" &&
    !hasFiltersActive;

  const renderMenuItems = (
    card: LibraryItemView,
    MenuItem: typeof ContextMenuItem,
    MenuSeparator: typeof ContextMenuSeparator,
    MenuSub: typeof ContextMenuSub,
    MenuSubTrigger: typeof ContextMenuSubTrigger,
    MenuSubContent: typeof ContextMenuSubContent,
  ) => {
    const raw = rawById.get(card.id);
    const finished = watched.has(card.id);
    const canReveal = session.platform.capabilities.revealInFolder && raw?.source.kind === "file";

    return (
      <>
        <MenuItem onSelect={() => onOpen(card)}>
          {card.resume ? t.library.resume : t.library.play}
        </MenuItem>
        {raw !== undefined && onPlayNext !== undefined ? (
          <MenuItem onSelect={() => onPlayNext(raw)}>{t.library.playNext}</MenuItem>
        ) : null}
        {raw !== undefined && onEnqueue !== undefined ? (
          <MenuItem onSelect={() => onEnqueue(raw)}>{t.library.enqueue}</MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem onSelect={() => void toggleFavourite(card.id)}>
          {card.favourite ? t.library.removeFavourite : t.library.addFavourite}
        </MenuItem>
        <MenuItem
          onSelect={() => {
            void (finished ? markUnwatched(card.id) : markWatched(card.id));
          }}
        >
          {finished ? t.library.markUnwatched : t.library.markWatched}
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger>{t.library.addToPlaylist}</MenuSubTrigger>
          <MenuSubContent>
            {playlists.length === 0 ? (
              <MenuItem disabled>{t.library.noPlaylistsYet}</MenuItem>
            ) : (
              playlists.map((pl) => (
                <MenuItem
                  key={pl.id}
                  onSelect={() => {
                    void addItemToPlaylist(pl.id, card.id);
                  }}
                >
                  {pl.name}
                </MenuItem>
              ))
            )}
          </MenuSubContent>
        </MenuSub>
        {canReveal && raw?.source.kind === "file" ? (
          <>
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                if (raw.source.kind === "file") {
                  void session.platform.system.revealInFolder(raw.source.path);
                }
              }}
            >
              {t.library.revealInFolder}
            </MenuItem>
          </>
        ) : null}
        <MenuSeparator />
        <MenuItem onSelect={() => void forgetItem(card.id)}>{t.library.forgetItem}</MenuItem>
      </>
    );
  };

  const renderCard = (card: LibraryItemView, compactShelf = false) => {
    const thumbUrl = thumbnails.get(card.id) ?? card.artworkUrl;
    const isAudio = card.kind === "audio";

    return (
      <ContextMenu key={`${compactShelf ? "cw" : "lib"}-${card.id}`}>
        <ContextMenuTrigger asChild>
          <article
            className={cn(
              "group relative flex flex-col overflow-hidden rounded-xl border border-border bg-surface transition-colors",
              "hover:border-accent/40 hover:bg-surface-elevated",
              compactShelf ? "w-56 shrink-0" : "min-w-0",
            )}
          >
            <button
              type="button"
              onClick={() => onOpen(card)}
              aria-label={[card.title, card.subtitle, card.durationLabel]
                .filter(Boolean)
                .join(" · ")}
              className="flex flex-1 flex-col text-start outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <div className="relative aspect-video w-full overflow-hidden bg-background/80">
                {thumbUrl !== undefined ? (
                  <img
                    src={thumbUrl}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-(--motion-normal) group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-text-muted/60">
                    {isAudio ? <MusicIcon className="size-8" /> : <FilmIcon className="size-8" />}
                  </div>
                )}

                <span className="absolute bottom-2 end-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white">
                  {card.durationLabel}
                </span>

                {card.favourite ? (
                  <span
                    aria-label={t.library.filterFavourites}
                    className="absolute top-2 start-2 rounded-full bg-black/65 p-1 text-accent"
                  >
                    <HeartIcon filled className="size-3.5" />
                  </span>
                ) : null}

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

              <div className="flex min-w-0 flex-1 flex-col gap-1 p-3 pe-10">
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

            <div className="absolute top-2 end-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="secondary"
                    aria-label={`${card.title} actions`}
                    className="size-7 rounded-lg bg-black/65 text-white hover:bg-black/80"
                  >
                    <MoreHorizontalIcon className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {renderMenuItems(
                    card,
                    DropdownMenuItem,
                    DropdownMenuSeparator,
                    DropdownMenuSub,
                    DropdownMenuSubTrigger,
                    DropdownMenuSubContent,
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </article>
        </ContextMenuTrigger>

        <ContextMenuContent>
          {renderMenuItems(
            card,
            ContextMenuItem,
            ContextMenuSeparator,
            ContextMenuSub,
            ContextMenuSubTrigger,
            ContextMenuSubContent,
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <section data-slot="library-screen" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-xl font-semibold tracking-tight text-text">{heading}</h2>
          {subtitle === undefined ? null : <p className="text-sm text-text-muted">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {folders.length > 0 ? (
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="gap-1.5">
                  <FolderPlusIcon className="size-4" />
                  <span>
                    {t.library.manageFolders} ({folders.length})
                  </span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                    {t.library.manageFolders}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void rescan()}
                      disabled={scanning}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      <RefreshIcon className="size-3.5" />
                      <span>{t.library.rescanAll}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void addFolder()}
                      disabled={scanning || !session.platform.capabilities.directoryScanning}
                      className="h-7 px-2 text-xs"
                    >
                      {t.library.addFolder}
                    </Button>
                  </div>
                </div>
                <ul className="space-y-1.5">
                  {folders.map((folder) => (
                    <li
                      key={folder.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-1.5 text-sm"
                    >
                      <span className="min-w-0 truncate">{folder.name}</span>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`${t.library.removeFolder}: ${folder.name}`}
                        disabled={scanning}
                        onClick={() => {
                          if (folder.id === folderId || folders.length <= 2) setFolderId("all");
                          setOffset(0);
                          void removeFolder(folder.id);
                        }}
                        className="size-7 text-danger"
                      >
                        <TrashIcon className="size-3.5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          ) : null}

          {mode === "all" && folders.length > 0 ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={scanning || !session.platform.capabilities.directoryScanning}
              onClick={() => void addFolder()}
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-4" />
              <span>{t.library.addFolder}</span>
            </Button>
          ) : null}
        </div>
      </div>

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
            {continueWatching.map((entry) => renderCard(entry, true))}
          </div>
        </section>
      ) : null}

      {!isCleanEmptyLibrary ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-surface/70 p-2.5">
          <div className="min-w-52 flex-1">
            <SearchField
              value={search}
              onValueChange={(next) => {
                setOffset(0);
                setSearch(next);
              }}
              placeholder={t.library.searchPlaceholder}
              aria-label={t.library.searchPlaceholder}
            />
          </div>

          {mode === "all" ? (
            <div className="flex flex-wrap items-center gap-1">
              {(["all", "video", "audio", "favourites"] as const).map((filter) => {
                const active = kindFilter === filter;
                const label =
                  filter === "all"
                    ? t.library.filterAll
                    : filter === "video"
                      ? t.library.filterVideo
                      : filter === "audio"
                        ? t.library.filterAudio
                        : t.library.filterFavourites;
                return (
                  <Button
                    key={filter}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => {
                      setOffset(0);
                      setKindFilter(filter);
                    }}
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
                onValueChange={(next) => {
                  setOffset(0);
                  setFolderId(next);
                }}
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
              onValueChange={(next) => {
                setOffset(0);
                setSort(next as typeof sort);
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={t.library.sortTitle}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="added-desc">{t.library.sortAdded}</SelectItem>
                {mode === "continue" && (
                  <SelectItem value="last-played">{t.library.sortRecent}</SelectItem>
                )}
                <SelectItem value="updated-desc">
                  {locale === "zh-CN" ? "最近更新" : "Recently updated"}
                </SelectItem>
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
                onClick={() => setPresentation("grid")}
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
                onClick={() => setPresentation("list")}
                className="size-7"
              >
                <RowsIcon className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <LibraryPagination offset={offset} total={total} onChange={setOffset} />
      {state.status === "loading" ? (
        <div
          role="status"
          aria-label={t.library.title}
          className="h-36 animate-pulse rounded-2xl bg-surface"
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
        <section className="relative isolate flex min-h-[22rem] items-center overflow-hidden rounded-3xl bg-linear-to-br from-[#201932] via-[#302159] to-[#7146c4] p-6 text-white sm:min-h-[26rem] sm:p-12">
          <svg
            aria-hidden="true"
            viewBox="0 0 400 400"
            className="pointer-events-none absolute -right-28 -top-20 -z-10 w-80 opacity-30 sm:-right-10 sm:top-1/2 sm:w-1/2 sm:-translate-y-1/2 sm:opacity-100"
          >
            {Array.from({ length: 24 }, (_, i) => (
              <circle
                key={i}
                cx="200"
                cy="200"
                r={76 + i * 5}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.42 - i * 0.015}
              />
            ))}
            <circle cx="200" cy="200" r="69" fill="white" fillOpacity=".14" />
            <path
              d="M184 171Q180 169 180 175V225Q180 231 184 229L229 204Q236 200 229 196Z"
              fill="white"
            />
          </svg>
          <div className="w-full sm:max-w-[58%]">
            <MusicIcon className="mb-6 size-8 text-violet-200" />
            <h3 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              {t.library.emptyTitle}
            </h3>
            <p className="mt-3 max-w-md text-sm leading-6 text-violet-100">
              {session.platform.capabilities.directoryScanning
                ? t.library.emptyBody
                : t.library.emptyBrowserHint}
            </p>
            <div className="mt-7 flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={onOpenFile}
                className="gap-2 rounded-full bg-white text-[#302159] hover:bg-violet-100"
              >
                <FileVideoIcon className="size-4" />
                {t.actions.openFile}
              </Button>
              {session.platform.capabilities.directoryScanning && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void addFolder()}
                  className="gap-2 rounded-full bg-white/15 text-white hover:bg-white/25 hover:text-white"
                >
                  <FolderPlusIcon className="size-4" />
                  {t.library.addFolder}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                onClick={onOpenUrl}
                className="gap-2 rounded-full text-white hover:bg-white/15 hover:text-white"
              >
                <LinkIcon className="size-4" />
                {t.actions.openUrl}
              </Button>
            </div>
            <p className="mt-5 hidden text-xs text-violet-200 sm:block">{t.library.dropHint}</p>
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
                  : mode === "all"
                    ? t.library.noMatchesTitle
                    : t.favouritesScreen.emptyTitle
            }
            description={
              hasFiltersActive
                ? t.library.noMatchesBody
                : mode === "continue"
                  ? t.continueScreen.emptyBody
                  : mode === "all"
                    ? t.library.noMatchesBody
                    : t.favouritesScreen.emptyBody
            }
          />
        </div>
      ) : presentation === "grid" ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
          {displayedItems.map((card) => renderCard(card))}
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {displayedItems.map((card) => {
            const raw = rawById.get(card.id);
            const rawTitle = raw ? itemTitle(raw) : card.title;
            return (
              <div
                key={card.id}
                className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-surface-elevated"
              >
                <button
                  type="button"
                  onClick={() => onOpen(card)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-start focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-text-muted">
                    {card.kind === "audio" ? (
                      <MusicIcon className="size-4" />
                    ) : (
                      <FilmIcon className="size-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text">{rawTitle}</span>
                    <span className="block truncate text-xs text-text-muted">
                      {card.metaLabel ?? card.subtitle ?? card.durationLabel}
                    </span>
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-xs text-text-muted">{card.durationLabel}</span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={card.favourite ? t.library.removeFavourite : t.library.addFavourite}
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
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
