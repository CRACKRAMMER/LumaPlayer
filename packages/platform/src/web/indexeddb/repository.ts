/**
 * `IndexedDbLibraryRepository` — the web backend of `LibraryRepository` (§ 三十一).
 *
 * ## The one design decision worth explaining
 *
 * **Every read is one pass over the store, and the sort happens here.**
 *
 * IndexedDB cannot express the orders `library-core` names. `compareItems` sorts
 * titles with `localeCompare(..., { numeric: true })`, so "Episode 2" precedes
 * "Episode 10"; no index collation does that. Every comparator ends with a
 * tie-break on id, and IndexedDB has no "descending primary key, ascending id"
 * cursor. An index-ordered read would therefore *silently* disagree with the
 * reference implementation about rows that tie — which is the one bug the total
 * comparators exist to prevent, and the one a user reports as "an item shows up
 * twice when I scroll".
 *
 * So a read walks the store with the domain's own matcher and comparator. Two
 * things make that defensible rather than lazy:
 *
 *  - The pass is unavoidable anyway: `Page.total` is required on *every* page,
 *    and the matcher is a domain rule (`matchesItemQuery`) no key range can
 *    express, so counting the matches means visiting the rows whatever we do
 *    with them.
 *  - Nothing accumulates. Rows stream through `BoundedSelection`, which holds
 *    only `offset + limit` of them — see `internal/top-k.ts` for why a heap
 *    rather than an array, and why the comparator it is given must be the
 *    domain's.
 *
 * The cost is honest and stated rather than hidden: a page costs O(matches) in
 * time, and memory proportional to `offset + limit` — bounded by the page
 * request, except for a page deep inside a very large library, where it
 * degrades toward the size of the result set. The alternative that removes both
 * — a persisted sort-key column with a compound index — is a second source of
 * truth every writer (including the Rust one) has to maintain, and it still
 * cannot express locale collation. A production optimisation would be an
 * exact-index fast path for the sorts that happen to be index-expressible, with
 * this pass kept as the general case and as the definition of correctness.
 *
 * ## Connection lifetime
 *
 * The connection is opened lazily on first use and shared: opening IndexedDB
 * twice for one origin is legal but pointless, and two connections to the same
 * version means the *second* upgrade attempt blocks against the first. Failures
 * are mapped through `toStorageError` at the boundary, so every caller sees the
 * one storage taxonomy rather than a `DOMException`.
 */

import {
  compareHistory,
  compareItems,
  comparePlaylists,
  compareProgress,
  compileItemFilter,
  isResumable,
  matchesHistoryQuery,
  matchesItemQuery,
  matchesProgressQuery,
  pageOf,
  playlistSummary,
  resolvePageRequest,
  type ContinueWatchingEntry,
  type ContinueWatchingOptions,
  type HistoryEntry,
  type HistoryQuery,
  type LibraryFolder,
  type LibraryItem,
  type LibraryItemQuery,
  type LibraryRepository,
  type LibrarySettingsPatch,
  type LibraryTransaction,
  type Page,
  type PlaybackProgress,
  type PlaylistDocument,
  type PlaylistQuery,
  type PlaylistSummary,
  type ProgressQuery,
  type SettingsRecord,
} from "@luma/library-core";
import { StorageError } from "../../contracts/storage";
import { compareFoldersByPath } from "../../internal/ordering";
import { BoundedSelection } from "../../internal/top-k";
import {
  ALL_STORES,
  FOLDERS_STORE,
  HISTORY_STORE,
  ITEMS_FOLDER_ID_INDEX,
  ITEMS_STORE,
  PLAYLISTS_STORE,
  PROGRESS_STORE,
  SETTINGS_RECORD_KEY,
  SETTINGS_STORE,
  openLibraryDatabase,
  readTransaction,
  writeTransaction,
  type OpenDatabaseOptions,
} from "./database";
import {
  applyMutations,
  createTransactionBuffer,
  normaliseRetain,
  storesFor,
  writeSettingsPatch,
  type Mutation,
  type SettingsRow,
} from "./operations";

export class IndexedDbLibraryRepository implements LibraryRepository {
  private readonly options: OpenDatabaseOptions;
  private connection: Promise<IDBDatabase> | undefined;
  private closed = false;

  constructor(options: OpenDatabaseOptions = {}) {
    this.options = options;
  }

