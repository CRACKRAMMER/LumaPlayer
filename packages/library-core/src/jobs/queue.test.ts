/**
 * The queue (§ 五十二–五十四), driven by injected time.
 *
 * Nothing here waits: the scheduler is manual, so a full retry chain with two
 * backoffs runs in one synchronous `advance`. What the tests are really checking
 * is the three structural promises in the module header — every path writes a
 * failure record, every attempt reports its own failure, and a cancelled job is
 * never a failed one.
 *
 * The one thing that cannot be made synchronous is the `await` inside `attempt`,
 * so tests flush microtasks with `flush()` after an action that settles a job.
 */

import { describe, expect, it, vi } from "vitest";
import { MediaError, unsupportedFormatError } from "@luma/media-core";
import { createManualClock, createManualScheduler } from "../clock";
import { jobFraction, type JobRecord, type JobState } from "./job";
import { JobQueue, type JobContext } from "./queue";
import type { RetryPolicy } from "./retry";

/**
 * Let every pending promise continuation run.
 *
 * A macrotask rather than a microtask: the queue's continuations chain a few
 * `await`s deep, and `setTimeout` is the timer the DOM lib types — the package is
 * headless, so it must not depend on Node's `setImmediate` being declared.
 */
async function flush(rounds = 5): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function harness(
  options: {
    concurrency?: number;
    random?: () => number;
    onJobSettled?: (job: JobRecord) => void;
  } = {},
) {
  const clock = createManualClock(1_000);
  const scheduler = createManualScheduler(clock);
  const queue = new JobQueue({
    clock: clock.now,
    scheduler,
    concurrency: options.concurrency,
    random: options.random,
    onJobSettled: options.onJobSettled,
  });
  return { clock, scheduler, queue };
}

/** Three attempts, no jitter: the first backoff is 1 s, the second 2 s. */
const fast: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  jitter: 0,
  retryableUnknownErrors: false,
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("running a job", () => {
  it("starts a job as soon as it is enqueued, and settles with its value", async () => {
    const { clock, queue } = harness();
    const handle = queue.enqueue({ kind: "probe", label: "Probing", run: async () => 42 });

    expect(handle.record().state).toBe("running");
    expect(handle.record().attempts).toBe(1);
    expect(handle.record().startedAt).toBe(1_000);

    clock.advance(20);
    await flush();

    expect(handle.record().state).toBe("completed");
    expect(handle.record().finishedAt).toBe(1_020);
    expect(handle.record().result).toBe(42);
    await expect(handle.done).resolves.toEqual({ state: "completed", value: 42 });
  });

  it("runs no more jobs at once than the concurrency allows, and starts the next when a slot frees", async () => {
    // The regression this guards: a queue where `waiting` jobs count against the
    // concurrency starts exactly `concurrency` jobs and then stalls forever,
    // because the jobs that never started are still holding slots.
    const { queue } = harness({ concurrency: 1 });
    const started: string[] = [];
    const first = deferred<void>();

    const a = queue.enqueue({
      kind: "probe",
      label: "A",
      run: async () => {
        started.push("a");
        await first.promise;
        return "a";
      },
    });
    const b = queue.enqueue({
      kind: "probe",
      label: "B",
      run: async () => {
        started.push("b");
        return "b";
      },
    });

    expect(a.record().state).toBe("running");
    expect(b.record().state).toBe("queued");

    first.resolve();
    await flush();

    expect(started).toEqual(["a", "b"]);
    expect(b.record().state).toBe("completed");
  });

  it("treats a concurrency below one as one", () => {
    // A zero would mean "never start anything", which is a hung queue rather
    // than a conservative one.
    const { queue } = harness({ concurrency: 0 });
    const a = queue.enqueue({ kind: "probe", label: "A", run: () => deferred().promise });
    const b = queue.enqueue({ kind: "probe", label: "B", run: () => deferred().promise });

    expect(a.record().state).toBe("running");
    expect(b.record().state).toBe("queued");
  });

  it("lets a job report progress, merging partial reports", async () => {
    // A scan knows its total before it starts and its completed count as it
    // goes; a probe learns both at the end. Neither may have to send both.
    const { queue } = harness();
    const handle = queue.enqueue({
      kind: "library-scan",
      label: "Scanning Videos",
      subject: "Videos",
      run: async (context) => {
        context.report({ total: 1_024 });
        context.report({ completed: 428, subject: "movie.mkv" });
        return 1;
      },
    });

    expect(handle.record().totalUnits).toBe(1_024);
    expect(handle.record().completedUnits).toBe(428);
    expect(handle.record().subject).toBe("movie.mkv");
    expect(jobFraction(handle.record())).toBeCloseTo(0.418, 3);

    await flush();
    expect(handle.record().state).toBe("completed");
  });

  it("ignores progress reported after the job settled", async () => {
    // A job whose implementation kept its context and reports on a late timer
    // must not rewrite a finished record — the record is what the UI draws.
    const { queue } = harness();
    let context!: JobContext;
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      run: async (ctx) => {
        context = ctx;
        return "done";
      },
    });

    await flush();
    const settled = handle.record();
    context.report({ completed: 9_999, total: 9_999 });

    expect(handle.record()).toBe(settled);
  });

  it("hands the attempt number to the implementation, 1-based", async () => {
    const { queue, scheduler } = harness();
    const attempts: number[] = [];
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async (context) => {
        attempts.push(context.attempt);
        if (attempts.length < 2) throw new MediaError("network", "offline");
        return "ok";
      },
    });

    await flush();
    scheduler.advance(1_000);
    await flush();

    expect(attempts).toEqual([1, 2]);
    expect(handle.record().state).toBe("completed");
  });
});

