/**
 * Cache accounting and eviction planning. The planner never deletes anything, so
 * everything here is about the *plan*: what is chosen, in what order, and what
 * happens when the cache cannot be brought under budget at all.
 */

import { describe, expect, it } from "vitest";
import {
  CACHE_CATEGORIES,
  cacheReport,
  cacheUsage,
  compareForEviction,
  planEviction,
  type CacheEntry,
} from "./accounting";
import { cacheKeyExtension, waveformKey } from "../cache-key";

const MEBIBYTE = 1024 * 1024;

function entry(
  key: string,
  sizeBytes: number,
  lastAccessedAt: number,
  extra: Partial<CacheEntry> = {},
): CacheEntry {
  // The key carries the category, as the real key policy does, so a test that
  // asserts an eviction order by key also shows which category went.
  const category = extra.category ?? "waveform";
  return { key: `${category}-${key}`, category, sizeBytes, createdAt: 0, lastAccessedAt, ...extra };
}

function keysOf(entries: readonly CacheEntry[]): string[] {
  return entries.map((value) => value.key);
}

describe("cacheUsage", () => {
  it("totals every category and reports an empty one as zero, not as missing", () => {
    const usage = cacheUsage([
      entry("a", 100, 0),
      entry("b", 250, 0, { category: "thumbnail" }),
      entry("c", 50, 0, { category: "remux-output", sizeBytes: 50 }),
    ]);

    expect(usage.totalBytes).toBe(400);
    expect(usage.entryCount).toBe(3);
    expect(usage.byCategory.waveform).toBe(100);
    expect(usage.byCategory.thumbnail).toBe(250);
    expect(usage.byCategory["timeline-preview"]).toBe(0);
    for (const category of CACHE_CATEGORIES) {
      expect(typeof usage.byCategory[category]).toBe("number");
    }
  });

  it("counts what is pinned, separately from the total", () => {
    const usage = cacheUsage([entry("a", 100, 0, { pinned: true }), entry("b", 100, 0)]);
    expect(usage.pinnedBytes).toBe(100);
    expect(usage.totalBytes).toBe(200);
  });

  it("treats a broken size as zero rather than letting it poison every total", () => {
    // `NaN` in a total makes `total > limit` false, so an accounting bug would
    // silently disable eviction instead of showing up as a wrong number.
    const usage = cacheUsage([
      entry("a", Number.NaN, 0),
      entry("b", -500, 0),
      entry("c", Number.POSITIVE_INFINITY, 0),
      entry("d", 10, 0),
    ]);

    expect(usage.totalBytes).toBe(10);
    expect(Number.isNaN(usage.totalBytes)).toBe(false);
  });

  it("handles an empty cache", () => {
    expect(cacheUsage([])).toEqual({
      totalBytes: 0,
      entryCount: 0,
      byCategory: {
        thumbnail: 0,
        "timeline-preview": 0,
        waveform: 0,
        metadata: 0,
        "remux-output": 0,
      },
      pinnedBytes: 0,
    });
  });
});

describe("planEviction — when nothing needs to go", () => {
  it("evicts nothing for a cache inside its budget", () => {
    const plan = planEviction([entry("a", 100, 0), entry("b", 200, 5)], { targetBytes: 1_000 });

    expect(plan.evict).toEqual([]);
    expect(plan.freedBytes).toBe(0);
    expect(plan.projectedBytes).toBe(300);
    expect(plan.shortfallBytes).toBe(0);
    expect(plan.blocked).toEqual([]);
  });

  it("takes the target as inclusive, since 'at or below' is what the brief says", () => {
    const plan = planEviction([entry("a", 500, 0)], { targetBytes: 500 });
    expect(plan.evict).toEqual([]);
  });

  it("treats a negative target as zero rather than as free space", () => {
    const plan = planEviction([entry("a", 10, 0)], { targetBytes: -1 });
    expect(keysOf(plan.evict)).toEqual(["waveform-a"]);
  });
});