  /**
   * Release the connection.
   *
   * Not part of `LibraryRepository` — the contract has no lifetime — but the
   * adapter's `dispose` needs it: an open connection keeps the next schema
   * upgrade blocked in whichever tab holds it, and a closed app that blocks a
   * migration is a bug the user experiences as a blank screen in the *other*
   * window. Safe to call more than once, and safe to call before the first read
   * has finished opening: the connection is closed as soon as it exists.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const pending = this.connection;
    if (pending === undefined) return;
    // Both arms are handled: a connection that failed to open has nothing to
    // close, and an unhandled rejection here would surface as an uncaught
    // promise error during teardown — the worst moment to lose the real reason
    // the app was shutting down.
    void pending.then(
      (db) => db.close(),
      () => undefined,
    );
  }

  // --- Items ---------------------------------------------------------------

  async getItem(id: string): Promise<LibraryItem | undefined> {
    const db = await this.database();
    return readTransaction(db, [ITEMS_STORE], (scope) => {
      let found: LibraryItem | undefined = undefined;
      scope.get<LibraryItem>(ITEMS_STORE, id, (item) => {
        found = item;
      });
      return () => found;
    });
  }

  async getItems(ids: readonly string[]): Promise<readonly LibraryItem[]> {
    // An empty request must not open a transaction: it would cost a round trip
    // to learn that no rows were asked for.
    if (ids.length === 0) return [];

    const db = await this.database();
    return readTransaction(db, [ITEMS_STORE], (scope) => {
      const byId = new Map<string, LibraryItem>();
      scope.getAll<LibraryItem>(ITEMS_STORE, ids, (rows) => {
        for (const row of rows) byId.set(row.id, row);
      });
      // Rebuilt in the request's order rather than returned as it arrived: a
      // caller resolving a playlist's entries needs them in the playlist's
      // order, and an id that is not in the library has to drop out rather than
      // leave a hole the caller has to skip.
      return () => {
        const found: LibraryItem[] = [];
        for (const id of ids) {
          const item = byId.get(id);
          if (item !== undefined) found.push(item);
        }
        return found;
      };
    });
  }

  async listItems(query: LibraryItemQuery = {}): Promise<Page<LibraryItem>> {
    const request = resolvePageRequest(query.page ?? {});
    const sort = query.sort ?? "added-desc";
    const matches = compileItemFilter(query);
    const db = await this.database();

    return readTransaction(db, [ITEMS_STORE], (scope) => {
      const matched = new BoundedSelection<LibraryItem>(selectionCapacity(request), (a, b) =>
        compareItems(a, b, sort),
      );
      let total = 0;

      const visit = (item: LibraryItem): void => {
        if (!matches(item)) return;
        total += 1;
        matched.offer(item);
      };

      if (query.folderId !== undefined) {
        scope.indexValues<LibraryItem>(ITEMS_STORE, ITEMS_FOLDER_ID_INDEX, query.folderId, visit);
      } else {
        scope.values<LibraryItem>(ITEMS_STORE, visit);
      }

      return () => pageOf(matched.toSortedArray().slice(request.offset), total, request);
    });
  }

  async listItemsByFolder(folderId: string): Promise<readonly LibraryItem[]> {
    const db = await this.database();
    return readTransaction(db, [ITEMS_STORE], (scope) => {
      const rows: LibraryItem[] = [];
      scope.indexValues<LibraryItem>(ITEMS_STORE, ITEMS_FOLDER_ID_INDEX, folderId, (item) => {
        rows.push(item);
      });
      return () => rows;
    });
  }

  async countItems(query: LibraryItemQuery = {}): Promise<number> {
    const db = await this.database();
    const isUnfilteredAll =
      query.missing === "include" &&
      query.kind === undefined &&
      query.favourite === undefined &&
      query.folderId === undefined &&
      query.mediaIds === undefined &&
      (query.text === undefined || query.text.trim() === "");

    if (isUnfilteredAll) {
      return readTransaction(db, [ITEMS_STORE], (scope) => {
        let total = 0;
        scope.count(ITEMS_STORE, (value) => {
          total = value;
        });
        return () => total;
      });
    }

    const matches = compileItemFilter(query);
    return readTransaction(db, [ITEMS_STORE], (scope) => {
      let total = 0;
      const visit = (item: LibraryItem): void => {
        if (matches(item)) total += 1;
      };
      if (query.folderId !== undefined) {
        scope.indexValues<LibraryItem>(ITEMS_STORE, ITEMS_FOLDER_ID_INDEX, query.folderId, visit);
      } else {
        scope.values<LibraryItem>(ITEMS_STORE, visit);
      }
      return () => total;
    });
  }

  async upsertItems(items: readonly LibraryItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.write([{ kind: "upsert-items", items: [...items] }]);
  }

  async deleteItems(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.write([{ kind: "delete-items", ids: [...ids] }]);
  }

  async setFavourite(ids: readonly string[], favourite: boolean, at: number): Promise<void> {
    if (ids.length === 0) return;
    await this.write([{ kind: "set-favourite", ids: [...ids], favourite, at }]);
  }

  // --- Progress ------------------------------------------------------------

  async getProgress(mediaId: string): Promise<PlaybackProgress | undefined> {
    const db = await this.database();
    return readTransaction(db, [PROGRESS_STORE], (scope) => {
      let found: PlaybackProgress | undefined = undefined;
      scope.get<PlaybackProgress>(PROGRESS_STORE, mediaId, (row) => {
        found = row;
      });
      return () => found;
    });
  }

  async getProgressBatch(mediaIds: readonly string[]): Promise<readonly PlaybackProgress[]> {
    if (mediaIds.length === 0) return [];

    const db = await this.database();
    return readTransaction(db, [PROGRESS_STORE], (scope) => {
      const byId = new Map<string, PlaybackProgress>();
      scope.getAll<PlaybackProgress>(PROGRESS_STORE, mediaIds, (rows) => {
        for (const row of rows) byId.set(row.mediaId, row);
      });
      return () => {
        const found: PlaybackProgress[] = [];
        for (const mediaId of mediaIds) {
          const row = byId.get(mediaId);
          if (row !== undefined) found.push(row);
        }
        return found;
      };
    });
  }

  async listProgress(query: ProgressQuery = {}): Promise<Page<PlaybackProgress>> {
    const request = resolvePageRequest(query.page ?? {});
    const sort = query.sort ?? "last-played-desc";
    const db = await this.database();

    return readTransaction(db, [PROGRESS_STORE], (scope) => {
      const matched = new BoundedSelection<PlaybackProgress>(selectionCapacity(request), (a, b) =>
        compareProgress(a, b, sort),
      );
      let total = 0;

      scope.values<PlaybackProgress>(PROGRESS_STORE, (row) => {
        if (!matchesProgressQuery(row, query)) return;
        total += 1;
        matched.offer(row);
      });

      return () => pageOf(matched.toSortedArray().slice(request.offset), total, request);
    });
  }

  async putProgress(entries: readonly PlaybackProgress[]): Promise<void> {
    if (entries.length === 0) return;
    await this.write([{ kind: "put-progress", entries: [...entries] }]);
  }

  async deleteProgress(mediaIds: readonly string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    await this.write([{ kind: "delete-progress", mediaIds: [...mediaIds] }]);
  }

  /**
   * Continue Watching, as a join.
   *
   * The join happens *inside* one transaction, and it has to: a row is only real
   * when both halves exist, so a pass that offered progress rows to the
   * selection before checking the item would count and page rows the caller
   * never sees. The item lookup is therefore a `get` on the same scope, whose
   * callback offers the joined entry — which is also why the filter is
   * `isResumable`, the authority, rather than a query that approximates it.
   *
   * Bounded by `offset + limit` for the same reason as every other read: the
   * caller gets a page, and the join does not materialise the log to produce it.
   */
  async listContinueWatching(
    options: ContinueWatchingOptions = {},
  ): Promise<Page<ContinueWatchingEntry>> {
    const request = resolvePageRequest(options.page ?? {});
    const excludeMissing = options.excludeMissing ?? true;
    const db = await this.database();

    return readTransaction(db, [PROGRESS_STORE, ITEMS_STORE], (scope) => {
      const matched = new BoundedSelection<ContinueWatchingEntry>(
        selectionCapacity(request),
        (a, b) =>
          options.sort
            ? compareItems(a.item, b.item, options.sort)
            : compareProgress(a.progress, b.progress, "last-played-desc"),
      );
      let total = 0;

      scope.values<PlaybackProgress>(PROGRESS_STORE, (progress) => {
        if (!isResumable(progress, options.rules)) return;
        scope.get<LibraryItem>(ITEMS_STORE, progress.mediaId, (item) => {
          // A progress row whose item is gone is not an error: the item was
          // removed from the library while its resume position was kept, by
          // design. It is simply not a row the UI can render.
          if (item === undefined) return;
          if (excludeMissing && item.missingAt !== undefined) return;
          if (options.text && !matchesItemQuery(item, { text: options.text, missing: "include" }))
            return;
          total += 1;
          matched.offer({ item, progress });
        });
      });

      return () => pageOf(matched.toSortedArray().slice(request.offset), total, request);
    });
  }

