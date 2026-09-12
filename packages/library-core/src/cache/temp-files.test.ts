/**
 * Temp-file reclamation. The dangerous version of this rule deletes by age, and
 * the file it deletes is the output of the transcode that is currently writing
 * it — so most of these tests are about what must *not* be reclaimed.
 */

import { describe, expect, it } from "vitest";
import {
  isSettled,
  markPromoted,
  orphanReason,
  planTempFileReclamation,
  type TempFileContext,
  type TempFileRecord,
} from "./temp-files";

function record(overrides: Partial<TempFileRecord> = {}): TempFileRecord {
  return {
    path: "/tmp/luma/scratch.mp4",
    ownerId: "run-1",
    createdAt: 0,
    sizeBytes: 1_000,
    ...overrides,
  };
}

function context(overrides: Partial<TempFileContext> = {}): TempFileContext {
  return {
    now: 10_000,
    currentOwnerId: "run-1",
    activeJobIds: new Set<string>(),
    completedJobIds: new Set<string>(),
    cancelledJobIds: new Set<string>(),
    maxAgeMs: 3_600_000,
    ...overrides,
  };
}

describe("a job that is running now", () => {
  it("keeps its scratch file however old it is", () => {
    // An hour-long transcode legitimately holds a temp file for an hour.
    const running = record({ jobId: "job-1", createdAt: 0 });
    const ctx = context({ activeJobIds: new Set(["job-1"]) });

    expect(orphanReason(running, ctx)).toBeUndefined();
    const plan = planTempFileReclamation([running], ctx);
    expect(plan.reclaim).toEqual([]);
    expect(plan.active).toEqual([running]);
    expect(plan.keep).toEqual([running]);
  });

  it("wins over every other rule, including a cancellation in the same set", () => {
    // The check order is the specification: a job the runner believes is
    // running must not have its file deleted because a stale cancelled set also
    // names it.
    const ctx = context({
      activeJobIds: new Set(["job-1"]),
      cancelledJobIds: new Set(["job-1"]),
      completedJobIds: new Set(["job-1"]),
      startup: true,
    });
    expect(orphanReason(record({ jobId: "job-1" }), ctx)).toBeUndefined();
  });
});

describe("a settled job", () => {
  it("reclaims a cancelled job's file, because a partial file is not a cache entry", () => {
    const ctx = context({ cancelledJobIds: new Set(["job-1"]) });
    expect(orphanReason(record({ jobId: "job-1" }), ctx)).toBe("job-cancelled");
  });

  it("reclaims a completed job's file when it was not flagged for promotion", () => {
    const ctx = context({ completedJobIds: new Set(["job-1"]) });
    expect(orphanReason(record({ jobId: "job-1" }), ctx)).toBe("job-completed");
  });

  it("keeps a completed job's file in the promotion window", () => {
    // The remux case: the platform moves this into the cache on success.
    // Deleting it here destroys the thing the job was run to produce.
    const ctx = context({ completedJobIds: new Set(["job-1"]) });
    const promoting = record({ jobId: "job-1", promote: true });

    expect(orphanReason(promoting, ctx)).toBeUndefined();
    expect(planTempFileReclamation([promoting], ctx).keep).toEqual([promoting]);
  });

  it("reclaims a promoted file if its record is still in the index", () => {
    // `promotedAt` means the file belongs to the cache now, so whatever is left
    // at this path is not it.
    const ctx = context({ completedJobIds: new Set(["job-1"]) });
    expect(orphanReason(record({ jobId: "job-1", promote: true, promotedAt: 5 }), ctx)).toBe(
      "job-completed",
    );
  });

  it("reclaims a cancelled job's file even when it asked to be promoted", () => {
    // There is no output to promote: the job did not finish writing it.
    const ctx = context({ cancelledJobIds: new Set(["job-1"]) });
    expect(orphanReason(record({ jobId: "job-1", promote: true }), ctx)).toBe("job-cancelled");
  });

  it("reclaims by age what a promotion never came back for", () => {
    // The fallback that keeps the promotion window from leaking forever.
    const ctx = context({ completedJobIds: new Set(["job-1"]), maxAgeMs: 60_000 });
    const old = record({ jobId: "job-1", promote: true, createdAt: 0 });

    // Still inside the window: nothing has had a chance to promote it yet.
    expect(
      orphanReason(old, context({ completedJobIds: new Set(["job-1"]), maxAgeMs: 60_000 })),
    ).toBeUndefined();
    // Once the job stops being in the completed set — a later run, or a pruned
    // job list — the record is decided by ownership instead.
    expect(orphanReason(old, { ...ctx, completedJobIds: new Set() })).toBe("job-unknown");
  });
});

describe("abnormal-exit recovery", () => {
  it("reclaims everything not active at startup, whoever owns it", () => {
    // Nothing is running at startup by definition, so a record that survived to
    // here was left by a run that did not exit cleanly.
    const ctx = context({ startup: true, currentOwnerId: "run-2", maxAgeMs: 0 });
    const mine = record({ ownerId: "run-2" });
    const foreign = record({ ownerId: "run-1" });

    expect(orphanReason(mine, ctx)).toBe("startup-orphan");
    expect(orphanReason(foreign, ctx)).toBe("foreign-owner");
  });

  it("still keeps the files of jobs the runner reports as active", () => {
    const ctx = context({ startup: true, activeJobIds: new Set(["job-1"]) });
    const plan = planTempFileReclamation([record({ jobId: "job-1" })], ctx);
    expect(plan.reclaim).toEqual([]);
    expect(plan.active.length).toBe(1);
  });

  it("reclaims a foreign owner's file even outside startup", () => {
    const ctx = context({ currentOwnerId: "run-2" });
    expect(orphanReason(record({ ownerId: "run-1" }), ctx)).toBe("foreign-owner");
  });
});

