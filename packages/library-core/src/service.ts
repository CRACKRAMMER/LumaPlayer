/**
 * `LibraryService` — the rules, over whatever repository it is given.
 *
 * The package's shape is: pure modules decide (progress, history, playlists,
 * scan diffs), the repository stores, and this class is the only place the two
 * meet. It exists so that a rule cannot be skipped by calling the repository
 * directly from a screen: the counterpart to `LibraryRepository` is not a UI, it
 * is this, and everything that would otherwise have to be remembered at each
 * call site lives here.
 *
 * Three rules in particular are enforced here rather than in a backend:
 *
 *  1. **History privacy.** `recordPlay` is the only path that appends to the
 *     log, and it consults the setting first. A backend that implemented the
 *     toggle itself would be a second place for it to be wrong, and the wrong
 *     direction here is recording something the user asked not to record.
 *  2. **Deletion is not destruction.** Removing items keeps progress and
 *     history; `purgeMedia` is the explicit destructive operation. See
 *     `removeItems`.
 *  3. **Progress rows are derived from reports, never written by a caller.**
 *     `reportProgress` runs the update through the rules; there is no
 *     `putProgress` on this class, so a screen cannot store a `finished` flag it
 *     computed itself.
 *
 * Settings are read through this class rather than by each caller because every
 * rule above depends on them, and because reading them per call would make a
 * grid render do a settings read per row. The cache is refreshed by every write
 * and can be refreshed explicitly for a change made by another window.
 */

import type { Clock } from "./clock";
import {
  historyPrivacy,
  recentlyPlayed,
  recordPlay,
  type HistoryEntry,
  type HistoryPlay,
  type HistoryPolicy,
  type HistoryPrivacy,
} from "./history";
import {
  isInsideFolder,
  libraryFolderFromPath,
  type LibraryFolder,
  type LibraryFolderInit,
} from "./library-folder";
import {
  createLibraryItem,
  type LibraryItem,
  type LibraryItemKind,
  type LibrarySource,
} from "./media-item";
import {
  applyProgressUpdate,
  emptyProgress,
  markUnwatched,
  markWatched,
  normaliseProgressRules,
  resumeOffer,
  type PlaybackProgress,
  type ProgressRules,
  type ProgressUpdate,
  type ResumeOffer,
} from "./progress";
import {
  addPlaylistItems,
  createPlaylistDocument,
  describePlaylist,
  exportPlaylistDocument,
  importPlaylistDocument,
  movePlaylistItem,
  movePlaylistItemTo,
  playlistSummary as summarisePlaylist,
  removePlaylistItem,
  removePlaylistItems,
  renamePlaylist,
  reorderPlaylist,
  type CreatePlaylistOptions,
  type ExportPlaylistOptions,
  type ImportedPlaylist,
  type ImportPlaylistOptions,
  type PlaylistDocument,
  type PlaylistItemInit,
  type PlaylistSummary,
} from "./playlist";
import type {
  ContinueWatchingEntry,
  ContinueWatchingOptions,
  LibraryRepository,
} from "./repository";
import { isContinueWatchingRow, MAX_PAGE_LIMIT, type Page } from "./repository";
import type { HistoryQuery, LibraryItemQuery, PlaylistQuery } from "./repository";
import { coerceLibrarySettings } from "./settings";
import type { LibrarySettings, LibrarySettingsPatch, SettingsRecord } from "./settings";

export interface LibraryServiceOptions {
  /**
   * Time source. Injected so a test can assert "played 30 seconds ago" without
   * waiting, and so a resumed session on a device with a wrong clock cannot make
   * every item look newly played.
   */
  readonly clock: Clock;
  /** Called only after changes to the history setting reach storage. */
  readonly onHistoryChange?: (enabled: boolean) => void;
}

export class LibraryService {
  private readonly repository: LibraryRepository;
  private readonly clock: Clock;
  private readonly onHistoryChange: LibraryServiceOptions["onHistoryChange"];

  /**
   * Cached settings, and the repair report that came with them.
   *
   * `undefined` means "not read yet", which is distinct from "read and empty":
   * an install with no stored settings must still get the defaults, but a
   * settings read that *failed* must not be mistaken for one that succeeded.
   */
  private cached?: { settings: LibrarySettings; repaired: readonly string[] };
  /** Serialises read-modify-write operations so rapid UI edits cannot overwrite each other. */
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(repository: LibraryRepository, options: LibraryServiceOptions) {
    this.repository = repository;
    this.clock = options.clock;
    this.onHistoryChange = options.onHistoryChange;
  }

