/**
 * Cache accounting and eviction planning (§ 五十五).
 *
 * This module decides *what should go*; it never deletes anything. Deleting is
 * the platform layer's job — on the web that is an IndexedDB transaction plus
 * `URL.revokeObjectURL`, on the desktop a Rust command — and keeping the plan
 * separate from the deletion is what makes the interesting part testable without
 * a filesystem or a browser, and what lets the UI preview a "Clear Cache" before
 * committing to it.
 *
 * ## The rules that matter
 *
 *  - **Never evict something in use.** A thumbnail being painted, the sprite
 *    sheet the timeline is scrubbing through, the remuxed file that is currently
 *    playing — deleting any of them turns a cache miss into a visible failure.
 *    Entries can be marked `pinned` by whoever created them, and the caller adds
 *    `inUseKeys` for things it knows are live right now. Both are honoured.
 *  - **The plan always terminates.** A cache holding one 20 GB remux output with
 *    a 2 GB budget cannot be brought under budget by evicting anything else, and
 *    a planner that keeps looking for more victims on the next pass is an
 *    infinite loop in a background job. Running out of evictable entries is
 *    reported as a `shortfallBytes` with the entries that are blocking it.
 *  - **Per-category budgets exist so one category cannot starve the rest.** A
 *    transcode whose output is kept for re-watching will happily fill the whole
 *    cache and evict every thumbnail, which makes the library screen feel broken
 *    long after the transcode is forgotten.
 */

export const CACHE_CATEGORIES = [
  /** Grid and inspector stills. */
  "thumbnail",
  /** Timeline preview sprite sheets (a contact sheet of frames). */
  "timeline-preview",
  /** Decoded peak data for the waveform/seek bar. */
  "waveform",
  /** Probe output, keyed by the file fingerprint. Small, but expensive to redo. */
  "metadata",
  /** Remuxed/transcoded output kept so a second play needs no conversion. */
  "remux-output",
] as const;

export type CacheCategory = (typeof CACHE_CATEGORIES)[number];

export interface CacheEntry {
  /** From the cache-key policy. Unique within the cache. */
  readonly key: string;
  readonly category: CacheCategory;
  readonly sizeBytes: number;
  readonly createdAt: number;
  /** Drives LRU. Updated on read, not on write, by the platform layer. */
  readonly lastAccessedAt: number;
  /**
   * Set while something holds a reference. A sprite sheet that a mounted
   * timeline is displaying, or a remux output the current session is playing,
   * must survive a cleanup even if it is the oldest thing in the cache.
   */
  readonly pinned?: boolean;
}

export interface CacheUsage {
  readonly totalBytes: number;
  readonly entryCount: number;
  readonly byCategory: Readonly<Record<CacheCategory, number>>;
  readonly pinnedBytes: number;
}

export function cacheUsage(entries: readonly CacheEntry[]): CacheUsage {
  const byCategory = emptyCategoryRecord();
  let totalBytes = 0;
  let pinnedBytes = 0;

  for (const entry of entries) {
    const size = validSize(entry.sizeBytes);
    byCategory[entry.category] += size;
    totalBytes += size;
    if (entry.pinned === true) pinnedBytes += size;
  }

  return { totalBytes, entryCount: entries.length, byCategory, pinnedBytes };
}

export interface EvictionRequest {
  /** Evict until the remaining total is at or below this. */
  readonly targetBytes: number;
  /**
   * Per-category ceilings, applied *in addition* to the total. A category over
   * its own ceiling is reduced first, because that overflow is the reason the
   * ceiling exists.
   */
  readonly categoryBudgets?: Readonly<Partial<Record<CacheCategory, number>>>;
  /**
   * Keys in use right now, as known by the caller — a mounted component, the
   * current playback session. Unioned with each entry's `pinned` flag.
   */
  readonly inUseKeys?: Iterable<string>;
}

export interface EvictionPlan {
  /** Victims in the order they should be removed. */
  readonly evict: readonly CacheEntry[];
  readonly freedBytes: number;
  /** Total size after the evictions are applied. */
  readonly projectedBytes: number;
  /** Per-category projection after the plan, for the settings panel. */
  readonly projectedByCategory: Readonly<Record<CacheCategory, number>>;
  /**
   * Bytes still over the target because everything left is in use.
   *
   * Non-zero means "do not keep trying" — the caller should surface it (the
   * settings panel can say the cache cannot be reduced while something is
   * playing) and retry only after the in-use set changes.
   */
  readonly shortfallBytes: number;
  /** In-use entries that would have to be evicted to reach the target. */
  readonly blocked: readonly CacheEntry[];
}

