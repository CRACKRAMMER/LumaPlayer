/**
 * `LibraryRepository` — the storage contract (§ 三十一).
 *
 * The repository is where "the same library logic runs on the web and on the
 * desktop" is either true or a slogan. Three properties make it true:
 *
 *  1. **Everything is async and returns values, not callbacks.** The SQLite
 *     implementation runs in Rust behind an IPC boundary; a synchronous signature
 *     would be unimplementable there, and a callback-based one cannot cross the
 *     boundary at all.
 *  2. **Every collection read is paged and sorted by a named order.** No method
 *     returns "all items". A library of 50 000 files cannot be materialised to
 *     render a grid, and the desktop cannot serialise it over IPC.
 *  3. **Mutations are batched, and the ones that must be atomic go through
 *     `transaction`.** A scan writes hundreds of rows and updates the folder's
 *     `lastScanAt`; if half of it lands, the next scan re-probes work it already
 *     did and the folder claims a scan that never finished.
 *
 * ## What this interface deliberately does not do
 *
 *  - **It does not know the schema.** There is no "items table", no key prefix,
 *    no index hint. The item id is the media identity, which is the one thing
 *    every backend needs, and everything else is the backend's own business.
 *  - **It does not apply the domain rules.** Whether a row belongs in Continue
 *    Watching is `isResumable`; the storage half of that question is the
 *    `ProgressQuery` it is given. A rule implemented once per backend is a rule
 *    that will disagree with itself.
 *  - **It does not resolve identity.** Sources arrive canonicalised, built by
 *    `librarySourceFromLocation`. Canonicalising inside every backend would be
 *    the same code in three places, and the one that got it wrong would produce
 *    the duplicate rows the whole design exists to prevent.
 *
 * ## Transactions
 *
 * `transaction` hands the caller a write-only session: `tx` buffers mutations
 * and the repository applies them as one unit when the callback resolves. A
 * thrown error discards them.
 *
 * It is write-only on purpose. A transaction that could also read would have to
 * promise read-your-own-writes, and that promise is not cheaply keepable on the
 * two backends that matter: IndexedDB transactions auto-commit as soon as the
 * microtask queue drains (so an `await` inside one ends it), and the SQLite
 * implementation's transaction lives in Rust. Requiring reads to happen before
 * the write session is a constraint the domain actually satisfies — every
 * mutation here is computed from data the caller already read — and it keeps the
 * contract honest on both platforms instead of documenting a promise that only
 * one backend keeps.
 */

import type { HistoryEntry } from "../history";
import type { LibraryFolder } from "../library-folder";
import type { LibraryItem } from "../media-item";
import type { PlaybackProgress, ProgressRules } from "../progress";
import type { PlaylistDocument, PlaylistSummary } from "../playlist";
import type { LibrarySettingsPatch, SettingsRecord } from "../settings/settings";
import type { Page, PageRequest } from "./paging";
import type { HistoryQuery, LibraryItemQuery, PlaylistQuery, ProgressQuery } from "./query";

/** A Continue Watching row: the item and where the user got to in it. */
export interface ContinueWatchingEntry {
  readonly item: LibraryItem;
  readonly progress: PlaybackProgress;
}

/** Options for the joined Continue Watching read. */
export interface ContinueWatchingOptions {
  readonly rules?: ProgressRules;
  readonly text?: string;
  readonly sort?: LibraryItemQuery["sort"];
  /** Omit rows whose item a scan could not find. Defaults to `true`. */
  readonly excludeMissing?: boolean;
  readonly page?: PageRequest;
}

export interface LibraryRepository {
  // --- Items ---------------------------------------------------------------

  getItem(id: string): Promise<LibraryItem | undefined>;

  /** Batch read, for resolving a page of playlist entries without N round trips. */
  getItems(ids: readonly string[]): Promise<readonly LibraryItem[]>;

  listItems(query?: LibraryItemQuery): Promise<Page<LibraryItem>>;

  /**
   * Optional fast-path reading every item (including missing) belonging to one
   * folder in a single indexed pass, avoiding $O(N^2)$ offset pagination during
   * scans and folder removal.
   */
  listItemsByFolder?(folderId: string): Promise<readonly LibraryItem[]>;

  /**
   * Count matching items without materialising them.
   *
   * Separate from `listItems` because the sidebar shows a count per section and
   * fetching a page of items to measure its length would be wrong as well as
   * slow: the length of a page is the page size.
   */
  countItems(query?: LibraryItemQuery): Promise<number>;

  /**
   * Insert or replace items, keyed by id.
   *
   * Replace, not merge: the caller computed the merged item (see
   * `mergeScannedItem`), and a backend that merged would have to know which
   * fields a scan may update, which is a domain rule.
   *
   * Implementations must apply a batch atomically — a half-written batch is
   * visible to a concurrent read as a library that lost half its files.
   */
  upsertItems(items: readonly LibraryItem[]): Promise<void>;

