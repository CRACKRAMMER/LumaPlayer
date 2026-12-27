/**
 * Query shapes, and the matchers that define them.
 *
 * A `LibraryRepository` implementation runs on the other side of a process
 * boundary on the desktop: the SQLite one is Rust, reached over IPC. A query is
 * therefore *data*, not a callback — a `filter: (item) => boolean` cannot cross
 * that boundary, and an interface that accepted one would be unimplementable on
 * half the platforms.
 *
 * The consequence is that each query has two halves that must agree:
 *
 *  - a declarative shape a backend can push down (`kind`, `favourite`, an
 *    ordering, a page);
 *  - a matcher — `matchesItemQuery`, `matchesProgressQuery` — for the parts a
 *    store cannot express, used by implementations that cursor through records
 *    (IndexedDB) and by the reference implementation.
 *
 * Both live here, next to each other, so they cannot drift: the reference
 * implementation applies the matcher to everything, and a backend that pushes
 * the whole query down is asserted against the same matcher in the platform
 * package's contract tests.
 *
 * ## Ordering must be total
 *
 * Every comparator ends with a tie-break on id. Without it, two items with the
 * same `addedAt` (a scan writes a batch in one millisecond) have no defined
 * order, and a backend is free to return them differently for page 1 and page 2 —
 * which shows one row twice and hides another. That is a real bug that only
 * appears on a library large enough to page, which is exactly the library nobody
 * tests with.
 */

import { normaliseText } from "@luma/shared";
import type { PlaybackProgress } from "../progress";
import { isResumable, type ProgressRules, DEFAULT_PROGRESS_RULES } from "../progress";
import type { LibraryItem, LibraryItemKind } from "../media-item";
import type { HistoryEntry } from "../history";
import type { PlaylistSummary } from "../playlist";
import type { PageRequest } from "./paging";

// --- Items -----------------------------------------------------------------

export type LibraryItemSort =
  /** Newest addition first — the "Recently Added" row. */
  | "added-desc"
  | "added-asc"
  /** Title, natural-ordered so "Episode 2" precedes "Episode 10". */
  | "title-asc"
  | "title-desc"
  | "updated-desc"
  | "year-desc"
  | "duration-desc"
  | "kind-asc";

export const DEFAULT_ITEM_SORT: LibraryItemSort = "added-desc";

/** What to do about items a scan could not find. See `LibraryItem.missingAt`. */
export type MissingFilter = "exclude" | "include" | "only";

export interface LibraryItemQuery {
  /** Case-insensitive substring over title, artist and album. */
  readonly text?: string;
  readonly kind?: LibraryItemKind;
  readonly favourite?: boolean;
  readonly folderId?: string;
  /** Restrict to specific items, e.g. to resolve a playlist's entries. */
  readonly mediaIds?: readonly string[];
  /**
   * Defaults to `exclude`: the grid shows what is actually there. `only` backs
   * the "missing files" view, which exists so a user can see what a scan lost
   * before deciding whether to remove it.
   */
  readonly missing?: MissingFilter;
  readonly sort?: LibraryItemSort;
  readonly page?: PageRequest;
}

export function matchesItemQuery(item: LibraryItem, query: LibraryItemQuery = {}): boolean {
  const missing = query.missing ?? "exclude";
  if (missing === "exclude" && item.missingAt !== undefined) return false;
  if (missing === "only" && item.missingAt === undefined) return false;

  if (query.kind !== undefined && item.kind !== query.kind) return false;
  if (query.favourite !== undefined && item.favourite !== query.favourite) return false;
  if (query.folderId !== undefined && item.folderId !== query.folderId) return false;
  if (query.mediaIds !== undefined && !query.mediaIds.includes(item.id)) return false;

  if (query.text !== undefined) {
    const needle = normaliseText(query.text).toLowerCase();
    if (needle !== "" && !itemSearchText(item).includes(needle)) return false;
  }

  return true;
}

/**
 * The text a search runs against.
 *
 * Deliberately a fixed, small set of fields rather than everything in
 * `metadata.raw`: a search that matched a random tag would surface results the
 * user cannot see in the row, which reads as a bug in the UI.
 */