  private serialiseWrite<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(work, work);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // --- Settings ------------------------------------------------------------

  /**
   * The settings in force, coerced.
   *
   * Cached for the lifetime of one service instance, refreshed by every write.
   * A second window's change is picked up by `refreshSettings` rather than by
   * polling, because polling a settings record once per row render is exactly
   * the cost the cache exists to avoid.
   */
  async settings(): Promise<LibrarySettings> {
    return (await this.settingsWithReport()).settings;
  }

  /** Settings plus the fields that had to be repaired, for a one-time notice. */
  async settingsWithReport(): Promise<{ settings: LibrarySettings; repaired: readonly string[] }> {
    if (this.cached === undefined) {
      const result = coerceLibrarySettings(await this.repository.readSettings());
      // A concurrent settings write may already have installed a newer value.
      this.cached ??= result;
    }
    return this.cached;
  }

  /** The completion and not-started rules implied by the settings. */
  async progressRules(): Promise<ProgressRules> {
    const settings = await this.settings();
    return normaliseProgressRules({
      completionThreshold: settings.completionThreshold,
      nearStartSeconds: settings.nearStartSeconds,
      nearStartRatio: settings.nearStartRatio,
    });
  }

  async updateSettings(patch: LibrarySettingsPatch): Promise<LibrarySettings> {
    return this.serialiseWrite(async () => {
      const record = await this.repository.writeSettings(patch);
      // Re-coerce from the record the repository returned, not from the patch:
      // the repository is the one that knows what was actually stored, and a
      // patch carrying a value out of range must be reported as repaired here
      // rather than accepted into the cache and clamped later by a different path.
      this.cached = coerceLibrarySettings(record);
      if (patch["playbackHistoryEnabled"] !== undefined) {
        this.onHistoryChange?.(this.cached.settings.playbackHistoryEnabled);
      }
      return this.cached.settings;
    });
  }

  /** Drop the cache so the next read sees another window's write. */
  invalidateSettings(): void {
    this.cached = undefined;
  }

  private async historyPolicy(): Promise<HistoryPolicy> {
    const settings = await this.settings();
    return {
      enabled: settings.playbackHistoryEnabled,
      maxEntries: settings.historyRetention,
    };
  }

  // --- Playback ------------------------------------------------------------

  /**
   * Apply a player report to the resume row.
   *
   * Deliberately does *not* append to history: a player reports progress a few
   * times a second, and a log with an entry per tick is not a history. Recording
   * a play is `recordPlay`, which the app calls once, when playback starts.
   *
   * The previous row is read first because two fields of the stored row are
   * inputs to the rules: the duration a player has momentarily lost, and whether
   * the item was already finished (which the update recomputes rather than
   * inheriting).
   */
  /**
   * Remember a directly opened file or URL as a standalone library item
   * (`folderId: undefined`) so it remains replayable across restarts and
   * appears in Continue Watching. Preserves any existing folder-scanned item.
   */
  async rememberOpenedSource(
    source: LibrarySource,
    options: {
      readonly title?: string;
      readonly kind?: LibraryItemKind;
      readonly duration?: number;
    } = {},
  ): Promise<LibraryItem> {
    return this.serialiseWrite(async () => {
      const existing = await this.repository.getItem(source.id);
      if (existing !== undefined) {
        if (
          options.duration !== undefined &&
          Number.isFinite(options.duration) &&
          options.duration > 0 &&
          existing.facts.duration === undefined
        ) {
          const updated: LibraryItem = {
            ...existing,
            facts: { ...existing.facts, duration: options.duration },
            updatedAt: this.clock(),
          };
          await this.repository.upsertItems([updated]);
          return updated;
        }
        return existing;
      }

      const item = createLibraryItem(
        {
          source,
          ...(options.kind === undefined ? {} : { kind: options.kind }),
          metadata: { title: options.title?.trim() || source.displayName },
          facts: {
            probedAt: this.clock(),
            videoTrackCount: options.kind === "audio" ? 0 : 1,
            audioTrackCount: options.kind === "image" ? 0 : 1,
            subtitleTrackCount: 0,
            chapterCount: 0,
            hasArtwork: false,
            ...(options.duration !== undefined &&
            Number.isFinite(options.duration) &&
            options.duration > 0
              ? { duration: options.duration }
              : {}),
          },
        },
        this.clock,
      );
      await this.repository.upsertItems([item]);
      return item;
    });
  }

