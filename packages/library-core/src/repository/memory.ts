/**
 * `MemoryLibraryRepository` — the reference implementation of the contract.
 *
 * ## This is NOT a platform backend
 *
 * The two shipping backends live in `@luma/platform`: `IndexedDbLibraryRepository`
 * on the web and `SqliteLibraryRepository` on the desktop. This one is none of
 * them and is not a fallback for a browser without IndexedDB — a library that
 * vanishes when the tab closes is worse than a clear error message.
 *
 * It exists for three reasons:
 *
 *  1. **It is the definition of the contract's meaning.** Where the interface
 *     says "sorted by `added-desc`" or "paged", this file is where that is
 *     spelled out in code, so the platform backends have something to be checked
 *     against rather than an English sentence to interpret.
 *  2. **It is the domain's test double.** Every rule test in this package runs
 *     against it with no mocks: the service is exercised through the same calls
 *     the app makes, so the tests fail when the rules break rather than when a
 *     mock's expectation drifts.
 *  3. **It backs a no-persistence mode** (a private window, a "don't remember
 *     anything" session) where the app should still work for the duration of the
 *     session.
 *
 * ## Transactions, done the honest way
 *
 * The buffered transaction is applied by the *same* code path as a direct
 * mutation: both build an `Operation[]` and hand it to one applier. Two appliers
 * would be two chances to disagree, and the disagreement would only show up in
 * the transaction case, which is the one nobody exercises by hand.
 *
 * Rollback is a snapshot of the maps the operations touch, taken lazily — only
 * the collections an operation actually mutates are copied. Items and history
 * are the large ones; copying them for a transaction that only touches settings
 * would make the reference implementation quietly quadratic in the size of the
 * library, which is exactly the behaviour a reference implementation must not
 * have, because it is what the platform backends get benchmarked against.
 */

import type { HistoryEntry } from "../history";
import type { LibraryFolder } from "../library-folder";
import type { LibraryItem } from "../media-item";
import { mergeFavourite } from "../media-item";
import { isResumable, type PlaybackProgress } from "../progress";
import { playlistSummary, type PlaylistDocument, type PlaylistSummary } from "../playlist";
import type { LibrarySettingsPatch, SettingsRecord } from "../settings/settings";
import { applySettingsPatch } from "../settings/settings";
import type {
  ContinueWatchingEntry,
  ContinueWatchingOptions,
  LibraryRepository,
  LibraryTransaction,
} from "./contract";
import { pageOf, resolvePageRequest, type Page, type PageRequest } from "./paging";
import {
  compareHistory,
  compareItems,
  comparePlaylists,
  compareProgress,
  matchesHistoryQuery,
  matchesItemQuery,
  matchesProgressQuery,
  type HistoryQuery,
  type LibraryItemQuery,
  type PlaylistQuery,
  type ProgressQuery,
} from "./query";

/** Newest history entries kept when a caller does not name a retention. */
const DEFAULT_HISTORY_RETAIN = 5_000;

export interface MemoryLibraryRepositoryOptions {
  /** Seed data, for tests and for restoring a session. */
  readonly items?: readonly LibraryItem[];
  readonly progress?: readonly PlaybackProgress[];
  readonly history?: readonly HistoryEntry[];
  readonly playlists?: readonly PlaylistDocument[];
  readonly folders?: readonly LibraryFolder[];
  readonly settings?: SettingsRecord;
}

export class MemoryLibraryRepository implements LibraryRepository {
  private readonly items = new Map<string, LibraryItem>();
  private readonly progress = new Map<string, PlaybackProgress>();
  private readonly history: HistoryEntry[] = [];
  private readonly playlists = new Map<string, PlaylistDocument>();
  private readonly folders = new Map<string, LibraryFolder>();
  private settings: SettingsRecord;

  constructor(options: MemoryLibraryRepositoryOptions = {}) {
    for (const item of options.items ?? []) this.items.set(item.id, item);
    for (const row of options.progress ?? []) this.progress.set(row.mediaId, row);
    for (const entry of options.history ?? []) this.history.push(entry);
    for (const playlist of options.playlists ?? []) this.playlists.set(playlist.id, playlist);
    for (const folder of options.folders ?? []) this.folders.set(folder.id, folder);
    this.settings = { ...(options.settings ?? {}) };
  }

  // --- Items ---------------------------------------------------------------

  async getItem(id: string): Promise<LibraryItem | undefined> {
    return this.items.get(id);
  }

  async getItems(ids: readonly string[]): Promise<readonly LibraryItem[]> {
    // Order follows the request, not insertion: a caller resolving a playlist's
    // entries needs them in the playlist's order, and re-sorting afterwards is
    // work every caller would have to repeat.
    const found: LibraryItem[] = [];
    for (const id of ids) {
      const item = this.items.get(id);
      if (item !== undefined) found.push(item);
    }
    return found;
  }