  // --- History -------------------------------------------------------------

  async appendHistory(
    entries: readonly HistoryEntry[],
    options: { retain?: number } = {},
  ): Promise<void> {
    if (entries.length === 0) return;
    await this.write([
      { kind: "append-history", entries: [...entries], retain: normaliseRetain(options.retain) },
    ]);
  }

  async listHistory(query: HistoryQuery = {}): Promise<Page<HistoryEntry>> {
    const request = resolvePageRequest(query.page ?? {});
    const sort = query.sort ?? "played-desc";
    const db = await this.database();

    return readTransaction(db, [HISTORY_STORE], (scope) => {
      const matched = new BoundedSelection<HistoryEntry>(selectionCapacity(request), (a, b) =>
        compareHistory(a, b, sort),
      );
      let total = 0;

      scope.values<HistoryEntry>(HISTORY_STORE, (entry) => {
        if (!matchesHistoryQuery(entry, query)) return;
        total += 1;
        matched.offer(entry);
      });

      return () => pageOf(matched.toSortedArray().slice(request.offset), total, request);
    });
  }

  async deleteHistoryEntry(id: string): Promise<void> {
    await this.write([{ kind: "delete-history-entry", id }]);
  }

  async clearHistory(): Promise<void> {
    await this.write([{ kind: "clear-history" }]);
  }