describe("failure (§ 五十二)", () => {
  it("records the failure and settles, rather than rejecting `done`", async () => {
    // `done` never rejecting is deliberate: a scan enqueues hundreds of jobs and
    // listens to events, so a rejection nobody awaits would become an unhandled
    // rejection in whichever process happens to be running.
    const { queue, scheduler } = harness();
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      run: async () => {
        throw new MediaError("file-not-found", "no such file");
      },
    });

    await expect(handle.done).resolves.toMatchObject({
      state: "failed",
      failure: { errorType: "file-not-found", retryable: false, retryCount: 0 },
    });
    expect(handle.record().state).toBe("failed");
    expect(handle.record().finishedAt).toBe(1_000);
    // A permanent failure schedules nothing: no timer may be left behind.
    expect(scheduler.pending()).toBe(0);
  });

  it("never retries an unsupported codec, however generous the policy", async () => {
    const { queue, scheduler } = harness();
    let calls = 0;
    const handle = queue.enqueue({
      kind: "transcode",
      label: "Converting",
      policy: { ...fast, maxAttempts: 5 },
      run: async () => {
        calls += 1;
        throw unsupportedFormatError("HEVC is not supported");
      },
    });

    await flush();

    expect(calls).toBe(1);
    expect(handle.record().state).toBe("failed");
    expect(handle.record().attempts).toBe(1);
    expect(handle.record().failure?.errorType).toBe("unsupported-format");
    expect(scheduler.pending()).toBe(0);
  });

  it("records a failure on every attempt, and clears it only when the next one starts", async () => {
    const { queue, scheduler } = harness();
    const snapshots: JobRecord[] = [];
    queue.onChange((job) => {
      if (job.label === "Probing") snapshots.push(job);
    });

    let calls = 0;
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async () => {
        calls += 1;
        if (calls < 2) throw new MediaError("network", "offline");
        return "ok";
      },
    });

    await flush();

    // While the retry waits, the record shows what it is retrying *from*: this
    // is the difference between "Probing: waiting" and "Probing: waiting —
    // network: offline".
    const waiting = handle.record();
    expect(waiting.state).toBe("queued");
    expect(waiting.failure).toMatchObject({
      errorType: "network",
      retryable: true,
      message: "offline",
    });

    scheduler.advance(1_000);
    await flush();

    // The failure is cleared exactly when the next attempt starts...
    const restarted = snapshots.find((job) => job.state === "running" && job.attempts === 2);
    expect(restarted?.failure).toBeUndefined();
    // ...and the settled record is a success, with no stale failure left on it.
    expect(handle.record().state).toBe("completed");
    expect(handle.record().failure).toBeUndefined();
  });

  it("gives up when the attempts are exhausted, and says so", async () => {
    const { queue, scheduler } = harness();
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async () => {
        throw new MediaError("network", "offline");
      },
    });

    await flush();
    expect(handle.record().state).toBe("queued");
    scheduler.advance(1_000);
    await flush();
    scheduler.advance(2_000);
    await flush();

    expect(handle.record().state).toBe("failed");
    expect(handle.record().attempts).toBe(3);
    expect(handle.record().failure?.retryCount).toBe(2);
    expect(handle.record().failure?.retryable).toBe(false);
    expect(scheduler.pending()).toBe(0);
  });

  it("keeps the retrying job's slot, so a wave of failures does not retry at once", async () => {
    // Releasing the slot during a backoff would let a folder where every file
    // failed spawn its retries alongside the next batch, multiplying the load
    // that caused the failures.
    const { queue, scheduler } = harness({ concurrency: 1 });
    const a = queue.enqueue({
      kind: "probe",
      label: "A",
      policy: fast,
      run: async () => {
        throw new MediaError("network", "offline");
      },
    });

    await flush();
    expect(a.record().state).toBe("queued");

    const b = queue.enqueue({ kind: "probe", label: "B", run: async () => "b" });
    expect(b.record().state).toBe("queued");

    // A's backoff is honoured first: it still owns the only slot.
    scheduler.advance(1_000);
    await flush();
    expect(a.record().attempts).toBe(2);

    scheduler.advance(2_000);
    await flush();
    expect(a.record().state).toBe("failed");
    await flush();
    expect(b.record().state).toBe("completed");
  });

  it("passes the tool that failed into the record", async () => {
    // The desktop adapter's job throws an IPC error carrying `details.tool`; the
    // failure record has to name ffprobe rather than "unknown tool".
    const { queue } = harness();
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      run: async () => {
        throw Object.assign(new Error("ffprobe exited 1"), {
          exitCode: 1,
          stderr: "Invalid data found when processing input",
          details: { tool: "ffprobe" },
        });
      },
    });

    await handle.done;
    expect(handle.record().failure).toMatchObject({
      command: "ffprobe",
      exitCode: 1,
      errorType: "unknown",
    });
    expect(handle.record().failure?.stderrSummary).toContain("Invalid data found");
  });
});