describe("planEviction — ordering", () => {
  it("evicts least-recently-used first and stops as soon as the target is met", () => {
    const plan = planEviction(
      [entry("new", 100, 900), entry("old", 100, 100), entry("middle", 100, 500)],
      { targetBytes: 150 },
    );

    expect(keysOf(plan.evict)).toEqual(["waveform-old", "waveform-middle"]);
    expect(plan.projectedBytes).toBe(100);
    expect(plan.freedBytes).toBe(200);
  });

  it("takes the larger of two equally-recent entries, to need fewer evictions", () => {
    const plan = planEviction([entry("small", 10, 5), entry("big", 900, 5)], { targetBytes: 500 });
    expect(keysOf(plan.evict)).toEqual(["waveform-big"]);
  });

  it("breaks a complete tie by key, so the plan is reproducible", () => {
    // A plan that depends on insertion order cannot be logged or compared, and
    // two runs on one cache would disagree about what was deleted.
    const a = planEviction([entry("b", 100, 5), entry("a", 100, 5)], { targetBytes: 0 });
    const b = planEviction([entry("a", 100, 5), entry("b", 100, 5)], { targetBytes: 0 });

    expect(keysOf(a.evict)).toEqual(["waveform-a", "waveform-b"]);
    expect(keysOf(a.evict)).toEqual(keysOf(b.evict));
  });

  it("agrees with compareForEviction, which the settings table sorts by", () => {
    // One rule, two consumers: a table sorted differently from the plan is a
    // user-visible contradiction ("it deleted the one it showed as newest").
    const entries = [entry("c", 10, 5), entry("a", 500, 5), entry("b", 10, 1), entry("d", 20, 5)];
    const plan = planEviction(entries, { targetBytes: 0 });

    expect(keysOf(plan.evict)).toEqual(keysOf([...entries].sort(compareForEviction)));
  });
});

describe("planEviction — category ceilings", () => {
  it("cuts the category that is over its ceiling first, even when it is the most recent", () => {
    // The ceiling is the reason the rule exists: a transcode that fills the
    // cache with remux output must not push out every thumbnail that is used
    // daily, so it goes first rather than last.
    const entries = [
      entry("recent-remux", 400, 9_000, { category: "remux-output" }),
      entry("old-thumb", 100, 1, { category: "thumbnail" }),
      entry("old-wave", 100, 2, { category: "waveform" }),
    ];
    const plan = planEviction(entries, {
      targetBytes: 300,
      categoryBudgets: { "remux-output": 100 },
    });

    expect(keysOf(plan.evict)[0]).toBe("remux-output-recent-remux");
    expect(plan.projectedByCategory["remux-output"]).toBeLessThanOrEqual(100);
  });

  it("handles the worst overflow first when two categories are over", () => {
    const entries = [
      entry("thumb", 400, 1, { category: "thumbnail" }),
      entry("wave", 400, 2, { category: "waveform" }),
      entry("meta", 10, 3, { category: "metadata" }),
    ];
    const plan = planEviction(entries, {
      // The waveform is 300 over, the thumbnail 200 over; both fit in the total.
      targetBytes: 1_000,
      categoryBudgets: { thumbnail: 200, waveform: 100 },
    });

    expect(keysOf(plan.evict)).toEqual(["waveform-wave", "thumbnail-thumb"]);
  });

  it("leaves a category with no budget alone until the total pass", () => {
    const entries = [entry("wave", 600, 1), entry("thumb", 100, 2, { category: "thumbnail" })];
    const plan = planEviction(entries, { targetBytes: 150, categoryBudgets: { thumbnail: 1_000 } });

    expect(keysOf(plan.evict)).toEqual(["waveform-wave"]);
  });

  it("counts an entry evicted by a ceiling once, not once per pass", () => {
    // The entry the ceiling pass removes is also the oldest thing in the cache,
    // so the total pass reaches for it first. Subtracting it twice reports a
    // projection lower than the cache can actually reach — and a `freedBytes`
    // that no platform layer could ever deliver.
    const entries = [
      entry("huge", 500, 0, { category: "remux-output" }),
      entry("old", 200, 1),
      entry("new", 200, 2),
    ];
    const plan = planEviction(entries, {
      targetBytes: 300,
      categoryBudgets: { "remux-output": 0 },
    });

    expect(keysOf(plan.evict)).toEqual(["remux-output-huge", "waveform-old"]);
    expect(plan.projectedBytes).toBe(200);
    expect(plan.freedBytes).toBe(700);
    expect(plan.shortfallBytes).toBe(0);
  });
});

