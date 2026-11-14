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
 * window, the completion threshold and the finished flag. Asking for one per
 * item means one read per item, which is why this happens once per load rather
 * than once per paint: a grid that re-read progress on every render would issue
 * hundreds of reads a second while the user scrolls.
 *
 * ## Why a scan is followed by a reload
 *
 * The scanner writes rows; it does not push them. `scan()`'s promise settling
 * means the transaction committed, so reading immediately afterwards sees
 * everything the scan found — no event, no polling, and no window in which the
 * grid shows a folder that looks empty because the read raced the write.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  LibraryFolder,
  LibraryItem,
  LibraryItemKind,
  LibraryItemSort,
  PlaylistSummary,
} from "@luma/library-core";
import { libraryItemView, libraryState } from "@luma/media-ui";
import type { LibraryItemView, LibraryLoadState } from "@luma/media-ui";

import type { LumaSession } from "./session";

export interface LibraryFilterOptions {
  readonly search?: string;
  readonly kind?: LibraryItemKind;
  readonly favouriteOnly?: boolean;
  readonly folderId?: string;
  readonly sort?: LibraryItemSort;
}

export interface LibraryViewState {
  readonly folders: readonly LibraryFolder[];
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

/**
 * How many items the grid loads.
 *
 * A page rather than everything: the repository paginates, and a folder of ten
 * thousand files would otherwise put ten thousand cards in the DOM on the first
 * paint. Paging the grid is a screen concern that has not been built yet, so
 * this is a ceiling and not a page — the honest thing today is to load what a
 * person can scroll through and stop.
 */
const PAGE_LIMIT = 500;

export function useLibrary(
  session: LumaSession,
  filters: LibraryFilterOptions = {},
): LibraryViewState {
  const { library, scanner, scanStatus } = session;
  const search = filters.search?.trim() || undefined;
  const kind = filters.kind;
  const favouriteOnly = filters.favouriteOnly === true ? true : undefined;
  const folderId = filters.folderId;
  const sort = filters.sort ?? "added-desc";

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
      const [nextFolders, page, cwEntries, nextPlaylists] = await Promise.all([
        library.folders(),
        library.items({
          ...(search === undefined ? {} : { text: search }),
          ...(kind === undefined ? {} : { kind }),
          ...(favouriteOnly === undefined ? {} : { favourite: favouriteOnly }),
          ...(folderId === undefined ? {} : { folderId }),
          sort,
          page: { limit: PAGE_LIMIT },
        }),
        library.continueWatching({ page: { limit: 24 } }),
        library.playlists({ page: { limit: 100 } }),
      ]);

      // One read per item, but only per load — see the header. They are
      // independent, so they go out together rather than in sequence.
      const [cards, cwCards] = await Promise.all([
        Promise.all(
          page.items.map(async (item) => {
            const offer = await library.resumeOffer(item.id);
            return libraryItemView(item, offer === undefined ? {} : { resume: offer });
          }),
        ),
        Promise.all(
          cwEntries.map(async (entry) => {
            const offer = await library.resumeOffer(entry.item.id);
            return libraryItemView(entry.item, offer === undefined ? {} : { resume: offer });
          }),
        ),
      ]);

      if (token !== loadToken.current || !mounted.current) return;
      setFolders(nextFolders);
      setRawItems(page.items);
      setItems(cards);
      setContinueWatching(cwCards);
      setPlaylists(nextPlaylists.items);
      setError(undefined);
    } catch (cause) {
      if (token !== loadToken.current || !mounted.current) return;
      // The message, not the error: this is rendered, and a stack trace in the
      // grid's error slot is not something a user can act on.
      setError(cause instanceof Error ? cause.message : "The library could not be read.");
    } finally {
      if (token === loadToken.current && mounted.current) setLoading(false);
    }
  }, [library, search, kind, favouriteOnly, folderId, sort]);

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
      if (progress !== undefined && !busy) void reload();
    });
    return off;
  }, [scanStatus, reload]);

  const runScan = useCallback(
    async (folderId?: string): Promise<void> => {
      setScanError(undefined);
      const targets =
        folderId === undefined
          ? (await library.folders()).map((folder) => folder.id)
          : [folderId];

      for (const id of targets) {
        // Sequential, not parallel: the scanner is already concurrent inside a
        // folder, and two folders at once is two walks competing for the same
        // disk and the same probe budget.
        try {
          // A scan that fails *as a scan* — an unreadable subdirectory, a probe
          // that timed out — does not throw: it resolves to a failed
          // `ScanResult` and the banner reads it off `ScanStatus`. What throws
          // here is the storage layer, and that is worth saying out loud rather
          // than showing an empty grid as if the folder were empty.
          await scanner.scan({ folderId: id, mode: "incremental" });
        } catch (cause) {
          if (!mounted.current) return;
          setScanError(cause instanceof Error ? cause.message : "A folder could not be scanned.");
          return;
        }
      }
    },
    [library, scanner],
  );

  const addFolder = useCallback(async (): Promise<LibraryFolder | undefined> => {
    const picked = await session.platform.dialogs.pickDirectory({ title: "Add a library folder" });
    if (picked === undefined) return undefined;

    const folder = await library.addFolder(picked.root, { name: picked.name });
    if (folder === undefined) return undefined;

    await runScan(folder.id);
    await reload();
    return folder;
  }, [session.platform.dialogs, library, runScan, reload]);

  const removeFolder = useCallback(
    async (id: string): Promise<void> => {
      // The items are removed with it — the folder is gone, so a grid still
      // listing its contents would be showing files the user just detached.
      // Progress and history are deliberately kept; see `removeItems`'s doc.
      const page = await library.items({ folderId: id, page: { limit: PAGE_LIMIT } });
      const ids = page.items.map((item) => item.id);
      await library.removeItems(ids);
      await library.removeFolder(id);
      await reload();
    },
    [library, reload],
  );

  const rescan = useCallback(
    async (folderId?: string): Promise<void> => {
      await runScan(folderId);
      await reload();
    },
    [runScan, reload],
  );

  const toggleFavourite = useCallback(
    async (id: string): Promise<boolean> => {
      const next = await library.toggleFavourite(id);
      await reload();
      return next;
    },
    [library, reload],
  );

  const markWatched = useCallback(
    async (id: string): Promise<void> => {
      await library.markWatched(id);
      await reload();
    },
    [library, reload],
  );

  const markUnwatched = useCallback(
    async (id: string): Promise<void> => {
      await library.markUnwatched(id);
      await reload();
    },
    [library, reload],
  );

  const forgetItem = useCallback(
    async (id: string): Promise<void> => {
      await library.purgeMedia([id]);
      await reload();
    },
    [library, reload],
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

      await library.addPlaylistItems(playlistId, [
        {
          location,
          title: item.metadata.title,
          ...(item.metadata.artist === undefined ? {} : { artist: item.metadata.artist }),
          ...(item.facts.duration === undefined ? {} : { durationSeconds: item.facts.duration }),
        },
      ]);
      await reload();
      return true;
    },
    [library, reload],
  );

  return {
    folders,
    items,
    rawItems,
    continueWatching,
    playlists,
    state: libraryState(items, {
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
