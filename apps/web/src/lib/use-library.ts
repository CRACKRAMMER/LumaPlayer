import { useCallback, useEffect, useRef, useState } from "react";

import { resumeOffer } from "@luma/library-core";
import type {
  LibraryFolder,
  LibraryItem,
  LibraryItemKind,
  LibraryItemSort,
  PlaylistSummary,
} from "@luma/library-core";
import { libraryItemView, libraryState } from "@luma/media-ui";
import type { LibraryItemView, LibraryLoadState } from "@luma/media-ui";
import type { FolderAccessState } from "@luma/platform";

import { LIBRARY_PAGE_SIZE } from "../components/library-pagination";
import type { LumaSession } from "./session";

export interface LibraryFilterOptions {
  readonly search?: string;
  readonly offset?: number;
  readonly continueOnly?: boolean;
  readonly kind?: LibraryItemKind;
  readonly favouriteOnly?: boolean;
  readonly folderId?: string;
  readonly sort?: LibraryItemSort;
  readonly formatResumeLabel?: (formattedTime: string) => string;
  readonly untitledLabel?: string;
}

export interface LibraryViewState {
  readonly folders: readonly LibraryFolder[];
  readonly folderAccess: ReadonlyMap<string, FolderAccessState>;
  readonly persistsFolderHandles: boolean;
  readonly total: number;
  readonly watched: ReadonlySet<string>;
  readonly state: LibraryLoadState<LibraryItemView>;
  readonly items: readonly LibraryItemView[];
  readonly rawItems: readonly LibraryItem[];
  readonly continueWatching: readonly LibraryItemView[];
  readonly playlists: readonly PlaylistSummary[];
  readonly scanning: boolean;
  readonly scanError: string | undefined;
  reload(): Promise<void>;
  addFolder(): Promise<LibraryFolder | undefined>;
  removeFolder(id: string): Promise<void>;
  requestFolderPermission(folderId: string): Promise<boolean>;
  rescan(folderId?: string): Promise<void>;
  toggleFavourite(id: string): Promise<boolean>;
  markWatched(id: string): Promise<void>;
  markUnwatched(id: string): Promise<void>;
  forgetItem(id: string): Promise<void>;
  addItemToPlaylist(playlistId: string, itemId: string): Promise<boolean>;
}

export async function scanLibraryFolders(session: LumaSession, folderId?: string): Promise<void> {
  const ids =
    folderId === undefined
      ? (await session.library.folders()).map((folder) => folder.id)
      : [folderId];
  const failures: string[] = [];
  for (const id of ids) {
    const result = await session.scanner.scan({ folderId: id, mode: "incremental" });
    if (result.failure) failures.push(result.failure.message);
    if (result.state === "cancelled") break;
  }
  if (failures.length) throw new Error(failures.join(" · "));
}