  async listItems(query: LibraryItemQuery = {}): Promise<Page<LibraryItem>> {
    const matched = [...this.items.values()].filter((item) => matchesItemQuery(item, query));
    matched.sort((a, b) => compareItems(a, b, query.sort ?? "added-desc"));
    return paginateAll(matched, query);
  }

  async countItems(query: LibraryItemQuery = {}): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) if (matchesItemQuery(item, query)) count += 1;
    return count;
  }

  async upsertItems(items: readonly LibraryItem[]): Promise<void> {
    this.apply(items.map((item) => ({ kind: "upsert-item", item })));
  }

  async deleteItems(ids: readonly string[]): Promise<void> {
    this.apply([{ kind: "delete-items", ids }]);
  }

  async setFavourite(ids: readonly string[], favourite: boolean, at: number): Promise<void> {
    this.apply([{ kind: "set-favourite", ids, favourite, at }]);
  }

  // --- Progress ------------------------------------------------------------

  async getProgress(mediaId: string): Promise<PlaybackProgress | undefined> {
    return this.progress.get(mediaId);
  }

  async getProgressBatch(mediaIds: readonly string[]): Promise<readonly PlaybackProgress[]> {
    const found: PlaybackProgress[] = [];
    for (const mediaId of mediaIds) {
      const row = this.progress.get(mediaId);
      if (row !== undefined) found.push(row);
    }
    return found;
  }

  async listProgress(query: ProgressQuery = {}): Promise<Page<PlaybackProgress>> {
    const matched = [...this.progress.values()].filter((row) => matchesProgressQuery(row, query));
    matched.sort((a, b) => compareProgress(a, b, query.sort ?? "last-played-desc"));
    return paginateAll(matched, query);
  }

  async putProgress(entries: readonly PlaybackProgress[]): Promise<void> {
    this.apply([{ kind: "put-progress", entries }]);
  }

  async deleteProgress(mediaIds: readonly string[]): Promise<void> {
    this.apply([{ kind: "delete-progress", mediaIds }]);
  }

  async listContinueWatching(
    options: ContinueWatchingOptions = {},
  ): Promise<Page<ContinueWatchingEntry>> {
    const rows = [...this.progress.values()]
      .filter((row) => isResumable(row, options.rules))
      .sort((a, b) => compareProgress(a, b, "last-played-desc"));

    const excludeMissing = options.excludeMissing ?? true;
    const joined: ContinueWatchingEntry[] = [];
    for (const progress of rows) {
      const item = this.items.get(progress.mediaId);
      // A progress row whose item is gone is not an error: the item was removed
      // from the library while its resume position was kept, by design. It is
      // simply not a row the UI can render.
      if (item === undefined) continue;
      if (excludeMissing && item.missingAt !== undefined) continue;
      if (options.text && !matchesItemQuery(item, { text: options.text, missing: "include" }))
        continue;
      joined.push({ item, progress });
    }

    const sort = options.sort;
    if (sort) joined.sort((a, b) => compareItems(a.item, b.item, sort));
    return paginateAll(joined, options);
  }

  // --- History -------------------------------------------------------------

  async appendHistory(
    entries: readonly HistoryEntry[],
    options: { retain?: number } = {},
  ): Promise<void> {
    this.apply([
      { kind: "append-history", entries, retain: options.retain ?? DEFAULT_HISTORY_RETAIN },
    ]);
  }

  async listHistory(query: HistoryQuery = {}): Promise<Page<HistoryEntry>> {
    const matched = this.history.filter((entry) => matchesHistoryQuery(entry, query));
    matched.sort((a, b) => compareHistory(a, b, query.sort ?? "played-desc"));
    return paginateAll(matched, query);
  }

  async deleteHistoryEntry(id: string): Promise<void> {
    this.apply([{ kind: "delete-history-entry", id }]);
  }

  async clearHistory(): Promise<void> {
    this.apply([{ kind: "clear-history" }]);
  }

  // --- Playlists -----------------------------------------------------------

  async getPlaylist(id: string): Promise<PlaylistDocument | undefined> {
    return this.playlists.get(id);
  }

  async listPlaylists(query: PlaylistQuery = {}): Promise<Page<PlaylistSummary>> {
    const summaries = [...this.playlists.values()].map(playlistSummary);
    summaries.sort((a, b) => comparePlaylists(a, b, query.sort ?? "updated-desc"));
    return paginateAll(summaries, query);
  }

  async putPlaylist(playlist: PlaylistDocument): Promise<void> {
    this.apply([{ kind: "put-playlist", playlist }]);
  }

  async deletePlaylist(id: string): Promise<void> {
    this.apply([{ kind: "delete-playlist", id }]);
  }

  // --- Folders -------------------------------------------------------------

  async listFolders(): Promise<readonly LibraryFolder[]> {
    return [...this.folders.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
  }

  async putFolder(folder: LibraryFolder): Promise<void> {
    this.apply([{ kind: "put-folder", folder }]);
  }

  async deleteFolder(id: string): Promise<void> {
    this.apply([{ kind: "delete-folder", id }]);
  }

  // --- Settings ------------------------------------------------------------

  async readSettings(): Promise<SettingsRecord> {
    return { ...this.settings };
  }

  async writeSettings(patch: LibrarySettingsPatch): Promise<SettingsRecord> {
    this.apply([{ kind: "write-settings", patch }]);
    return { ...this.settings };
  }

  // --- Atomicity -----------------------------------------------------------

  async transaction<T>(work: (tx: LibraryTransaction) => Promise<T>): Promise<T> {
    const operations: Operation[] = [];
    const tx: LibraryTransaction = {
      upsertItems: (items) => {
        for (const item of items) operations.push({ kind: "upsert-item", item });
      },
      deleteItems: (ids) => operations.push({ kind: "delete-items", ids }),
      setFavourite: (ids, favourite, at) =>
        operations.push({ kind: "set-favourite", ids, favourite, at }),
      putProgress: (entries) => operations.push({ kind: "put-progress", entries }),
      deleteProgress: (mediaIds) => operations.push({ kind: "delete-progress", mediaIds }),
      appendHistory: (entries, options) =>
        operations.push({
          kind: "append-history",
          entries,
          retain: options?.retain ?? DEFAULT_HISTORY_RETAIN,
        }),
      deleteHistoryEntry: (id) => operations.push({ kind: "delete-history-entry", id }),
      clearHistory: () => operations.push({ kind: "clear-history" }),
      putPlaylist: (playlist) => operations.push({ kind: "put-playlist", playlist }),
      deletePlaylist: (id) => operations.push({ kind: "delete-playlist", id }),
      putFolder: (folder) => operations.push({ kind: "put-folder", folder }),
      deleteFolder: (id) => operations.push({ kind: "delete-folder", id }),
      writeSettings: (patch) => operations.push({ kind: "write-settings", patch }),
    };

    // No try/catch, and that is the point: the callback's operations only ever
    // sit in the local array, so a throw propagates with nothing written. An
    // implementation that applied as it went would need a real undo log here.
    const result = await work(tx);
    this.apply(operations);
    return result;
  }

  async clear(): Promise<void> {
    this.items.clear();
    this.progress.clear();
    this.history.length = 0;
    this.playlists.clear();
    this.folders.clear();
    this.settings = {};
  }

  // --- The single applier --------------------------------------------------

  /**
   * Apply operations, snapshotting lazily.
   *
   * Every mutating method funnels through here, so a transaction and a direct
   * call cannot behave differently. The snapshot is taken per collection on
   * first touch and restored only if the applier throws part-way through, which
   * in this implementation can only happen if a getter on a frozen object
   * throws — but the guarantee is what callers rely on, so it is implemented
   * rather than assumed.
   *
   * The snapshot functions therefore take a copy and return *nothing*: the
   * writes below go to the live collection. A snapshot that was also the write
   * target would discard every mutation as soon as it returned, which is a bug
   * that looks like "the library is always empty" rather than like a bug in
   * this method.
   */
  private apply(operations: readonly Operation[]): void {
    // One local per collection, filled on first touch. A `Map<string, unknown>`
    // keyed by collection name would be the same thing with the types thrown
    // away, and the casts back would be the part most likely to be wrong.
    let itemsSnapshot: Map<string, LibraryItem> | undefined;
    let progressSnapshot: Map<string, PlaybackProgress> | undefined;
    let historySnapshot: HistoryEntry[] | undefined;
    let playlistsSnapshot: Map<string, PlaylistDocument> | undefined;
    let foldersSnapshot: Map<string, LibraryFolder> | undefined;
    let settingsSnapshot: SettingsRecord | undefined;

    const snapshotItems = (): void => {
      itemsSnapshot ??= new Map(this.items);
    };
    const snapshotProgress = (): void => {
      progressSnapshot ??= new Map(this.progress);
    };
    const snapshotHistory = (): void => {
      historySnapshot ??= [...this.history];
    };
    const snapshotPlaylists = (): void => {
      playlistsSnapshot ??= new Map(this.playlists);
    };
    const snapshotFolders = (): void => {
      foldersSnapshot ??= new Map(this.folders);
    };
    const snapshotSettings = (): void => {
      settingsSnapshot ??= { ...this.settings };
    };

    try {
      for (const operation of operations) {
        switch (operation.kind) {
          case "upsert-item":
            snapshotItems();
            this.items.set(operation.item.id, operation.item);
            break;
          case "delete-items":
            snapshotItems();
            for (const id of operation.ids) this.items.delete(id);
            break;
          case "set-favourite":
            snapshotItems();
            for (const id of operation.ids) {
              const item = this.items.get(id);
              // A favourite toggle for an item that is gone is not an error: the
              // user clicked a row that a concurrent scan removed. Skip it.
              if (item !== undefined)
                this.items.set(id, mergeFavourite(item, operation.favourite, operation.at));
            }
            break;
          case "put-progress":
            snapshotProgress();
            for (const entry of operation.entries) this.progress.set(entry.mediaId, entry);
            break;
          case "delete-progress":
            snapshotProgress();
            for (const mediaId of operation.mediaIds) this.progress.delete(mediaId);
            break;
          case "append-history":
            snapshotHistory();
            this.history.push(...operation.entries);
            // Newest-first retention: sort in place so the stored order is
            // deterministic regardless of the order the caller supplied, then
            // trim from the tail. `compareHistory` is a total order, so the
            // result does not depend on the sort implementation.
            this.history.sort((a, b) => compareHistory(a, b, "played-desc"));
            if (this.history.length > operation.retain) this.history.length = operation.retain;
            break;
          case "delete-history-entry": {
            snapshotHistory();
            const index = this.history.findIndex((entry) => entry.id === operation.id);
            if (index >= 0) this.history.splice(index, 1);
            break;
          }
          case "clear-history":
            snapshotHistory();
            this.history.length = 0;
            break;
          case "put-playlist":
            snapshotPlaylists();
            this.playlists.set(operation.playlist.id, operation.playlist);
            break;
          case "delete-playlist":
            snapshotPlaylists();
            this.playlists.delete(operation.id);
            break;
          case "put-folder":
            snapshotFolders();
            this.folders.set(operation.folder.id, operation.folder);
            break;
          case "delete-folder":
            snapshotFolders();
            this.folders.delete(operation.id);
            break;
          case "write-settings":
            snapshotSettings();
            // Onto `this.settings`, not onto the snapshot: two patches buffered
            // in one transaction must compose, and the snapshot is the state
            // *before* the transaction.
            this.settings = applySettingsPatch(this.settings, operation.patch);
            break;
        }
      }
    } catch (error) {
      if (itemsSnapshot) restore(this.items, itemsSnapshot);
      if (progressSnapshot) restore(this.progress, progressSnapshot);
      if (historySnapshot) {
        this.history.length = 0;
        this.history.push(...historySnapshot);
      }
      if (playlistsSnapshot) restore(this.playlists, playlistsSnapshot);
      if (foldersSnapshot) restore(this.folders, foldersSnapshot);
      if (settingsSnapshot) this.settings = settingsSnapshot;
      throw error;
    }
  }
}