export function itemSearchText(item: LibraryItem): string {
  const metadata = item.metadata;
  // Normalised on *both* sides. The needle goes through `normaliseText` in
  // `matchesItemQuery`, so a haystack that kept a scraped title's double space —
  // "A  Movie" is what taggers write — would never match the words a user types.
  return [metadata.title, metadata.artist, metadata.album, metadata.albumArtist]
    .map((part) => (typeof part === "string" ? normaliseText(part) : ""))
    .filter((part) => part !== "")
    .join(" ")
    .toLowerCase();
}

export function compareItems(a: LibraryItem, b: LibraryItem, sort: LibraryItemSort): number {
  const primary = primaryItemComparison(a, b, sort);
  return primary !== 0 ? primary : compareIds(a.id, b.id);
}

function primaryItemComparison(a: LibraryItem, b: LibraryItem, sort: LibraryItemSort): number {
  switch (sort) {
    case "added-desc":
      return b.addedAt - a.addedAt;
    case "added-asc":
      return a.addedAt - b.addedAt;
    case "title-asc":
      return compareTitles(a, b);
    case "title-desc":
      return compareTitles(b, a);
    case "updated-desc":
      return b.updatedAt - a.updatedAt;
    case "year-desc":
      return (b.metadata.year ?? 0) - (a.metadata.year ?? 0);
    case "duration-desc":
      return (b.facts.duration ?? 0) - (a.facts.duration ?? 0);
    case "kind-asc":
      return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  }
}

const TITLE_COLLATOR = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

/**
 * `Intl.Collator` with numeric collation so "Episode 2" sorts before
 * "Episode 10", cached once rather than rebuilding locale collators per comparison.
 */
function compareTitles(a: LibraryItem, b: LibraryItem): number {
  return TITLE_COLLATOR.compare(a.metadata.title, b.metadata.title);
}

/**
 * Precompiled item filter that converts `mediaIds` into a `Set` and normalises
 * the search needle once per query instead of per scanned row.
 */
export function compileItemFilter(
  query: LibraryItemQuery = {},
): (item: LibraryItem) => boolean {
  const missing = query.missing ?? "exclude";
  const mediaIdSet = query.mediaIds === undefined ? undefined : new Set(query.mediaIds);
  const needle = query.text === undefined ? "" : normaliseText(query.text).toLowerCase();

  return (item: LibraryItem): boolean => {
    if (missing === "exclude" && item.missingAt !== undefined) return false;
    if (missing === "only" && item.missingAt === undefined) return false;
    if (query.kind !== undefined && item.kind !== query.kind) return false;
    if (query.favourite !== undefined && item.favourite !== query.favourite) return false;
    if (query.folderId !== undefined && item.folderId !== query.folderId) return false;
    if (mediaIdSet !== undefined && !mediaIdSet.has(item.id)) return false;
    if (needle !== "" && !itemSearchText(item).includes(needle)) return false;
    return true;
  };
}

// --- Progress --------------------------------------------------------------

export type ProgressSort = "last-played-desc" | "last-played-asc" | "progress-desc";

/**
 * The storage-expressible half of Continue Watching.
 *
 * `minPositionSeconds` and `minProgressRatio` implement the not-started rule as
 * a disjunction — a row qualifies if it is past the absolute window *or* past
 * the proportional one — because the rule is `position > min(absolute, ratio *
 * duration)` and `min` distributes over `>` that way. Expressing it as two
 * fields rather than one opaque predicate is what lets a SQL backend write it as
 * `position > ? OR (duration > 0 AND position / duration > ?)`.
 *
 * `isResumable` in `progress.ts` is the authority; `matchesProgressQuery` below
 * is its declarative twin. They must be changed together.
 */
export interface ProgressQuery {
  readonly mediaIds?: readonly string[];
  /** `false` is what Continue Watching asks for; `undefined` means either. */
  readonly finished?: boolean;
  /** Skip rows with no duration (a live stream, or an unprobed item). */
  readonly requireDuration?: boolean;
  readonly minPositionSeconds?: number;
  readonly minProgressRatio?: number;
  readonly sort?: ProgressSort;
  readonly page?: PageRequest;
}

/**
 * Build the query for Continue Watching.
 *
 * Exported so that every surface that needs the list — a home row, a "resume"
 * badge count, a test — builds it the same way, and so the rule lives in one
 * place rather than in the head of whoever writes the next screen.
 */