describe("cancellation is not failure", () => {
  it("cancels a queued job immediately, without ever running it", async () => {
    const { queue } = harness({ concurrency: 1 });
    const blocking = deferred<void>();
    const a = queue.enqueue({
      kind: "probe",
      label: "A",
      run: async () => {
        await blocking.promise;
        return "a";
      },
    });
    let secondRan = false;
    const b = queue.enqueue({
      kind: "probe",
      label: "B",
      run: async () => {
        secondRan = true;
        return "b";
      },
    });

    b.cancel("user asked");

    await expect(b.done).resolves.toEqual({ state: "cancelled" });
    expect(b.record().state).toBe("cancelled");
    expect(b.record().failure).toBeUndefined();
    expect(secondRan).toBe(false);

    // The slot A holds is not disturbed by cancelling the job behind it.
    blocking.resolve();
    await flush();
    expect(a.record().state).toBe("completed");
  });

  it("asks a running job to stop and waits for it rather than racing it", async () => {
    const { queue } = harness();
    const gate = deferred<void>();
    let sawCancellation = false;

    const handle = queue.enqueue({
      kind: "transcode",
      label: "Converting",
      run: async (context) => {
        await gate.promise;
        // A half-written file is worse than a late cancellation: the queue does
        // not resolve `done` until the implementation has actually returned.
        sawCancellation = context.cancellation.cancelled;
        return "half written";
      },
    });

    handle.cancel("user asked");
    expect(handle.record().state).toBe("running");
    expect(sawCancellation).toBe(false);

    gate.resolve();
    await expect(handle.done).resolves.toEqual({ state: "cancelled" });
    expect(sawCancellation).toBe(true);
    expect(handle.record().state).toBe("cancelled");
    // What a cancelled job produced is not trusted, so it is not kept.
    expect(handle.record().result).toBeUndefined();
  });

  it("records a job that throws on cancellation as cancelled, not failed", async () => {
    const { queue } = harness();
    const gate = deferred<void>();
    const handle = queue.enqueue({
      kind: "library-scan",
      label: "Scanning Videos",
      run: async (context) => {
        await gate.promise;
        context.cancellation.throwIfCancelled();
        return 0;
      },
    });

    handle.cancel();
    gate.resolve();
    await flush();

    expect(handle.record().state).toBe("cancelled");
    expect(handle.record().failure).toBeUndefined();
  });

  it("settles a job waiting out a backoff as cancelled, and never retries it", async () => {
    // A job mid-backoff is not executing, so there is nothing to race: it
    // settles immediately, drops its timer, and its slot frees for whatever was
    // behind it.
    const { queue, scheduler } = harness({ concurrency: 1 });
    let calls = 0;
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async () => {
        calls += 1;
        throw new MediaError("network", "offline");
      },
    });

    await flush();
    expect(handle.record().state).toBe("queued");
    expect(scheduler.pending()).toBe(1);

    handle.cancel("user asked");

    await expect(handle.done).resolves.toEqual({ state: "cancelled" });
    expect(handle.record().state).toBe("cancelled");
    expect(handle.record().failure?.retryable).toBe(false);
    expect(scheduler.pending()).toBe(0);

    // Advancing past the backoff that was pending must not resurrect it.
    scheduler.advance(10_000);
    await flush();
    expect(calls).toBe(1);
    expect(handle.record().state).toBe("cancelled");
  });

  it("hands the slot to the next job as soon as a job waiting out a backoff is cancelled", async () => {
    // A job mid-backoff holds its slot on purpose, so cancelling it must release
    // that slot at once: the alternative is that everything behind it waits out
    // a backoff belonging to a job the user already stopped.
    const { queue } = harness({ concurrency: 1 });
    const failing = queue.enqueue({
      kind: "probe",
      label: "A",
      policy: fast,
      run: async () => {
        throw new MediaError("network", "offline");
      },
    });
    const next = queue.enqueue({ kind: "probe", label: "B", run: async () => "b" });

    await flush();
    expect(failing.record().state).toBe("queued");
    expect(next.record().state).toBe("queued");

    failing.cancel();
    await flush();

    expect(failing.record().state).toBe("cancelled");
    expect(next.record().state).toBe("completed");
  });

  it("keeps the failure a cancelled job already had, but not as retryable", async () => {
    // The user cancelled a job that was in trouble; hiding the reason would lose
    // the only record of why it was in trouble.
    const { queue, scheduler } = harness();
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async () => {
        throw new MediaError("network", "offline");
      },
    });

    await flush();
    handle.cancel();
    scheduler.advance(1_000);
    await flush();

    expect(handle.record().state).toBe("cancelled");
    expect(handle.record().failure?.message).toBe("offline");
    expect(handle.record().failure?.retryable).toBe(false);
  });

  it("ignores a cancel for a job it does not know, or one that has settled", async () => {
    const { queue } = harness();
    const handle = queue.enqueue({ kind: "probe", label: "Probing", run: async () => 1 });
    await flush();
    const settled = handle.record();

    expect(() => queue.cancel("no-such-job")).not.toThrow();
    handle.cancel();
    expect(handle.record()).toBe(settled);
  });

  it("cancelAll stops a running job and every queued one", async () => {
    const { queue } = harness({ concurrency: 1 });
    const gate = deferred<void>();
    const a = queue.enqueue({
      kind: "probe",
      label: "A",
      run: async () => {
        await gate.promise;
        return "a";
      },
    });
    const b = queue.enqueue({ kind: "probe", label: "B", run: async () => "b" });
    const c = queue.enqueue({ kind: "probe", label: "C", run: async () => "c" });

    queue.cancelAll("shutting down");
    gate.resolve();
    await flush();

    expect([a.record().state, b.record().state, c.record().state]).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    await expect(b.done).resolves.toEqual({ state: "cancelled" });
  });

  it("starts nothing after dispose, and settles a job that was waiting out a backoff", async () => {
    // A backoff-waiting job has no continuation left once its timer is cleared,
    // so without settling it here its `done` would never resolve and awaiting
    // every job at shutdown would hang the very shutdown that disposed the queue.
    const { queue, scheduler } = harness({ concurrency: 1 });
    const backoff = queue.enqueue({
      kind: "probe",
      label: "Backoff",
      policy: fast,
      run: async () => {
        throw new MediaError("network", "offline");
      },
    });
    const queued = queue.enqueue({ kind: "probe", label: "Queued", run: async () => "queued" });

    await flush();
    expect(backoff.record().state).toBe("queued");
    expect(scheduler.pending()).toBe(1);

    queue.dispose();

    await expect(backoff.done).resolves.toEqual({ state: "cancelled" });
    expect(scheduler.pending()).toBe(0);
    expect(queued.record().state).toBe("cancelled");
    expect(queue.active()).toHaveLength(0);

    // Enqueueing onto a disposed queue is refused rather than leaking an unsettled job.
    expect(() => queue.enqueue({ kind: "probe", label: "Late", run: async () => "late" })).toThrow(
      /dispos/i,
    );
  });

  it("does not settle a running job behind its back", async () => {
    // Disposal cancels the job, but the record must not read "cancelled" while
    // an ffmpeg the user just started is still writing a file.
    const { queue } = harness();
    const gate = deferred<void>();
    const handle = queue.enqueue({
      kind: "transcode",
      label: "Converting",
      run: async () => {
        await gate.promise;
        return "half written";
      },
    });

    queue.dispose();
    expect(handle.record().state).toBe("running");

    gate.resolve();
    await expect(handle.done).resolves.toEqual({ state: "cancelled" });
    expect(handle.record().state).toBe("cancelled");
  });
});