type Operation =
  | { readonly kind: "upsert-item"; readonly item: LibraryItem }
  | { readonly kind: "delete-items"; readonly ids: readonly string[] }
  | {
      readonly kind: "set-favourite";
      readonly ids: readonly string[];
      readonly favourite: boolean;
      readonly at: number;
    }
  | { readonly kind: "put-progress"; readonly entries: readonly PlaybackProgress[] }
  | { readonly kind: "delete-progress"; readonly mediaIds: readonly string[] }
  | {
      readonly kind: "append-history";
      readonly entries: readonly HistoryEntry[];
      readonly retain: number;
    }
  | { readonly kind: "delete-history-entry"; readonly id: string }
  | { readonly kind: "clear-history" }
  | { readonly kind: "put-playlist"; readonly playlist: PlaylistDocument }
  | { readonly kind: "delete-playlist"; readonly id: string }
  | { readonly kind: "put-folder"; readonly folder: LibraryFolder }
  | { readonly kind: "delete-folder"; readonly id: string }
  | { readonly kind: "write-settings"; readonly patch: LibrarySettingsPatch };

function paginateAll<T>(all: readonly T[], request: { page?: PageRequest }): Page<T> {
  const resolved = resolvePageRequest(request.page ?? {});
  return pageOf(all.slice(resolved.offset, resolved.offset + resolved.limit), all.length, resolved);
}

/** Replace a map's contents in place, so held references stay valid. */
function restore<K, V>(target: Map<K, V>, snapshot: Map<K, V>): void {
  target.clear();
  for (const [key, value] of snapshot) target.set(key, value);
}
