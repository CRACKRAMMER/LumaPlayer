/**
 * The library, as the screens need it: folders, cards, and the ways to change
 * both.
 *
 * Three packages meet here and none of them knows about the others. The session
 * built a `LibraryService` and a `LibraryScanner`; `@luma/media-ui` renders a
 * `LibraryLoadState<LibraryItemView>` and knows nothing about where those come
 * from; `@luma/library-core` decides what is resumable. This hook is the seam,
 * and it is deliberately the only place that calls all three.
 *
 * ## Why the cards are assembled here rather than in the component
 *
 * `libraryItemView` needs a resume affordance per item, and the resumable
 * decision is library-core's — `library.resumeOffer` applies the near-start
 * window, the completion threshold and the finished flag. The hook reads the
 * page's progress in a batch and applies those rules once per page.
 *
 * ## Why a scan is followed by a reload
 *
 * The scanner writes rows; it does not push them. `scan()`'s promise settling
 * means the transaction committed, so reading immediately afterwards sees
 * everything the scan found — no event, no polling, and no window in which the
 * grid shows a folder that looks empty because the read raced the write.
 */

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
}

export interface LibraryViewState {
  readonly folders: readonly LibraryFolder[];
  readonly total: number;
  readonly watched: ReadonlySet<string>;
  readonly state: LibraryLoadState<LibraryItemView>;
  /** The items as loaded, so a screen can find the one behind an id. */
  readonly items: readonly LibraryItemView[];
  /** Full underlying library items for inspection, folder metadata, and actions. */
  readonly rawItems: readonly LibraryItem[];
  /** Items with an active resumable progress record. */
  readonly continueWatching: readonly LibraryItemView[];
  /** Existing user and imported playlists, for "Add to playlist" actions. */
  readonly playlists: readonly PlaylistSummary[];
  /** True while a scan is running. The banner reads the session's `ScanStatus`. */
  readonly scanning: boolean;
  /**
   * A scan that failed before it could report anything — a storage error, not a
   * media one. Distinct from the grid's own error, because a library that could
   * not be *walked* is still a library that can be *read*.
   */
  readonly scanError: string | undefined;
  reload(): Promise<void>;
  /** Ask for a folder and add it. Resolves to the folder, or `undefined`. */
  addFolder(): Promise<LibraryFolder | undefined>;
  removeFolder(id: string): Promise<void>;
  /** Rescan a folder, or all of them when no id is given. */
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
  const { library, scanStatus } = session;
  const search = filters.search?.trim() || undefined;
  const kind = filters.kind;
  const favouriteOnly = filters.favouriteOnly === true ? true : undefined;
  const folderId = filters.folderId;
  const sort = filters.sort;
  const offset = filters.offset ?? 0;
  const continueOnly = filters.continueOnly ?? false;
  const [total, setTotal] = useState(0);
  const [watched, setWatched] = useState<ReadonlySet<string>>(new Set());

  const [folders, setFolders] = useState<readonly LibraryFolder[]>([]);
  const [items, setItems] = useState<readonly LibraryItemView[]>([]);
  const [rawItems, setRawItems] = useState<readonly LibraryItem[]>([]);
  const [continueWatching, setContinueWatching] = useState<readonly LibraryItemView[]>([]);
  const [playlists, setPlaylists] = useState<readonly PlaylistSummary[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | undefined>(undefined);

  // Guards every write after an await: two loads can be in flight — a reload
  // racing a scan's own reload — and the slower one must not win.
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
      const rows = page?.items ?? [];
      const progress = new Map(cwPage.items.map((entry) => [entry.item.id, entry.progress]));
      if (rows.length > 0) {
        for (const row of await library.getProgressBatch(rows.map((item) => item.id)))
          progress.set(row.mediaId, row);
      }
      if (token !== loadToken.current || !mounted.current) return;
      const view = (item: LibraryItem) => {
        const resume = resumeOffer(progress.get(item.id), rules);
        return libraryItemView(item, resume ? { resume } : {});
      };
      const cwItems = cwPage.items.map((entry) => entry.item);
      setFolders(nextFolders);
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
      // The message, not the error: this is rendered, and a stack trace in the
      // grid's error slot is not something a user can act on.
      setError(cause instanceof Error ? cause.message : "The library could not be read.");
    } finally {
      if (token === loadToken.current && mounted.current) setLoading(false);
    }
  }, [library, search, kind, favouriteOnly, folderId, sort, offset, continueOnly]);

  // A mutation may finish after the user has changed pages or filters.
  const latestReload = useRef(reload);
  useEffect(() => {
    latestReload.current = reload;
  }, [reload]);

  // The first read.
  //
  // The rule this disables exists because a synchronous `setState` in an effect
  // body cascades a second render before the first has painted. `reload` does
  // not: its first `setState` is behind an `await`, and `loading` already starts
  // `true`, so the first pass through it renders nothing new. The rule cannot
  // see through the call.
  //
  // Folding this into the subscription below — which the rule would allow, since
  // its callback is an external system — was the alternative, and it silently
  // loses the first read whenever a scan is already running when the screen
  // mounts: the signal's immediate emission arrives `busy`, so nothing loads,
  // and the grid stays empty until that scan finishes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- `reload` awaits before it sets anything
    void reload();
  }, [reload]);

  // The scanner's own signal, so the banner reflects a scan this tab did not
  // start — the same `ScanStatus` instance is handed to both.
  useEffect(() => {
    let initial = true;
    const off = scanStatus.subscribe((progress) => {
      const busy = progress?.state === "scanning" || progress?.state === "cancelling";
      setScanning(busy);
      // The scan finishing is the reload's cue. Subscribing rather than awaiting
      // `scan()` is what makes a scan started before this screen mounted — or
      // finished while it was hidden — still refresh the grid.
      //
      // Every terminal state reloads, not just `completed`: a cancelled scan has
      // still committed whatever it found, and a failed one has still written
      // the items it got through before it stopped.
      if (!initial && progress !== undefined && !busy) void reload();
      initial = false;
    });
    return off;
  }, [scanStatus, reload]);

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
      const picked = await session.platform.dialogs.pickDirectory();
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
  }, [session.platform.dialogs, library, runScan]);

  const removeFolder = useCallback(
    async (id: string): Promise<void> => {
      await library.detachFolder(id);
      await latestReload.current();
    },
    [library],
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
      await latestReload.current();
    },
    [library],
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
    rescan,
    toggleFavourite,
    markWatched,
    markUnwatched,
    forgetItem,
    addItemToPlaylist,
  };
}