describe("a job the runner does not know", () => {
  it("is reclaimed, because nothing will ever read its file", () => {
    const ctx = context();
    expect(orphanReason(record({ jobId: "job-gone" }), ctx)).toBe("job-unknown");
  });

  it("outranks the age fallback, so a young orphan is still reclaimed", () => {
    // The job list is pruned; the file it wrote is not.
    const ctx = context({ maxAgeMs: 3_600_000 });
    expect(orphanReason(record({ jobId: "job-gone", createdAt: 9_999 }), ctx)).toBe("job-unknown");
  });
});

describe("a record with no job at all", () => {
  it("expires only by age", () => {
    // `now` is 10_000 and the limit is a minute, so the boundary is a second in
    // the record's age, not in the clock.
    const ctx = context({ maxAgeMs: 60_000 });
    expect(orphanReason(record({ createdAt: 9_500 }), ctx)).toBeUndefined();
    expect(orphanReason(record({ createdAt: -49_999 }), ctx)).toBeUndefined();
    expect(orphanReason(record({ createdAt: -50_000 }), ctx)).toBe("expired");
  });

  it("is never expired by a zero or broken limit", () => {
    // A zero here means "no age rule", not "everything is ancient": a user who
    // disables the sweep must not find their scratch directory emptied.
    expect(orphanReason(record({ createdAt: 0 }), context({ maxAgeMs: 0 }))).toBeUndefined();
    expect(
      orphanReason(record({ createdAt: 0 }), context({ maxAgeMs: Number.NaN })),
    ).toBeUndefined();
  });

  it("is reclaimed at startup regardless of age, because its run is gone", () => {
    expect(orphanReason(record({ createdAt: 9_999 }), context({ startup: true }))).toBe(
      "startup-orphan",
    );
  });
});

describe("planTempFileReclamation", () => {
  it("orders the reclaim list oldest first, so a partial run still makes progress", () => {
    const ctx = context({ maxAgeMs: 100 });
    const plan = planTempFileReclamation(
      [
        record({ path: "/tmp/c", createdAt: 50 }),
        record({ path: "/tmp/a", createdAt: 0 }),
        record({ path: "/tmp/b", createdAt: 25 }),
      ],
      ctx,
    );

    expect(plan.reclaim.map((value) => value.record.path)).toEqual(["/tmp/a", "/tmp/b", "/tmp/c"]);
  });

  it("does not mutate the array it was given", () => {
    const records = [
      record({ path: "/tmp/b", createdAt: 50 }),
      record({ path: "/tmp/a", createdAt: 0 }),
    ];
    planTempFileReclamation(records, context({ maxAgeMs: 100 }));
    expect(records.map((value) => value.path)).toEqual(["/tmp/b", "/tmp/a"]);
  });

  it("accounts for the bytes it frees, counting only real positive sizes", () => {
    const ctx = context({ maxAgeMs: 10_000 });
    const plan = planTempFileReclamation(
      [
        record({ path: "/tmp/a", createdAt: 0, sizeBytes: 1_000 }),
        record({ path: "/tmp/b", createdAt: 0, sizeBytes: undefined }),
        record({ path: "/tmp/c", createdAt: 0, sizeBytes: Number.NaN }),
        record({ path: "/tmp/d", createdAt: 9_999, sizeBytes: 4_000 }),
      ],
      ctx,
    );

    expect(plan.reclaimBytes).toBe(1_000);
    expect(plan.keep.map((value) => value.path)).toEqual(["/tmp/d"]);
  });

  it("partitions every record into exactly one of reclaim, active or keep", () => {
    // A record in two lists would be deleted *and* reported as in use.
    const ctx = context({ maxAgeMs: 10_000, activeJobIds: new Set(["job-live"]) });
    const plan = planTempFileReclamation(
      [
        record({ path: "/tmp/live", jobId: "job-live" }),
        record({ path: "/tmp/fresh", createdAt: 9_999 }),
        record({ path: "/tmp/old", createdAt: 0 }),
      ],
      ctx,
    );

    expect(
      [
        ...plan.reclaim.map((value) => value.record.path),
        ...plan.keep.map((value) => value.path),
      ].sort(),
    ).toEqual(["/tmp/fresh", "/tmp/live", "/tmp/old"]);
    expect(plan.active.map((value) => value.path)).toEqual(["/tmp/live"]);
  });

  it("has nothing to say about an empty index", () => {
    expect(planTempFileReclamation([], context())).toEqual({
      reclaim: [],
      keep: [],
      active: [],
      reclaimBytes: 0,
    });
  });
});

describe("markPromoted / isSettled", () => {
  it("records the promotion so the record stops being a temp file", () => {
    const promoted = markPromoted(record({ promote: true, jobId: "job-1" }), 4_242);

    expect(promoted.promotedAt).toBe(4_242);
    expect(promoted.path).toBe("/tmp/luma/scratch.mp4");
    expect(isSettled(promoted)).toBe(true);
    expect(isSettled(record())).toBe(false);
  });
});