describe("planEviction — what is never evicted", () => {
  it("skips a pinned entry even when it is the oldest thing in the cache", () => {
    const entries = [entry("pinned", 900, 1, { pinned: true }), entry("free", 100, 2)];
    const plan = planEviction(entries, { targetBytes: 100 });

    expect(keysOf(plan.evict)).toEqual(["waveform-free"]);
  });

  it("skips an entry the caller reports as in use right now", () => {
    // A sprite sheet a mounted timeline is painting, or the remux output being
    // played: evicting it turns a cache miss into a visible failure.
    const playing = waveformKey("file:1", { buckets: 100 });
    const entries = [{ ...entry("playing", 500, 1), key: playing }, entry("free", 500, 2)];
    const plan = planEviction(entries, { targetBytes: 0, inUseKeys: new Set([playing]) });

    expect(keysOf(plan.evict)).toEqual(["waveform-free"]);
  });

  it("reports a shortfall and the entries blocking it, instead of looping forever", () => {
    // A 20 GB remux output with a 2 GB budget cannot be evicted into range. The
    // planner must say so once; a caller that keeps trying is an infinite loop
    // in a background job.
    const entries = [
      entry("huge", 20 * 1_024 * MEBIBYTE, 1, { pinned: true, category: "remux-output" }),
    ];
    const plan = planEviction(entries, { targetBytes: 2 * 1_024 * MEBIBYTE });

    expect(plan.evict).toEqual([]);
    expect(plan.shortfallBytes).toBe(18 * 1_024 * MEBIBYTE);
    expect(keysOf(plan.blocked)).toEqual(["remux-output-huge"]);
    expect(plan.projectedBytes).toBe(20 * 1_024 * MEBIBYTE);
  });

  it("reports no blocked entry when the target is reachable", () => {
    // Same shape as the shortfall case, with a target one entry away: the
    // pinned entry is only "blocking" when it is what stands between the cache
    // and the budget.
    const plan = planEviction([entry("a", 100, 1, { pinned: true }), entry("b", 100, 2)], {
      targetBytes: 100,
    });

    expect(keysOf(plan.evict)).toEqual(["waveform-b"]);
    expect(plan.blocked).toEqual([]);
    expect(plan.shortfallBytes).toBe(0);
    expect(plan.projectedBytes).toBe(100);
  });

  it("still reduces a category whose ceiling is exceeded by its unprotected entries", () => {
    // A pinned entry must not wedge the pass that is trying to cut the category
    // it belongs to.
    const entries = [
      entry("pinned", 500, 1, { category: "thumbnail", pinned: true }),
      entry("free", 500, 2, { category: "thumbnail" }),
    ];
    const plan = planEviction(entries, {
      targetBytes: 10_000,
      categoryBudgets: { thumbnail: 400 },
    });

    expect(keysOf(plan.evict)).toEqual(["thumbnail-free"]);
    expect(plan.projectedByCategory.thumbnail).toBe(500);
  });

  it("projects a category down to exactly its ceiling and no further", () => {
    const entries = [
      entry("a", 300, 1, { category: "thumbnail" }),
      entry("b", 300, 2, { category: "thumbnail" }),
    ];
    const plan = planEviction(entries, {
      targetBytes: 10_000,
      categoryBudgets: { thumbnail: 350 },
    });

    expect(plan.projectedByCategory.thumbnail).toBe(300);
    expect(keysOf(plan.evict)).toEqual(["thumbnail-a"]);
  });
});

describe("cacheReport", () => {
  it("gives a clamped fraction for a progress bar", () => {
    const usage = cacheUsage([entry("a", 900, 0)]);
    expect(cacheReport(usage, 1_000).fraction).toBe(0.9);
    expect(cacheReport(cacheUsage([entry("a", 5_000, 0)]), 1_000).fraction).toBe(1);
    expect(cacheReport(usage, 1_000).overBudget).toBe(false);
    expect(cacheReport(cacheUsage([entry("a", 5_000, 0)]), 1_000).overBudget).toBe(true);
  });

  it("reports a cache that is full rather than an infinite one when there is no budget", () => {
    // A zero or broken budget would otherwise divide by zero and render `NaN%`.
    expect(cacheReport(cacheUsage([]), 0).fraction).toBe(1);
    expect(Number.isNaN(cacheReport(cacheUsage([]), Number.NaN).fraction)).toBe(false);
  });

  it("passes the usage through to the settings panel", () => {
    const usage = cacheUsage([
      entry("a", 10, 0),
      entry("b", 20, 0, { pinned: true, category: "metadata" }),
    ]);
    const report = cacheReport(usage, 1_000);

    expect(report.totalBytes).toBe(30);
    expect(report.pinnedBytes).toBe(20);
    expect(report.byCategory.metadata).toBe(20);
    expect(report.maxTotalBytes).toBe(1_000);
  });
});

describe("CACHE_CATEGORIES", () => {
  it("has an extension for every category the key policy knows", () => {
    // The two lists are maintained in different modules; a category added to one
    // and not the other produces artefacts the sweeper cannot name.
    for (const category of CACHE_CATEGORIES) {
      expect(cacheKeyExtension(category).length).toBeGreaterThan(0);
    }
  });
});