describe("events", () => {
  it("emits change for each transition, and settled exactly once", async () => {
    const { queue, scheduler } = harness();
    const states: JobState[] = [];
    let settledCount = 0;
    const handle = queue.enqueue({
      kind: "probe",
      label: "Probing",
      policy: fast,
      run: async (context) => {
        if (context.attempt < 2) throw new MediaError("network", "offline");
        return "ok";
      },
    });
    queue.onChange((job) => {
      if (job.id === handle.id) states.push(job.state);
    });
    queue.onSettled((job) => {
      if (job.id === handle.id) settledCount += 1;
    });

    await flush();
    scheduler.advance(1_000);
    await flush();

    // Four transitions, and every one of them is load-bearing. The first
    // `running` is the *failure* being written onto the still-running record
    // (the job has not left `running` yet), so a listener sees the failure the
    // moment it happens rather than only when the job gives up. The initial
    // start is missing because it happened before the listener was registered —
    // which is what `record()` is for.
    expect(states).toEqual(["running", "queued", "running", "completed"]);
    expect(settledCount).toBe(1);
  });

  it("emits failed only for a failure, never for a cancellation", async () => {
    // The brief's "never fail silently" needs a subscriber that surfaces errors
    // without filtering every transition — and it must not cry wolf on a
    // cancellation, or the two become indistinguishable in the UI.
    const { queue } = harness();
    const failed: JobRecord[] = [];
    queue.onFailed((job) => failed.push(job));

    queue.enqueue({
      kind: "probe",
      label: "Broken",
      run: async () => {
        throw new MediaError("decode", "bad frame");
      },
    });
    const cancelled = queue.enqueue({
      kind: "probe",
      label: "Cancelled",
      run: () => deferred().promise,
    });
    cancelled.cancel();

    await flush();

    expect(failed).toHaveLength(1);
    expect(failed[0]?.label).toBe("Broken");
    expect(failed[0]?.failure?.message).toBe("bad frame");
  });

  it("hands the listener the same record the queue stores", async () => {
    // Two sources of truth for one render is how a UI ends up showing a state
    // the record does not have.
    const { queue } = harness();
    const seen: JobRecord[] = [];
    const handle = queue.enqueue({ kind: "probe", label: "Probing", run: async () => 1 });
    queue.onChange((job) => seen.push(job));

    await flush();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(queue.job(handle.id));
  });

  it("calls the settlement hook for every job, cancelled ones included", async () => {
    const settled: string[] = [];
    const { queue } = harness({ onJobSettled: (job) => settled.push(`${job.label}:${job.state}`) });

    queue.enqueue({ kind: "probe", label: "Good", run: async () => 1 });
    queue.enqueue({
      kind: "probe",
      label: "Bad",
      run: async () => {
        throw new MediaError("permission", "refused");
      },
    });
    const cancelled = queue.enqueue({
      kind: "probe",
      label: "Stopped",
      run: () => deferred().promise,
    });
    cancelled.cancel();

    await flush();

    expect(settled.sort()).toEqual(["Bad:failed", "Good:completed", "Stopped:cancelled"]);
  });

  it("stops delivering to an unsubscribed listener", async () => {
    const { queue } = harness();
    const listener = vi.fn();
    const unsubscribe = queue.onChange(listener);

    queue.enqueue({ kind: "probe", label: "First", run: async () => 1 });
    await flush();
    const before = listener.mock.calls.length;
    unsubscribe();

    queue.enqueue({ kind: "probe", label: "Second", run: async () => 2 });
    await flush();

    expect(before).toBeGreaterThan(0);
    expect(listener.mock.calls.length).toBe(before);
  });
});