  async reportProgress(update: ProgressUpdate): Promise<PlaybackProgress> {
    return this.serialiseWrite(async () => {
      const [previous, rules] = await Promise.all([
        this.repository.getProgress(update.mediaId),
        this.progressRules(),
      ]);

      const next = applyProgressUpdate(previous, update, rules, this.clock);
      await this.repository.putProgress([next]);
      return next;
    });
  }

  async recordPlay(
    play: HistoryPlay,
    options: { readonly update?: Omit<ProgressUpdate, "mediaId"> } = {},
  ): Promise<HistoryEntry | undefined> {
    return this.serialiseWrite(async () => {
      const [policy, item] = await Promise.all([
        this.historyPolicy(),
        this.repository.getItem(play.mediaId),
      ]);

      let progress: PlaybackProgress | undefined;
      if (options.update !== undefined) {
        const [previous, rules] = await Promise.all([
          this.repository.getProgress(play.mediaId),
          this.progressRules(),
        ]);
        progress = applyProgressUpdate(
          previous,
          { mediaId: play.mediaId, ...options.update },
          rules,
          this.clock,
        );
        await this.repository.putProgress([progress]);
      } else {
        progress = await this.repository.getProgress(play.mediaId);
      }

      const entry = recordPlay(
        {
          ...play,
          title: play.title || item?.metadata.title || play.mediaId,
          ...(play.artist === undefined && item?.metadata.artist !== undefined
            ? { artist: item.metadata.artist }
            : {}),
          ...(play.kind === undefined && item !== undefined ? { kind: item.kind } : {}),
          ...(play.duration === undefined && item?.facts.duration !== undefined
            ? { duration: item.facts.duration }
            : {}),
          ...(play.position === undefined && progress !== undefined
            ? { position: progress.position }
            : {}),
          ...(play.completed === undefined && progress !== undefined
            ? { completed: progress.finished }
            : {}),
        },
        policy,
        this.clock(),
      );

      if (entry === undefined) return undefined;
      await this.repository.appendHistory([entry], { retain: policy.maxEntries });
      return entry;
    });
  }

  async markWatched(mediaId: string): Promise<PlaybackProgress | undefined> {
    return this.serialiseWrite(async () => {
      const [previous, rules, item] = await Promise.all([
        this.repository.getProgress(mediaId),
        this.progressRules(),
        this.repository.getItem(mediaId),
      ]);

      if (previous === undefined && item === undefined) return undefined;

      const base =
        previous ?? withDuration(emptyProgress(mediaId, this.clock), item?.facts.duration);
      const next = markWatched(base, this.clock, rules);
      await this.repository.putProgress([next]);
      return next;
    });
  }

  async markUnwatched(mediaId: string): Promise<void> {
    return this.serialiseWrite(async () => {
      const previous = await this.repository.getProgress(mediaId);
      if (previous === undefined) {
        await this.repository.deleteProgress([mediaId]);
        return;
      }
      await this.repository.putProgress([markUnwatched(previous, this.clock)]);
    });
  }

  /** Forget where the user was, without touching history or the item. */
  async clearProgress(mediaId: string): Promise<void> {
    return this.serialiseWrite(async () => {
      await this.repository.deleteProgress([mediaId]);
    });
  }

  async getProgressBatch(ids: readonly string[]) {
    return this.repository.getProgressBatch(ids);
  }

  async getProgress(mediaId: string): Promise<PlaybackProgress | undefined> {
    return this.repository.getProgress(mediaId);
  }

  /** What to offer when opening an item, or `undefined` when there is nothing worth offering. */
  async resumeOffer(mediaId: string): Promise<ResumeOffer | undefined> {
    const [progress, rules] = await Promise.all([
      this.repository.getProgress(mediaId),
      this.progressRules(),
    ]);
    return resumeOffer(progress, rules);
  }