/**
 * Decide which entries to remove to get under the target.
 *
 * Ordering, and why each step:
 *
 *  1. Categories over their own ceiling, worst overflow first. A category
 *     ceiling is a deliberate allocation of the budget; being over it is the
 *     clearest signal of what to cut.
 *  2. Then least-recently-used across everything, oldest first, because the
 *     whole point of a cache is that recently used things are likely to be used
 *     again.
 *  3. Ties broken by size (largest first), then by key. The size tie-break is
 *     not just a speed-up: when a plan needs N bytes, taking one large entry
 *     means fewer evictions and less churn in whatever is tracking them. The key
 *     tie-break makes the plan deterministic, which is what lets it be tested
 *     and logged.
 */
export function planEviction(
  entries: readonly CacheEntry[],
  request: EvictionRequest,
): EvictionPlan {
  const inUse = new Set(request.inUseKeys ?? []);
  const isProtected = (entry: CacheEntry): boolean => entry.pinned === true || inUse.has(entry.key);

  const usage = cacheUsage(entries);
  const target = Math.max(0, request.targetBytes);

  const remaining = new Map<string, CacheEntry>();
  for (const entry of entries) remaining.set(entry.key, entry);

  const evict: CacheEntry[] = [];
  let projected = usage.totalBytes;
  const projectedByCategory = { ...usage.byCategory };

  const consider = (entry: CacheEntry): void => {
    remaining.delete(entry.key);
    evict.push(entry);
    const size = validSize(entry.sizeBytes);
    projected -= size;
    projectedByCategory[entry.category] -= size;
  };

  const candidates = [...entries].filter((entry) => !isProtected(entry)).sort(compareForEviction);

  // Pass 1 — category ceilings.
  const budgets = request.categoryBudgets ?? {};
  const overCategory = CACHE_CATEGORIES.map((category) => {
    const ceiling = budgets[category];
    if (ceiling === undefined) return undefined;
    const used = usage.byCategory[category];
    return used > ceiling ? { category, overflow: used - ceiling } : undefined;
  })
    .filter((value): value is { category: CacheCategory; overflow: number } => value !== undefined)
    .sort((a, b) => b.overflow - a.overflow);

  for (const { category } of overCategory) {
    for (const entry of candidates) {
      if (entry.category !== category) continue;
      const ceiling = budgets[category] ?? 0;
      if (projectedByCategory[category] <= ceiling) break;
      consider(entry);
    }
  }

  // Pass 2 — total budget, LRU across what is left.
  for (const entry of candidates) {
    if (projected <= target) break;
    if (!remaining.has(entry.key)) continue;
    consider(entry);
  }

  const blocked =
    projected > target ? [...entries].filter(isProtected).sort(compareForEviction) : [];

  return {
    evict,
    freedBytes: evict.reduce((sum, entry) => sum + validSize(entry.sizeBytes), 0),
    projectedBytes: Math.max(0, projected),
    projectedByCategory,
    shortfallBytes: Math.max(0, projected - target),
    blocked,
  };
}

/**
 * LRU first; larger first on a tie; key last so the order is total.
 *
 * Exported because the settings panel sorts a cache table by the same rule, and
 * two orderings of the same data ("what would be deleted" vs "what is old") that
 * disagree is a bug report waiting to happen.
 */
export function compareForEviction(a: CacheEntry, b: CacheEntry): number {
  if (a.lastAccessedAt !== b.lastAccessedAt) return a.lastAccessedAt - b.lastAccessedAt;
  const sizeDelta = validSize(b.sizeBytes) - validSize(a.sizeBytes);
  if (sizeDelta !== 0) return sizeDelta;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** What the settings panel shows next to "Clear Cache". */
export interface CacheReport {
  readonly totalBytes: number;
  readonly maxTotalBytes: number;
  /** `0..1`, clamped, for a progress bar. */
  readonly fraction: number;
  readonly overBudget: boolean;
  readonly byCategory: Readonly<Record<CacheCategory, number>>;
  readonly pinnedBytes: number;
}

export function cacheReport(usage: CacheUsage, maxTotalBytes: number): CacheReport {
  const limit = validSize(maxTotalBytes);
  return {
    totalBytes: usage.totalBytes,
    maxTotalBytes: limit,
    fraction: limit <= 0 ? 1 : Math.min(1, usage.totalBytes / limit),
    overBudget: usage.totalBytes > limit,
    byCategory: usage.byCategory,
    pinnedBytes: usage.pinnedBytes,
  };
}

function emptyCategoryRecord(): Record<CacheCategory, number> {
  return { thumbnail: 0, "timeline-preview": 0, waveform: 0, metadata: 0, "remux-output": 0 };
}

/**
 * A negative or non-finite size is treated as zero rather than propagated.
 *
 * Sizes come from `stat` calls and from `Blob.size`; a `NaN` here would make
 * every total `NaN`, and `NaN > limit` is false — so an accounting bug would
 * silently disable eviction entirely instead of showing up as wrong numbers.
 */
function validSize(bytes: number): number {
  return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}