  /**
   * Remove items.
   *
   * Progress and history are deliberately left alone: they are keyed by media
   * identity, so re-adding the same file restores its resume position and its
   * place in history. Losing a user's resume position because they removed a
   * folder from the library and added it back is the kind of data loss that has
   * no visible cause. `LibraryService.purgeMedia` is the explicit destructive
   * path for the privacy case.
   */
  deleteItems(ids: readonly string[]): Promise<void>;

  setFavourite(ids: readonly string[], favourite: boolean, at: number): Promise<void>;

  // --- Progress ------------------------------------------------------------

  getProgress(mediaId: string): Promise<PlaybackProgress | undefined>;

  getProgressBatch(mediaIds: readonly string[]): Promise<readonly PlaybackProgress[]>;

  listProgress(query?: ProgressQuery): Promise<Page<PlaybackProgress>>;

  /** Upsert one or more progress rows in a single write. */
  putProgress(entries: readonly PlaybackProgress[]): Promise<void>;

  /** Drop resume data for these media. Used by `purgeMedia`, not by deletion. */
  deleteProgress(mediaIds: readonly string[]): Promise<void>;

  /**
   * Items with their progress, joined.
   *
   * A join rather than two reads: the alternative is fetching a page of progress
   * rows and then a page of items, which costs an extra round trip per page and
   * cannot sort by a field of the *other* set (the order Continue Watching wants
   * is `lastPlayedAt`, which lives on the progress row).
   *
   * The rows returned are already filtered by `isResumable`, so a caller cannot
   * forget the rule and get an item that finished last week.
   */
  listContinueWatching(options?: ContinueWatchingOptions): Promise<Page<ContinueWatchingEntry>>;

  // --- History -------------------------------------------------------------

  /**
   * Append play events, newest first on read.
   *
   * `retain` bounds the log: the backend drops the oldest entries beyond it, in
   * the same write. Doing it as a parameter rather than as a separate "trim"
   * call means the log can never be temporarily unbounded, and a backend that
   * implements it with a single `DELETE ... NOT IN (SELECT ... LIMIT n)` does it
   * without loading the log.
   */
  appendHistory(entries: readonly HistoryEntry[], options?: { retain?: number }): Promise<void>;

  listHistory(query?: HistoryQuery): Promise<Page<HistoryEntry>>;

  deleteHistoryEntry(id: string): Promise<void>;

  /** Clear All (§ 三十五). The only path that removes history in bulk. */
  clearHistory(): Promise<void>;

  // --- Playlists -----------------------------------------------------------

  getPlaylist(id: string): Promise<PlaylistDocument | undefined>;

  /** Summaries, not documents: the list view renders a name and a count. */
  listPlaylists(query?: PlaylistQuery): Promise<Page<PlaylistSummary>>;

  putPlaylist(playlist: PlaylistDocument): Promise<void>;

  deletePlaylist(id: string): Promise<void>;

  // --- Folders -------------------------------------------------------------

  listFolders(): Promise<readonly LibraryFolder[]>;

  putFolder(folder: LibraryFolder): Promise<void>;

  deleteFolder(id: string): Promise<void>;

  // --- Settings ------------------------------------------------------------

  /**
   * The raw settings bag, exactly as stored.
   *
   * Raw rather than coerced: the repository does not own the settings schema,
   * and a backend that "helpfully" applied defaults would discard the keys a
   * newer version wrote — which is what makes a downgrade lose data. The caller
   * runs `coerceLibrarySettings` over it.
   */
  readSettings(): Promise<SettingsRecord>;

  /** Merge a patch into the stored bag. Unknown keys are preserved. */
  writeSettings(patch: LibrarySettingsPatch): Promise<SettingsRecord>;

  // --- Atomicity -----------------------------------------------------------

  transaction<T>(work: (tx: LibraryTransaction) => Promise<T>): Promise<T>;

  // --- Maintenance ---------------------------------------------------------

  /**
   * Remove everything the repository holds.
   *
   * Used by "clear all data" and by tests. It is the only method with no
   * equivalent in the UI's normal operation, which is why it is spelled out
   * rather than implied by a `deleteItems` with an empty filter.
   */
  clear(): Promise<void>;
}

/**
 * The write-only session a transaction hands out.
 *
 * The methods are synchronous because they only append to a buffer: there is no
 * IO to await inside a transaction on either backend, and an `async` signature
 * would invite a caller to `await` something mid-transaction — which, on
 * IndexedDB, silently commits it early.
 */
export interface LibraryTransaction {
  upsertItems(items: readonly LibraryItem[]): void;
  deleteItems(ids: readonly string[]): void;
  setFavourite(ids: readonly string[], favourite: boolean, at: number): void;
  putProgress(entries: readonly PlaybackProgress[]): void;
  deleteProgress(mediaIds: readonly string[]): void;
  appendHistory(entries: readonly HistoryEntry[], options?: { retain?: number }): void;
  deleteHistoryEntry(id: string): void;
  clearHistory(): void;
  putPlaylist(playlist: PlaylistDocument): void;
  deletePlaylist(id: string): void;
  putFolder(folder: LibraryFolder): void;
  deleteFolder(id: string): void;
  writeSettings(patch: LibrarySettingsPatch): void;
}