  // --- Playlists -----------------------------------------------------------

  async getPlaylist(id: string): Promise<PlaylistDocument | undefined> {
    const db = await this.database();
    return readTransaction(db, [PLAYLISTS_STORE], (scope) => {
      let found: PlaylistDocument | undefined = undefined;
      scope.get<PlaylistDocument>(PLAYLISTS_STORE, id, (playlist) => {
        found = playlist;
      });
      return () => found;
    });
  }

  async listPlaylists(query: PlaylistQuery = {}): Promise<Page<PlaylistSummary>> {
    const request = resolvePageRequest(query.page ?? {});
    const sort = query.sort ?? "updated-desc";
    const db = await this.database();

    return readTransaction(db, [PLAYLISTS_STORE], (scope) => {
      const matched = new BoundedSelection<PlaylistSummary>(selectionCapacity(request), (a, b) =>
        comparePlaylists(a, b, sort),
      );
      let total = 0;

      // `PlaylistQuery` carries no filter — only an order and a page — so every
      // row matches and building its summary is the only per-row work here.
      scope.values<PlaylistDocument>(PLAYLISTS_STORE, (playlist) => {
        total += 1;
        matched.offer(playlistSummary(playlist));
      });

      return () => pageOf(matched.toSortedArray().slice(request.offset), total, request);
    });
  }

  async putPlaylist(playlist: PlaylistDocument): Promise<void> {
    await this.write([{ kind: "put-playlist", playlist }]);
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.write([{ kind: "delete-playlist", id }]);
  }

  // --- Folders -------------------------------------------------------------

  /**
   * Every folder, ordered by path.
   *
   * The one read that is not paged, because the contract says so: a library has
   * a handful of roots, and the sidebar renders all of them. `listFolders`
   * returns an array rather than a `Page` precisely so that a backend does not
   * have to invent a page size for a set the UI never scrolls.
   */
  async listFolders(): Promise<readonly LibraryFolder[]> {
    const db = await this.database();
    return readTransaction(db, [FOLDERS_STORE], (scope) => {
      const all: LibraryFolder[] = [];
      scope.values<LibraryFolder>(FOLDERS_STORE, (folder) => {
        all.push(folder);
      });
      return () => all.sort(compareFoldersByPath);
    });
  }

  async putFolder(folder: LibraryFolder): Promise<void> {
    await this.write([{ kind: "put-folder", folder }]);
  }

  async deleteFolder(id: string): Promise<void> {
    await this.write([{ kind: "delete-folder", id }]);
  }

  // --- Settings ------------------------------------------------------------