export function continueWatchingQuery(
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
  page?: PageRequest,
): ProgressQuery {
  return {
    finished: false,
    requireDuration: true,
    minPositionSeconds: rules.nearStartSeconds,
    minProgressRatio: rules.nearStartRatio,
    sort: "last-played-desc",
    ...(page === undefined ? {} : { page }),
  };
}

export function matchesProgressQuery(
  progress: PlaybackProgress,
  query: ProgressQuery = {},
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): boolean {
  if (query.mediaIds !== undefined && !query.mediaIds.includes(progress.mediaId)) return false;
  if (query.finished !== undefined && progress.finished !== query.finished) return false;
  if (
    query.requireDuration === true &&
    (progress.duration === undefined || progress.duration <= 0)
  ) {
    return false;
  }
  if (query.minPositionSeconds !== undefined && query.minProgressRatio !== undefined) {
    // The disjunction mirrors `isNearStart`'s `min(...)`: past *either* window
    // means the user got somewhere.
    const pastAbsolute = progress.position > query.minPositionSeconds;
    const pastRatio =
      progress.duration !== undefined &&
      progress.duration > 0 &&
      progress.position / progress.duration > query.minProgressRatio;
    if (!pastAbsolute && !pastRatio) return false;
  }
  return true;
}

/**
 * The last word on whether a row belongs in Continue Watching.
 *
 * Applied on top of the query by whoever reads it, because the query cannot
 * express "and `finished` is derived rather than stored" or the exact-end guard.
 * Callers that skip it get rows that are technically resumable but should not be
 * offered — which is the bug § 三十四 describes.
 */
export function isContinueWatchingRow(
  progress: PlaybackProgress,
  rules: ProgressRules = DEFAULT_PROGRESS_RULES,
): boolean {
  return isResumable(progress, rules);
}

export function compareProgress(
  a: PlaybackProgress,
  b: PlaybackProgress,
  sort: ProgressSort,
): number {
  const primary =
    sort === "last-played-desc"
      ? b.lastPlayedAt - a.lastPlayedAt
      : sort === "last-played-asc"
        ? a.lastPlayedAt - b.lastPlayedAt
        : b.progress - a.progress;
  return primary !== 0 ? primary : compareIds(a.mediaId, b.mediaId);
}

// --- History ---------------------------------------------------------------

export type HistorySort = "played-desc" | "played-asc";

export interface HistoryQuery {
  readonly text?: string;
  readonly mediaIds?: readonly string[];
  readonly since?: number;
  readonly until?: number;
  readonly sort?: HistorySort;
  readonly page?: PageRequest;
}

export function matchesHistoryQuery(entry: HistoryEntry, query: HistoryQuery = {}): boolean {
  if (query.mediaIds !== undefined && !query.mediaIds.includes(entry.mediaId)) return false;
  const needle = query.text?.trim().toLowerCase();
  if (
    needle &&
    !entry.title.toLowerCase().includes(needle) &&
    !entry.artist?.toLowerCase().includes(needle)
  )
    return false;
  if (query.since !== undefined && entry.playedAt < query.since) return false;
  if (query.until !== undefined && entry.playedAt > query.until) return false;
  return true;
}

export function compareHistory(a: HistoryEntry, b: HistoryEntry, sort: HistorySort): number {
  const primary = sort === "played-asc" ? a.playedAt - b.playedAt : b.playedAt - a.playedAt;
  return primary !== 0 ? primary : compareIds(a.id, b.id);
}

// --- Playlists -------------------------------------------------------------

export type PlaylistSort = "updated-desc" | "created-desc" | "name-asc";

export interface PlaylistQuery {
  readonly sort?: PlaylistSort;
  readonly page?: PageRequest;
}

export function comparePlaylists(
  a: PlaylistSummary,
  b: PlaylistSummary,
  sort: PlaylistSort,
): number {
  const primary =
    sort === "created-desc"
      ? b.createdAt - a.createdAt
      : sort === "name-asc"
        ? TITLE_COLLATOR.compare(a.name, b.name)
        : b.updatedAt - a.updatedAt;
  return primary !== 0 ? primary : compareIds(a.id, b.id);
}

// --- Shared ----------------------------------------------------------------

/**
 * The final tie-break of every comparator, and the reason it exists: a
 * comparator that can return 0 leaves the order of equal rows to the backend,
 * and a backend is free to order them differently for each page.
 */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