describe("housekeeping", () => {
  it("lists jobs newest first, and active ones only", async () => {
    const { clock, queue } = harness();
    const first = queue.enqueue({ kind: "probe", label: "First", run: async () => 1 });
    await flush();
    clock.advance(10);
    const second = queue.enqueue({ kind: "probe", label: "Second", run: () => deferred().promise });

    expect(queue.jobs().map((job) => job.id)).toEqual([second.id, first.id]);
    expect(queue.active().map((job) => job.id)).toEqual([second.id]);
    expect(queue.job(first.id)?.state).toBe("completed");
    expect(queue.job("nope")).toBeUndefined();
  });

  it("prunes the oldest settled records, keeping the newest and every live job", async () => {
    const { clock, queue } = harness();
    const done: string[] = [];
    for (const label of ["one", "two", "three"]) {
      clock.advance(10);
      done.push(queue.enqueue({ kind: "probe", label, run: async () => label }).id);
      await flush();
    }
    const live = queue.enqueue({ kind: "probe", label: "live", run: () => deferred().promise });

    queue.prune(2);

    expect(queue.jobs()).toHaveLength(3);
    expect(queue.job(done[0] ?? "")).toBeUndefined();
    expect(queue.job(done[2] ?? "")).toBeDefined();
    expect(queue.job(live.id)).toBeDefined();
  });

  it("prunes nothing live even when the keep count is zero", async () => {
    const { queue } = harness();
    const live = queue.enqueue({ kind: "probe", label: "live", run: () => deferred().promise });
    queue.prune(0);
    expect(queue.job(live.id)).toBeDefined();
    expect(queue.active()).toHaveLength(1);
  });
});