  async readSettings(): Promise<SettingsRecord> {
    const db = await this.database();
    return readTransaction(db, [SETTINGS_STORE], (scope) => {
      let record: SettingsRecord = {};
      scope.get<SettingsRow>(SETTINGS_STORE, SETTINGS_RECORD_KEY, (row) => {
        record = row?.value ?? {};
      });
      return () => record;
    });
  }

  async writeSettings(patch: LibrarySettingsPatch): Promise<SettingsRecord> {
    const db = await this.database();
    let next: SettingsRecord = {};
    await writeTransaction(db, [SETTINGS_STORE], (scope) => {
      // The patch is applied by the same function the transaction session uses,
      // and the value it produced is reported back rather than merged a second
      // time here: two implementations of "merge a patch" is exactly the drift
      // this package's single-applier rule exists to prevent.
      writeSettingsPatch(scope, patch, (applied) => {
        next = applied;
      });
      return () => undefined;
    });
    return next;
  }

  // --- Atomicity -----------------------------------------------------------

  /**
   * Buffer the caller's mutations, then apply them as one unit.
   *
   * The connection is awaited *before* the caller's callback runs, so nothing
   * here holds a transaction open across an `await` — which on IndexedDB ends
   * the transaction rather than waiting. A throw from `work` reaches the caller
   * with an empty buffer and no transaction ever opened, which is how
   * discard-on-throw is implemented: by never having written anything.
   */
  async transaction<T>(work: (tx: LibraryTransaction) => Promise<T>): Promise<T> {
    const db = await this.database();
    const { session, mutations } = createTransactionBuffer();
    const result = await work(session);
    if (mutations.length > 0) await this.apply(db, mutations);
    return result;
  }

  // --- Maintenance ---------------------------------------------------------

  /**
   * Remove everything.
   *
   * Deliberately not routed through `applyMutations`: the session's vocabulary
   * has no "clear everything" mutation, so there is nothing for it to drift
   * from, and adding one would put a destructive operation inside the vocabulary
   * every caller of `transaction` can reach.
   */
  async clear(): Promise<void> {
    const db = await this.database();
    await writeTransaction(db, ALL_STORES, (scope) => {
      for (const store of ALL_STORES) scope.clear(store);
      return () => undefined;
    });
  }

  // --- Plumbing ------------------------------------------------------------

  private database(): Promise<IDBDatabase> {
    if (this.closed) {
      return Promise.reject(
        new StorageError(
          "unavailable",
          "This library connection was closed.",
          // Not retryable despite the kind's default: nothing reopens it, so a
          // retry loop would spin. The remedy is a new repository instance,
          // which is an app-lifetime decision rather than an operation.
          { retryable: false },
        ),
      );
    }
    // One shared promise: two concurrent first reads must not race two `open`
    // calls, which is how a page load ends up holding two connections and
    // blocking its own next upgrade. A failed open or a version-change close
    // clears the cached promise so subsequent operations can recover cleanly.
    if (this.connection === undefined) {
      const pending = openLibraryDatabase({
        ...this.options,
        onVersionChange: () => {
          this.options.onVersionChange?.();
          if (this.connection === pending) this.connection = undefined;
        },
      });
      this.connection = pending;
      void pending.catch(() => {
        if (this.connection === pending) this.connection = undefined;
      });
    }
    return this.connection;
  }

  private async write(mutations: readonly Mutation[]): Promise<void> {
    const db = await this.database();
    await this.apply(db, mutations);
  }

  private apply(db: IDBDatabase, mutations: readonly Mutation[]): Promise<void> {
    return writeTransaction(db, storesFor(mutations), (scope) => {
      applyMutations(scope, mutations);
      return () => undefined;
    });
  }
}

/**
 * Hard upper bound on rows buffered in memory for deep pagination offsets.
 * Prevents an arbitrary `offset` (e.g. `1_000_000_000`) from exhausting heap.
 */
const MAX_SELECTION_CAPACITY = 50_000;

/**
 * How many rows a read keeps while it streams.
 *
 * `offset + limit` is bounded by `MAX_SELECTION_CAPACITY` so a caller asking
 * for an implausibly deep offset cannot make the tab allocate unbounded memory.
 */
function selectionCapacity(request: { readonly offset: number; readonly limit: number }): number {
  const safeOffset = Number.isFinite(request.offset) ? Math.max(0, Math.floor(request.offset)) : 0;
  const safeLimit = Number.isFinite(request.limit) ? Math.max(0, Math.floor(request.limit)) : 0;
  return Math.min(MAX_SELECTION_CAPACITY, safeOffset + safeLimit);
}