  /** Apply the current playback rules before sorting and paging the joined rows. */
  async continueWatchingPage(
    options: ContinueWatchingOptions = {},
  ): Promise<Page<ContinueWatchingEntry>> {
    const rules = await this.progressRules();
    const page = await this.repository.listContinueWatching({
      ...options,
      rules,
      page: options.page ?? { limit: 50 },
    });
    return {
      ...page,
      items: page.items.filter((entry) => isContinueWatchingRow(entry.progress, rules)),
    };
  }

  async continueWatching(
    options: ContinueWatchingOptions = {},
  ): Promise<readonly ContinueWatchingEntry[]> {
    return (await this.continueWatchingPage(options)).items;
  }

  // --- History -------------------------------------------------------------

  async historyPage(query: HistoryQuery = {}) {
    return this.repository.listHistory(query);
  }

  async itemsById(ids: readonly string[]) {
    return this.repository.getItems(ids);
  }

  async history(query: HistoryQuery = {}): Promise<readonly HistoryEntry[]> {
    const page = await this.repository.listHistory(query);
    return page.items;
  }

  /**
   * One row per media, newest first.
   *
   * Reads a window rather than the whole log and collapses it in memory: the
   * collapsed list is short (the sidebar shows a handful of items) but which
   * entries collapse depends on the newest ones, so a store cannot page the
   * distinct list without a grouping index per sort order. The window is
   * bounded, so the cost is a bounded read.
   */
  async recentlyPlayedList(limit = 20): Promise<readonly HistoryEntry[]> {
    if (limit <= 0) return [];
    // Over-fetch: a user who replayed one album ten times needs more than
    // `limit` rows scanned before `limit` distinct media are found. Bounded at
    // 10x so a pathological log cannot turn a sidebar render into a scan.
    const window = Math.min(5_000, limit * 10);
    const entries = await this.history({ sort: "played-desc", page: { limit: window } });
    return recentlyPlayed(entries, limit);
  }

  async clearHistoryEntry(id: string): Promise<void> {
    await this.repository.deleteHistoryEntry(id);
  }

  async clearHistory(): Promise<void> {
    await this.serialiseWrite(() => this.repository.clearHistory());
  }

  /** The privacy policy as a value, for the settings panel and for tests. */
  async historySettings(): Promise<HistoryPrivacy> {
    return historyPrivacy(await this.historyPolicy());
  }

  /**
   * Turn recording on or off.
   *
   * Only the setting changes. Existing entries are kept and remain readable —
   * see `historyPrivacy` — so this is never a destructive call, whatever the
   * direction.
   */
  async setHistoryEnabled(enabled: boolean): Promise<void> {
    await this.updateSettings({ playbackHistoryEnabled: enabled });
  }

  // --- Items ---------------------------------------------------------------

  /** Store items a scan or an import produced, in one write. */
  async saveItems(items: readonly LibraryItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.repository.upsertItems(items);
  }

  async item(id: string): Promise<LibraryItem | undefined> {
    return this.repository.getItem(id);
  }

  async items(query: LibraryItemQuery = {}) {
    return this.repository.listItems(query);
  }

  async itemCount(query: LibraryItemQuery = {}): Promise<number> {
    return this.repository.countItems(query);
  }

  /**
   * Remove items from the library.
   *
   * **Progress and history are kept.** They are keyed by media identity, which
   * is derived from the location, so re-adding the same folder restores every
   * resume position and the History page keeps its rows. The alternative —
   * cascading the delete — loses data the user never asked to lose through an
   * action ("remove this folder") whose visible meaning is about the *list*.
   *
   * `purgeMedia` is the explicit destructive path, and the UI's "remove and
   * forget" wording is what should call it.
   */
  async removeItems(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.repository.deleteItems(ids);
  }

  /**
   * Forget everything about these media: the library rows, the resume
   * positions, and every history entry that mentions them.
   *
   * This is the privacy operation, so it is deliberately one call from one
   * place: a "remove from library" that left history behind would be a
   * surprising place to find a record of something the user thought they
   * removed.
   */
  async purgeMedia(mediaIds: readonly string[]): Promise<void> {
    if (mediaIds.length === 0) return;

    const entryIds = await matchingIds((page) => this.repository.listHistory({ mediaIds, page }));

    await this.repository.transaction(async (tx) => {
      tx.deleteItems(mediaIds);
      tx.deleteProgress(mediaIds);
      for (const id of entryIds) tx.deleteHistoryEntry(id);
    });
  }

