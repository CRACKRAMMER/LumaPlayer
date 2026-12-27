/**
 * `@luma/library-core` — the library domain.
 *
 * ## What this package is
 *
 * Everything Luma knows about a user's media that is not playback and not
 * storage: what an item *is* (and how two paths become one item), where the user
 * got to in it, what they played, what they saved, what was scanned, what is
 * cached, and what is running in the background.
 *
 * It is headless. There is no React, no DOM, no IndexedDB, no SQLite, no
 * `fs`, and no Tauri in here — storage arrives as a `LibraryRepository` and time
 * arrives as a `Clock`. That is what makes the same rules run on the web and on
 * the desktop instead of being implemented twice and disagreeing: the platform
 * packages (`@luma/platform`) supply the two repository implementations, the
 * filesystem walker and the ffprobe runner, and this package supplies every
 * decision made on top of them.
 *
 * ## How the pieces fit
 *
 *   - **`media-item.ts`** — identity. An item's id *is* media-core's
 *     `mediaIdentity(source)`, computed from a canonicalised location, which is
 *     what makes a re-scan an update rather than a duplicate. Everything else
 *     (progress, history, cache keys, playlist entries) is keyed by that id, so
 *     there is exactly one key space.
 *   - **`repository/`** — the storage contract, its query vocabulary, and the
 *     in-memory reference implementation. Platform backends live elsewhere.
 *   - **`service.ts`** — the rules over a repository: `LibraryService` is the
 *     only place the pure modules and a store meet, so a rule cannot be skipped
 *     by a screen calling the repository directly.
 *   - **`progress.ts`, `history.ts`, `playlist.ts`, `library-folder.ts`** — the
 *     four documents a library is made of, each a pure module with its rules and
 *     its reasoning written next to them.
 *   - **`scan/`** — how the library is built and kept current, including the
 *     incremental change-detection rules and the progress the UI renders.
 *   - **`jobs/`** — one abstraction for every long-running operation, with a
 *     bounded retry policy that is a pure function and a failure record that
 *     cannot be built without saying what failed.
 *   - **`cache/` and `cache-key.ts`** — cache accounting (what to evict, never
 *     what is in use), temp-file lifecycle, and the key policy that keeps a
 *     stale thumbnail from outliving the file it was taken from.
 *   - **`settings/`** — the values every rule above reads, coerced from
 *     untrusted storage rather than trusted.
 *
 * ## Reading this package
 *
 * The comment register is the one `@luma/media-core` established: headers explain
 * *why* a shape is what it is, and each judgement call — the completion
 * threshold, what counts as "near the start", what makes a file changed, what may
 * be evicted — carries its reasoning and the failure mode it avoids. Where a rule
 * could live in two places, the comment says which one owns it and why.
 */

// --- Identity and items ----------------------------------------------------

export {
  canonicalFilePath,
  canonicalLocation,
  canonicalUrl,
  createLibraryItem,
  factsEqual,
  factsFromProbe,
  isLibrarySource,
  isMissing,
  isProbeAudioOnly,
  itemTitle,
  libraryItemIdFor,
  librarySourceFromLocation,
  markItemMissing,
  markItemPresent,
  mergeFavourite,
  mergeScannedItem,
} from "./media-item";
export type {
  LibraryItem,
  LibraryItemDraft,
  LibraryItemKind,
  LibrarySource,
  LibrarySourceInit,
  MediaFacts,
} from "./media-item";

// --- The library's documents ----------------------------------------------

export {
  DEFAULT_COMPLETION_THRESHOLD,
  DEFAULT_NEAR_START_RATIO,
  DEFAULT_NEAR_START_SECONDS,
  DEFAULT_PROGRESS_RULES,
  COMPLETION_THRESHOLD_MAX,
  COMPLETION_THRESHOLD_MIN,
  applyProgressUpdate,
  emptyProgress,
  isFinishedAt,
  isNearStart,
  isResumable,
  isUnknownDuration,
  markUnwatched,
  markWatched,
  normaliseProgressRules,
  progressFraction,
  resumeOffer,
} from "./progress";
export type { PlaybackProgress, ProgressRules, ProgressUpdate, ResumeOffer } from "./progress";

export {
  DEFAULT_HISTORY_POLICY,
  MAX_HISTORY_RETENTION,
  historyPrivacy,
  normaliseRetention,
  recentlyPlayed,
  recordPlay,
} from "./history";
export type {
  HistoryEntry,
  HistoryPlay,
  HistoryPolicy,
  HistoryPrivacy,
  HistorySourceRef,
} from "./history";

export {
  MAX_PLAYLIST_ITEMS,
  MAX_PLAYLIST_NAME_LENGTH,
  addPlaylistItems,
  buildPlaylistItem,
  createPlaylistDocument,
  describePlaylist,
  exportPlaylistDocument,
  importPlaylistDocument,
  movePlaylistItem,
  movePlaylistItemTo,
  normalisePlaylistName,
  playlistSummary,
  removePlaylistItem,
  removePlaylistItems,
  renamePlaylist,
  reorderPlaylist,
  reseatPlaylistItem,
} from "./playlist";
export type {
  CreatePlaylistOptions,
  ExportPlaylistOptions,
  ImportedPlaylist,
  ImportPlaylistOptions,
  PlaylistDocument,
  PlaylistItem,
  PlaylistItemInit,
  PlaylistMutation,
  PlaylistSummary,
} from "./playlist";

export {
  folderNameFromPath,
  isInsideFolder,
  libraryFolderFromPath,
  markFolderScanned,
} from "./library-folder";
export type { LibraryFolder, LibraryFolderInit } from "./library-folder";

// --- Storage ---------------------------------------------------------------

export * from "./repository";

// --- The rules over storage -------------------------------------------------

export { LibraryService } from "./service";
export type { LibraryServiceOptions } from "./service";

// --- Scanning ---------------------------------------------------------------

export * from "./scan";

// --- Background work --------------------------------------------------------

export * from "./jobs";

// --- Cache ------------------------------------------------------------------

export * from "./cache";
export {
  DEFAULT_THUMBNAIL_STEP_SECONDS,
  cacheKeyExtension,
  isCacheKey,
  metadataKey,
  parseCacheKey,
  remuxKey,
  sourceFingerprint,
  thumbnailKey,
  timelinePreviewKey,
  waveformKey,
} from "./cache-key";
export type {
  CacheFingerprint,
  MetadataKeyOptions,
  RemuxKeyOptions,
  ThumbnailKeyOptions,
  TimelinePreviewKeyOptions,
  WaveformKeyOptions,
} from "./cache-key";

// --- Settings ---------------------------------------------------------------

export {
  DEFAULT_LIBRARY_SETTINGS,
  SETTINGS_KEYS,
  SETTINGS_LIMITS,
  applySettingsPatch,
  coerceLibrarySettings,
} from "./settings";
export type {
  CoercedSettings,
  LibrarySettings,
  LibrarySettingsPatch,
  SettingsRecord,
} from "./settings";

// --- Injected time ----------------------------------------------------------

export { createManualClock, createManualScheduler, systemClock, systemScheduler } from "./clock";
export type { Clock, Scheduler, TimerHandle } from "./clock";
