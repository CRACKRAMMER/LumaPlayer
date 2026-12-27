/**
 * The repository layer: the storage contract, its query vocabulary, and the
 * in-memory reference implementation.
 *
 * The platform backends are elsewhere by design — `IndexedDbLibraryRepository`
 * on the web and `SqliteLibraryRepository` on the desktop both live in
 * `@luma/platform`, which is the only package allowed to know that IndexedDB or
 * a Rust process exists. This package must build and test without either.
 */

export type {
  ContinueWatchingEntry,
  ContinueWatchingOptions,
  LibraryRepository,
  LibraryTransaction,
} from "./contract";

export {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  emptyPage,
  pageOf,
  paginate,
  resolvePageRequest,
} from "./paging";
export type { Page, PageRequest, ResolvedPageRequest } from "./paging";

export {
  DEFAULT_ITEM_SORT,
  compareHistory,
  compareItems,
  comparePlaylists,
  compareProgress,
  compileItemFilter,
  continueWatchingQuery,
  isContinueWatchingRow,
  itemSearchText,
  matchesHistoryQuery,
  matchesItemQuery,
  matchesProgressQuery,
} from "./query";
export type {
  HistoryQuery,
  HistorySort,
  LibraryItemQuery,
  LibraryItemSort,
  MissingFilter,
  PlaylistQuery,
  PlaylistSort,
  ProgressQuery,
  ProgressSort,
} from "./query";

export { MemoryLibraryRepository } from "./memory";
export type { MemoryLibraryRepositoryOptions } from "./memory";