  async setFavourite(ids: readonly string[], favourite: boolean): Promise<void> {
    if (ids.length === 0) return;
    await this.repository.setFavourite(ids, favourite, this.clock());
  }

  /**
   * Flip one item's favourite flag.
   *
   * Reads before writing so the toggle is idempotent against a stale UI: the
   * caller says "toggle", not "set true", and the flag is computed from the
   * stored row rather than from what the row looked like when it was rendered.
   */
  async toggleFavourite(id: string): Promise<boolean> {
    return this.serialiseWrite(async () => {
      const item = await this.repository.getItem(id);
      if (item === undefined) return false;
      const next = !item.favourite;
      await this.repository.setFavourite([id], next, this.clock());
      return next;
    });
  }

  async favourites(query: Omit<LibraryItemQuery, "favourite"> = {}) {
    return this.repository.listItems({ ...query, favourite: true });
  }

  // --- Folders -------------------------------------------------------------

  /**
   * Add a library folder (§ 二十九).
   *
   * The id is derived from the canonical path, so adding the same folder twice
   * returns the existing root rather than creating a second one that would scan
   * the same files and disagree about `lastScanAt`.
   */
  async addFolder(path: string, init: LibraryFolderInit = {}): Promise<LibraryFolder | undefined> {
    return this.serialiseWrite(async () => {
      const folder = libraryFolderFromPath(path, this.clock, init);
      if (folder === undefined) return undefined;
      const existing = (await this.repository.listFolders()).find((root) => root.id === folder.id);
      if (existing) return existing;
      await this.repository.putFolder(folder);
      return folder;
    });
  }

  async folders(): Promise<readonly LibraryFolder[]> {
    return this.repository.listFolders();
  }

  /** The folder a path belongs to, for a scan that must attribute its findings. */
  async folderForPath(path: string): Promise<LibraryFolder | undefined> {
    const folders = await this.repository.listFolders();
    // Longest root first, so a folder nested inside another wins: a library
    // added at `/media` and a second at `/media/films` must attribute a file in
    // `films` to `films`, which is the one the user added for it.
    const sorted = [...folders].sort((a, b) => b.path.length - a.path.length);
    return sorted.find((folder) => isInsideFolder(folder, path));
  }

  async removeFolder(id: string): Promise<void> {
    await this.repository.deleteFolder(id);
  }

  /** Detach a root and its catalogue, preserving progress and history for re-adds. */
  async detachFolder(folderId: string): Promise<void> {
    const ids =
      this.repository.listItemsByFolder !== undefined
        ? (await this.repository.listItemsByFolder(folderId)).map((item) => item.id)
        : await matchingIds((page) =>
            this.repository.listItems({ folderId, missing: "include", page }),
          );
    await this.repository.transaction(async (tx) => {
      tx.deleteItems(ids);
      tx.deleteFolder(folderId);
    });
  }

  // --- Playlists -----------------------------------------------------------

  async playlists(query: PlaylistQuery = {}) {
    return this.repository.listPlaylists(query);
  }

  /** Both playlist selectors need to reach every user list. */
  async playlistSummaries(): Promise<readonly PlaylistSummary[]> {
    const summaries: PlaylistSummary[] = [];
    for (;;) {
      const page = await this.playlists({
        page: { limit: MAX_PAGE_LIMIT, offset: summaries.length },
      });
      summaries.push(...page.items);
      if (!page.hasMore || page.items.length === 0) return summaries;
    }
  }

  async playlist(id: string): Promise<PlaylistDocument | undefined> {
    return this.repository.getPlaylist(id);
  }

  async createPlaylist(options: CreatePlaylistOptions): Promise<PlaylistDocument> {
    const document = createPlaylistDocument(options, this.clock);
    await this.repository.putPlaylist(document);
    return document;
  }

  /**
   * Read an existing playlist, apply a pure edit, write it back.
   *
   * Every playlist mutation goes through here so that the read-modify-write
   * sequence exists once. The edit functions in `playlist.ts` are pure and
   * return the same object when nothing changed, which is what makes a no-op
   * edit — dropping a row on itself — cost no write at all.
   */
  async editPlaylist(
    id: string,
    edit: (playlist: PlaylistDocument) => PlaylistDocument,
  ): Promise<PlaylistDocument | undefined> {
    return this.serialiseWrite(async () => {
      const current = await this.repository.getPlaylist(id);
      if (current === undefined) return undefined;
      const next = edit(current);
      if (next !== current) await this.repository.putPlaylist(next);
      return next;
    });
  }