export function useLibrary(
  session: LumaSession,
  filters: LibraryFilterOptions = {},
): LibraryViewState {
  const { library, scanStatus, platform } = session;
  const search = filters.search?.trim() || undefined;
  const kind = filters.kind;
  const favouriteOnly = filters.favouriteOnly === true ? true : undefined;
  const folderId = filters.folderId;
  const sort = filters.sort;
  const offset = filters.offset ?? 0;
  const continueOnly = filters.continueOnly ?? false;
  const formatResumeLabel = filters.formatResumeLabel;
  const untitledLabel = filters.untitledLabel;

  const [total, setTotal] = useState(0);
  const [watched, setWatched] = useState<ReadonlySet<string>>(new Set());
  const [folders, setFolders] = useState<readonly LibraryFolder[]>([]);
  const [folderAccess, setFolderAccess] = useState<ReadonlyMap<string, FolderAccessState>>(
    () => new Map(),
  );
  const [items, setItems] = useState<readonly LibraryItemView[]>([]);
  const [rawItems, setRawItems] = useState<readonly LibraryItem[]>([]);
  const [continueWatching, setContinueWatching] = useState<readonly LibraryItemView[]>([]);
  const [playlists, setPlaylists] = useState<readonly PlaylistSummary[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | undefined>(undefined);

  const loadToken = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async (): Promise<void> => {
    const token = ++loadToken.current;
    try {
      const pagination = { limit: LIBRARY_PAGE_SIZE, offset };
      const [nextFolders, page, cwPage, nextPlaylists, rules] = await Promise.all([
        library.folders(),
        continueOnly
          ? undefined
          : library.items({
              ...(search === undefined ? {} : { text: search }),
              ...(kind === undefined ? {} : { kind }),
              ...(favouriteOnly === undefined ? {} : { favourite: favouriteOnly }),
              ...(folderId === undefined ? {} : { folderId }),
              sort: sort ?? "added-desc",
              page: pagination,
            }),
        library.continueWatchingPage(
          continueOnly
            ? {
                ...(search ? { text: search } : {}),
                ...(sort ? { sort } : {}),
                page: pagination,
              }
            : { page: { limit: 24 } },
        ),
        library.playlistSummaries(),
        library.progressRules(),
      ]);
      if (token !== loadToken.current || !mounted.current) return;

      const accessEntries =
        platform.localFolders !== undefined && nextFolders.length > 0
          ? await Promise.all(
              nextFolders.map(async (folder) => [
                folder.id,
                await platform.localFolders!.accessState(folder.path),
              ] as const),
            )
          : [];
      if (token !== loadToken.current || !mounted.current) return;

      const rows = page?.items ?? [];
      const progress = new Map(cwPage.items.map((entry) => [entry.item.id, entry.progress]));
      if (rows.length > 0) {
        for (const row of await library.getProgressBatch(rows.map((item) => item.id)))
          progress.set(row.mediaId, row);
      }
      if (token !== loadToken.current || !mounted.current) return;
      const view = (item: LibraryItem) => {
        const resume = resumeOffer(progress.get(item.id), rules);
        return libraryItemView(item, {
          ...(resume ? { resume } : {}),
          ...(formatResumeLabel ? { formatResumeLabel } : {}),
          ...(untitledLabel ? { untitledLabel } : {}),
        });
      };
      const cwItems = cwPage.items.map((entry) => entry.item);
      setFolders(nextFolders);
      setFolderAccess(new Map(accessEntries));
      setTotal(page?.total ?? cwPage.total);
      setWatched(
        new Set([...progress.values()].filter((row) => row.finished).map((row) => row.mediaId)),
      );
      setRawItems([...new Map([...rows, ...cwItems].map((item) => [item.id, item])).values()]);
      setItems(rows.map(view));
      setContinueWatching(cwItems.map(view));
      setPlaylists(nextPlaylists);
      setError(undefined);
    } catch (cause) {
      if (token !== loadToken.current || !mounted.current) return;
      setError(cause instanceof Error ? cause.message : "The library could not be read.");
    } finally {
      if (token === loadToken.current && mounted.current) setLoading(false);
    }
  }, [
    library,
    platform.localFolders,
    search,
    kind,
    favouriteOnly,
    folderId,
    sort,
    offset,
    continueOnly,
    formatResumeLabel,
    untitledLabel,
  ]);

  const latestReload = useRef(reload);
  useEffect(() => {
    latestReload.current = reload;
  }, [reload]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- `reload` awaits before it sets anything
    void reload();
  }, [reload]);

  useEffect(() => {
    let initial = true;
    const off = scanStatus.subscribe((progress) => {
      const busy = progress?.state === "scanning" || progress?.state === "cancelling";
      setScanning(busy);
      if (!initial && progress !== undefined && !busy) {
        session.thumbnails.clearFailed();
        void latestReload.current();
      }
      initial = false;
    });
    return off;
  }, [scanStatus, session.thumbnails]);

  const runScan = useCallback(
    async (id?: string) => {
      setScanError(undefined);
      try {
        await scanLibraryFolders(session, id);
      } catch (cause) {
        setScanError(cause instanceof Error ? cause.message : "A folder could not be scanned.");
      }
    },
    [session],
  );

  const addFolder = useCallback(async (): Promise<LibraryFolder | undefined> => {
    try {
      const picked = await platform.dialogs.pickDirectory();
      if (!picked) return undefined;
      const folder = await library.addFolder(picked.root, {
        name: picked.name,
        caseInsensitive: picked.caseInsensitive,
      });
      if (!folder) return undefined;
      await runScan(folder.id);
      return folder;
    } catch (cause) {
      setScanError(cause instanceof Error ? cause.message : "A folder could not be opened.");
      return undefined;
    }
  }, [platform.dialogs, library, runScan]);

  const removeFolder = useCallback(
    async (id: string): Promise<void> => {
      const existing = folders.find((entry) => entry.id === id);
      if (existing !== undefined && platform.localFolders !== undefined) {
        await platform.localFolders.forget(existing.path);
      }
      await library.detachFolder(id);
      await latestReload.current();
    },
    [folders, library, platform.localFolders],
  );

  const requestFolderPermission = useCallback(
    async (id: string): Promise<boolean> => {
      const existing = folders.find((entry) => entry.id === id);
      if (existing === undefined || platform.localFolders === undefined) return false;
      const granted = await platform.localFolders.requestAccess(existing.path);
      if (granted) {
        session.thumbnails.clearFailed();
        await runScan(id);
      }
      await latestReload.current();
      return granted;
    },
    [folders, platform.localFolders, runScan, session.thumbnails],
  );

  const rescan = runScan;

  const toggleFavourite = useCallback(
    async (id: string): Promise<boolean> => {
      const next = await library.toggleFavourite(id);
      await latestReload.current();
      return next;
    },
    [library],
  );

  const markWatched = useCallback(
    async (id: string): Promise<void> => {
      await library.markWatched(id);
      await latestReload.current();
    },
    [library],
  );

  const markUnwatched = useCallback(
    async (id: string): Promise<void> => {
      await library.markUnwatched(id);
      await latestReload.current();
    },
    [library],
  );

  const forgetItem = useCallback(
    async (id: string): Promise<void> => {
      await library.purgeMedia([id]);
      session.removeSessionSources([id]);
      await latestReload.current();
    },
    [library, session],
  );

  const addItemToPlaylist = useCallback(
    async (playlistId: string, itemId: string): Promise<boolean> => {
      const item = await library.item(itemId);
      if (item === undefined) return false;
      const location =
        item.source.kind === "file"
          ? item.source.path
          : item.source.kind === "url"
            ? item.source.url
            : undefined;
      if (location === undefined) return false;

      const added = await library.addPlaylistItems(playlistId, [
        {
          location,
          title: item.metadata.title,
          ...(item.metadata.artist === undefined ? {} : { artist: item.metadata.artist }),
          ...(item.facts.duration === undefined ? {} : { durationSeconds: item.facts.duration }),
        },
      ]);
      if (!added || added.rejected.length) return false;
      await latestReload.current();
      return true;
    },
    [library],
  );

  return {
    folders,
    folderAccess,
    persistsFolderHandles: platform.localFolders?.persistsHandles ?? true,
    total,
    watched,
    items,
    rawItems,
    continueWatching,
    playlists,
    state: libraryState(continueOnly ? continueWatching : items, {
      loading,
      ...(error === undefined ? {} : { error }),
    }),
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
  };
}
