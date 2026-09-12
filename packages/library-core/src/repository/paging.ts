/**
 * Paging.
 *
 * ## Why offset/limit rather than a cursor
 *
 * A media library is read as a grid that scrolls, not as an infinite feed, and
 * both backends express `offset`/`limit` directly: SQLite as `LIMIT ? OFFSET ?`,
 * IndexedDB as `advance(offset)` on a cursor. A cursor would need a
 * backend-specific encoding of the sort key, and every sort order would need its
 * own. The tradeoff is real and worth stating: an offset window shifts when rows
 * are inserted or deleted between two page loads, so a scan finishing mid-scroll
 * can move an item across a page boundary. That is a cosmetic glitch in a grid;
 * a per-backend cursor protocol is a much larger source of bugs than the glitch
 * it removes. The deterministic sort tie-breaks in `query.ts` are what keep the
 * window from shifting *within* one query, which is the case that matters.
 *
 * ## Why the limit is capped
 *
 * `limit` arrives from UI code and, on the desktop, is part of an IPC payload.
 * An uncapped limit turns a mistyped `1e9` into an allocation that kills the
 * WebView, and a "select all" that materialises 50 000 full items is a stall the
 * user experiences as a hang.
 */

/** Rows per page when a caller does not ask for a specific size. */
export const DEFAULT_PAGE_LIMIT = 100;

/**
 * Largest page a caller may request.
 *
 * Above this, a grid is scrolling past what a viewport can render anyway, and
 * the transfer cost (each item carries its metadata) outweighs the round trips
 * it saves.
 */
export const MAX_PAGE_LIMIT = 500;

export interface PageRequest {
  readonly offset?: number;
  readonly limit?: number;
}

/** A page request with both fields resolved to usable numbers. */
export interface ResolvedPageRequest {
  readonly offset: number;
  readonly limit: number;
}

export function resolvePageRequest(request: PageRequest = {}): ResolvedPageRequest {
  return {
    offset: clampOffset(request.offset),
    limit: clampLimit(request.limit),
  };
}

export interface Page<T> {
  readonly items: readonly T[];
  /**
   * Matching rows in total, ignoring paging.
   *
   * Carried on every page because the UI needs it before it can size a scrollbar
   * or decide whether to show "1 024 items". It costs the backend a second count
   * query; that is a documented part of the contract rather than something each
   * implementation decides, so a grid never shows a count that is right on one
   * platform and absent on the other.
   */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
}

export function pageOf<T>(
  items: readonly T[],
  total: number,
  request: ResolvedPageRequest,
): Page<T> {
  return {
    items,
    total,
    offset: request.offset,
    limit: request.limit,
    hasMore: request.offset + items.length < total,
  };
}

export function emptyPage<T>(request: ResolvedPageRequest = resolvePageRequest()): Page<T> {
  return pageOf<T>([], 0, request);
}

/**
 * Slice an already-materialised collection.
 *
 * For the reference repository and for callers that hold the whole set. Real
 * backends must page in storage — this exists so the reference implementation
 * and the platform ones cannot disagree about what `offset: 10, limit: 5` means.
 */
export function paginate<T>(all: readonly T[], request: PageRequest = {}): Page<T> {
  const resolved = resolvePageRequest(request);
  return pageOf(all.slice(resolved.offset, resolved.offset + resolved.limit), all.length, resolved);
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset) || offset < 0) return 0;
  return Math.floor(offset);
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.floor(limit));
}