  async renamePlaylist(id: string, name: string): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) => renamePlaylist(playlist, name, this.clock));
  }

  async describePlaylist(id: string, description: string): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) => describePlaylist(playlist, description, this.clock));
  }

  async addPlaylistItems(
    id: string,
    items: readonly PlaylistItemInit[],
  ): Promise<{ playlist: PlaylistDocument; rejected: readonly string[] } | undefined> {
    return this.serialiseWrite(async () => {
      const current = await this.repository.getPlaylist(id);
      if (current === undefined) return undefined;
      const result = addPlaylistItems(current, items, this.clock);
      if (result.playlist !== current) await this.repository.putPlaylist(result.playlist);
      return result;
    });
  }

  async removePlaylistItem(id: string, itemId: string): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) => removePlaylistItem(playlist, itemId, this.clock));
  }

  async removePlaylistItems(
    id: string,
    itemIds: readonly string[],
  ): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) => removePlaylistItems(playlist, itemIds, this.clock));
  }

  /**
   * Drag-reorder. `toIndex` is the index in the resulting array — see
   * `movePlaylistItem` for why that is the meaning a drop indicator wants.
   */
  async movePlaylistItem(
    id: string,
    fromIndex: number,
    toIndex: number,
  ): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) =>
      movePlaylistItem(playlist, fromIndex, toIndex, this.clock),
    );
  }

  async movePlaylistItemTo(
    id: string,
    itemId: string,
    toIndex: number,
  ): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) =>
      movePlaylistItemTo(playlist, itemId, toIndex, this.clock),
    );
  }

  async reorderPlaylist(
    id: string,
    orderedIds: readonly string[],
  ): Promise<PlaylistDocument | undefined> {
    return this.editPlaylist(id, (playlist) => reorderPlaylist(playlist, orderedIds, this.clock));
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.repository.deletePlaylist(id);
  }

  /** Import an `.m3u`/`.m3u8` document and store it as a playlist. */
  async importPlaylist(
    text: string,
    options: ImportPlaylistOptions = {},
  ): Promise<ImportedPlaylist> {
    const imported = importPlaylistDocument(text, options, this.clock);
    if (imported.rejected === undefined) {
      await this.repository.putPlaylist(imported.document);
    }
    return imported;
  }

  /** Serialise a playlist to M3U text. Writes nothing. */
  async exportPlaylist(
    id: string,
    options: ExportPlaylistOptions = {},
  ): Promise<string | undefined> {
    const playlist = await this.repository.getPlaylist(id);
    if (playlist === undefined) return undefined;
    return exportPlaylistDocument(playlist, options);
  }

  async playlistSummary(id: string): Promise<PlaylistSummary | undefined> {
    const playlist = await this.repository.getPlaylist(id);
    if (playlist === undefined) return undefined;
    return summarisePlaylist(playlist);
  }

  // --- Maintenance ---------------------------------------------------------

  /**
   * Wipe everything the repository holds.
   *
   * "Clear all data" in settings, and nothing else: it is not reachable from an
   * item or a folder action, because those are the actions a user performs
   * believing they are removing *a* thing.
   */
  async clearAll(): Promise<void> {
    await this.serialiseWrite(async () => {
      await this.repository.clear();
      this.cached = undefined;
    });
  }
}

/** Collect all matching identities before the first write so offsets cannot shift. */
async function matchingIds(
  read: (page: { limit: number; offset: number }) => Promise<Page<{ id: string }>>,
): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const page = await read({ limit: MAX_PAGE_LIMIT, offset: ids.length });
    for (const row of page.items) ids.push(row.id);
    if (!page.hasMore) return ids;
    if (page.items.length === 0) throw new Error("Incomplete library page");
  }
}

/** A progress row carrying a known duration, for a first-ever mark. */
function withDuration(progress: PlaybackProgress, duration: number | undefined): PlaybackProgress {
  if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return progress;
  return { ...progress, duration };
}
