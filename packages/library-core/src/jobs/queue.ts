/**
 * `JobQueue` — the runner behind every background operation (§ 五十二–五十四).
 *
 * The queue is headless: it owns no worker, no thread and no `setTimeout`. It is
 * driven entirely by injected time (`Clock`) and an injected `Scheduler`, so its
 * behaviour — including backoff, cancellation and the retry decision — is
 * exercised instantly and deterministically in tests, and so the same code runs
 * on the web (where a job is a promise) and on the desktop (where a job is a
 * Rust task the platform adapter awaits).
 *
 * ## Never failing silently, mechanically
 *
 * Three properties make that structural rather than a promise:
 *
 *  1. **Every path out of a job writes a failure record.** The request's `run`
 *     is awaited inside one `try`, and the `catch` classifies, records and emits.
 *     There is no path where a rejection escapes without touching the record.
 *  2. **A failure is recorded on every attempt, not only the last.** A job that
 *     fails and is waiting to retry shows the failure that caused the wait —
 *     that is the difference between "Scanning: waiting" and "Scanning: waiting
 *     — ffprobe exited 1".
 *  3. **Records and events are written together.** `update` is the only method
 *     that mutates a record, and it emits from the same object it stored, so a
 *     subscriber cannot observe a state the record does not have.
 *
 * ## `done` never rejects
 *
 * The handle resolves with a `JobOutcome` — `completed`, `failed` or
 * `cancelled` — rather than rejecting. Two reasons, and the second is the
 * important one: a rejection that nobody awaits becomes an unhandled rejection
 * in whichever process happens to be running (a scan enqueues hundreds of jobs
 * and listens to events), and a caller cannot ignore an outcome it has to branch
 * on to reach the value. Making failure un-ignorable is the API half of the
 * brief's rule.
 *
 * ## Cancellation is not failure
 *
 * A cancelled job is recorded as `cancelled`, never as `failed`, and is never
 * retried — `decideRetry` reads the job's state before the error's taxonomy. A
 * user who cancels a 10 000-file scan must not be shown an error, and the scan
 * must not quietly restart itself.
 */

import {
  Emitter,
  createCancellation,
  shortId,
  type Cancellation,
  type Unsubscribe,
} from "@luma/shared";
import type { Clock, Scheduler, TimerHandle } from "../clock";
import {
  canTransition,
  commandFromError,
  createJobRecord,
  jobFailureFrom,
  type JobFailure,
  type JobKind,
  type JobRecord,
  type JobState,
} from "./job";
import { decideRetry, retryPolicyFor, type RetryPolicy } from "./retry";

/** What a job's implementation is handed. */
export interface JobContext {
  readonly jobId: string;
  /** Cancelled when the user cancels, or when the queue is disposed. */
  readonly cancellation: Cancellation;
  /** 1-based. The second attempt is what a retry produces. */
  readonly attempt: number;
  /**
   * Report progress. `total` may be supplied once and reused; a scan knows its
   * total before it starts, a probe does not.
   */
  report(progress: { completed?: number; total?: number; subject?: string }): void;
}

export interface JobRequest<T> {
  readonly kind: JobKind;
  /** Shown in the Jobs panel and the scan banner: "Scanning Videos". */
  readonly label: string;
  /** The first file in flight, for "Current: movie.mkv" (§ 五十一). */
  readonly subject?: string;
  /** Overrides the per-kind default. Settings supply this (§ 五十四). */
  readonly policy?: RetryPolicy;
  readonly run: (context: JobContext) => Promise<T>;
}

/** How a job ended. Never a rejection — see the header. */
export type JobOutcome<T> =
  | { readonly state: "completed"; readonly value: T }
  | { readonly state: "failed"; readonly failure: JobFailure }
  | { readonly state: "cancelled" };

export interface JobHandle<T> {
  readonly id: string;
  /** Resolves when the job settles, whatever the outcome. */
  readonly done: Promise<JobOutcome<T>>;
  cancel(reason?: string): void;
  /** The record as of now. It exists from `enqueue` onwards. */
  record(): JobRecord;
}

/**
 * A type alias rather than an interface, deliberately: `Emitter`'s event map is
 * constrained to `Record<string, unknown>`, and only type aliases get the
 * implicit index signature that satisfies it.
 */
export type JobQueueEvents = {
  readonly change: JobRecord;
  readonly settled: JobRecord;
  readonly failed: JobRecord;
};

export interface JobQueueOptions {
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  /**
   * Jobs in flight at once. Defaults to 2: a scan runs its own ffprobe
   * concurrency inside one job, and running many jobs at once multiplies it.
   */
  readonly concurrency?: number;
  /** Injectable randomness for the backoff jitter, deterministic in tests. */
  readonly random?: () => number;
  /** Called for every job that settles, for logging. */
  readonly onJobSettled?: (job: JobRecord) => void;
}

export class JobQueue {
  private readonly clock: Clock;
  private readonly scheduler: Scheduler;
  private readonly concurrency: number;
  private readonly random: () => number;
  private readonly onJobSettled: ((job: JobRecord) => void) | undefined;
  private readonly emitter = new Emitter<JobQueueEvents>();

  private readonly records = new Map<string, JobRecord>();
  /**
   * Live jobs: queued, running, or waiting out a backoff.
   *
   * A retrying job stays in this map while it waits, which keeps it occupying
   * its slot. That is deliberate: releasing the slot during a backoff would let
   * a folder where every file failed spawn its retries concurrently with the
   * next batch, multiplying the load that caused the failures in the first
   * place.
   */
  private readonly live = new Map<string, LiveJob>();
  /** Work waiting for a slot, in submission order. */
  private readonly waiting: string[] = [];
  private disposed = false;

  constructor(options: JobQueueOptions) {
    this.clock = options.clock;
    this.scheduler = options.scheduler;
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 2));
    this.random = options.random ?? Math.random;
    this.onJobSettled = options.onJobSettled;
  }

  /** Enqueue a job. It starts as soon as a slot is free. */
  enqueue<T>(request: JobRequest<T>): JobHandle<T> {
    if (this.disposed) {
      throw new Error("JobQueue: cannot enqueue after disposal");
    }
    const id = shortId("job");
    const policy = retryPolicyFor(request.kind, request.policy);
    const record = createJobRecord(
      {
        id,
        kind: request.kind,
        label: request.label,
        maxAttempts: policy.maxAttempts,
        ...(request.subject === undefined ? {} : { subject: request.subject }),
      },
      this.clock,
    );
    this.records.set(id, record);

    const live: LiveJob = {
      id,
      request: request as JobRequest<unknown>,
      policy,
      cancellation: createCancellation(),
      retryTimer: undefined,
      settle: undefined,
    };
    this.live.set(id, live);

    const done = new Promise<JobOutcome<T>>((resolve) => {
      // The cast is the queue's type erasure showing through: it stores
      // `JobRequest<unknown>` so one map can hold every kind of job, and the
      // outcome it hands back is the one the caller's own `run` produced.
      live.settle = (outcome) => resolve(outcome as JobOutcome<T>);
    });

    this.waiting.push(id);
    this.pump();

    return {
      id,
      done,
      cancel: (reason) => this.cancel(id, reason),
      record: () => this.record(id),
    };
  }

  /**
   * Cancel a job.
   *
   * A job that is not currently executing settles here and now — queued jobs,
   * and jobs waiting out a retry backoff, which have nothing running to race.
   * Leaving a backoff-waiting job "queued" until its timer elapsed would show
   * the user a job they cancelled as still about to retry, and would keep its
   * concurrency slot for the whole backoff, which is up to `maxDelayMs`.
   *
   * A *running* job is different: it is asked to stop and settles when its
   * implementation returns or throws. The queue does not race it, because a
   * half-written file is worse than a late cancellation.
   */
  cancel(id: string, reason?: string): void {
    const live = this.live.get(id);
    if (live === undefined) return;

    const state = this.record(id).state;
    if (isSettled(state)) return;

    live.cancellation.cancel(reason);

    if (state === "queued") {
      this.dropFromWaiting(id);
      this.finishAsCancelled(id);
      // A cancelled job frees its slot at once, so whatever was behind it can
      // start now rather than waiting for a timer that will never fire.
      this.pump();
    }
  }

  cancelAll(reason?: string): void {
    for (const id of [...this.live.keys()]) this.cancel(id, reason);
  }

  /** Every record, newest first — the Jobs panel's list. */
  jobs(): readonly JobRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Jobs that are queued, running, or waiting to retry. */
  active(): readonly JobRecord[] {
    return this.jobs().filter((job) => !isSettled(job.state));
  }

  job(id: string): JobRecord | undefined {
    return this.records.get(id);
  }

  /**
   * Subscribe to state changes.
   *
   * The event carries the whole record rather than a patch: a UI renders a whole
   * row from it, and reading the record back inside the listener would be a
   * second source of truth for the same render.
   */
  onChange(listener: (job: JobRecord) => void): Unsubscribe {
    return this.emitter.on("change", listener);
  }

  onSettled(listener: (job: JobRecord) => void): Unsubscribe {
    return this.emitter.on("settled", listener);
  }

  /**
   * Failures only. The brief's "never fail silently" needs a subscriber that can
   * surface an error without filtering every state transition to find it.
   */
  onFailed(listener: (job: JobRecord) => void): Unsubscribe {
    return this.emitter.on("failed", listener);
  }

  /**
   * Stop everything and release the queue.
   *
   * Running jobs are cancelled, everything else settles as cancelled, and
   * pending backoff timers are cleared: a queue that kept a retry timer alive
   * after disposal would resurrect work during shutdown, which is exactly when a
   * half-started ffmpeg is most expensive.
   *
   * A job waiting out a backoff has to be settled here rather than left to its
   * timer, because clearing that timer removes the only continuation it had: it
   * would sit in `live` as "queued" forever and its `done` promise would never
   * resolve, so `await Promise.all(jobs.map((job) => job.done))` at shutdown
   * would hang the very shutdown that disposed the queue.
   */
  dispose(): void {
    this.disposed = true;
    this.cancelAll("queue disposed");
    for (const [id, live] of [...this.live]) {
      if (live.retryTimer !== undefined) {
        this.scheduler.clearTimeout(live.retryTimer);
        live.retryTimer = undefined;
      }
      // Running jobs are deliberately left alone: they settle when their
      // implementation returns, which is what keeps a half-written file from
      // being reported as safely cancelled.
      if (this.record(id).state !== "running") this.finishAsCancelled(id);
    }
  }

  /** Drop settled records, keeping the newest `keep`. */
  prune(keep = 50): void {
    const retain = Number.isFinite(keep) ? Math.max(0, Math.floor(keep)) : 0;
    const settled = this.jobs().filter((job) => isSettled(job.state));
    for (const job of settled.slice(retain)) this.records.delete(job.id);
  }

  // --- Scheduling ----------------------------------------------------------

  /**
   * How many jobs are occupying a concurrency slot.
   *
   * A slot is held by a job that is *executing* or waiting out a backoff — not
   * by one that has never started. Counting `this.live.size` instead counts the
   * jobs still in `waiting` against the limit as well, which stalls the queue
   * permanently: the never-started jobs hold every slot, `pump` never sees a
   * free one, and the only thing that could have restarted it is the completion
   * of a job that can no longer start. With `concurrency: 1` it stalls
   * immediately — the first job does not start at all, because the job being
   * enqueued is itself the one job the map holds.
   */
  private occupiedSlots(): number {
    const queued = new Set(this.waiting);
    let used = 0;
    for (const id of this.live.keys()) if (!queued.has(id)) used += 1;
    return used;
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.occupiedSlots() < this.concurrency && this.waiting.length > 0) {
      const id = this.waiting.shift();
      if (id === undefined) return;

      const live = this.live.get(id);
      if (live === undefined) continue;
      if (live.cancellation.cancelled) {
        this.finishAsCancelled(id);
        continue;
      }
      this.start(live);
    }
  }

  private start(live: LiveJob): void {
    this.update(live.id, (record) =>
      canTransition(record.state, "running")
        ? {
            ...record,
            state: "running",
            attempts: record.attempts + 1,
            startedAt: record.startedAt ?? this.clock(),
            // The previous attempt's failure is cleared only once the next
            // attempt actually starts: while a retry waits, the Jobs panel must
            // still show what it is retrying from.
            failure: undefined,
          }
        : record,
    );

    void this.attempt(live);
  }

  private async attempt(live: LiveJob): Promise<void> {
    const context: JobContext = {
      jobId: live.id,
      cancellation: live.cancellation,
      attempt: this.record(live.id).attempts,
      report: (progress) => this.report(live.id, progress),
    };

    try {
      const value = await live.request.run(context);
      this.finish(live, value);
    } catch (error) {
      this.fail(live, error);
    }
  }

  private report(
    id: string,
    progress: { completed?: number; total?: number; subject?: string },
  ): void {
    this.update(id, (record) =>
      record.state === "running"
        ? {
            ...record,
            ...(progress.completed === undefined ? {} : { completedUnits: progress.completed }),
            ...(progress.total === undefined ? {} : { totalUnits: progress.total }),
            ...(progress.subject === undefined ? {} : { subject: progress.subject }),
          }
        : record,
    );
  }

  private finish(live: LiveJob, value: unknown): void {
    this.clearRetryTimer(live);

    // A job that returns after being cancelled *is* a cancellation: the user
    // stopped it, and what it produced is not to be trusted — a half-scanned
    // folder must not stamp `lastScanAt`.
    if (live.cancellation.cancelled) {
      this.finishAsCancelled(live.id);
      this.pump();
      return;
    }

    // Released before `pump`, or the finished job would keep holding its slot
    // and the queue would stall after `concurrency` jobs.
    this.live.delete(live.id);
    const record = this.update(live.id, (current) => ({
      ...current,
      state: "completed",
      finishedAt: this.clock(),
      failure: undefined,
      result: value,
    }));
    this.settle(live, { state: "completed", value });
    this.pump();
    this.onJobSettled?.(record);
  }

  private fail(live: LiveJob, error: unknown): void {
    const decision = decideRetry({
      job: this.record(live.id),
      error,
      policy: live.policy,
      random: this.random,
    });

    // A pure cancellation is a state, not an error. Writing it into the failure
    // record would put `errorType: "aborted", message: "Operation cancelled"`
    // against a job that is already recorded as cancelled — a failure the Jobs
    // panel can only render as "it failed, for some reason" — and would make
    // `errorType` a field every consumer has to check before believing it. A
    // *real* error that happened after the user cancelled (ffmpeg killed
    // mid-file, so an I/O error) is still recorded: it is the only account of
    // why the job did not finish.
    if (decision.reason !== "cancelled") this.recordFailure(live, error, decision.retry);

    if (live.cancellation.cancelled || decision.reason === "cancelled") {
      this.finishAsCancelled(live.id);
      this.pump();
      return;
    }

    if (decision.retry && !this.disposed) {
      this.update(live.id, (record) =>
        canTransition(record.state, "queued") ? { ...record, state: "queued" } : record,
      );

      // The backoff is a real timer, through the injected scheduler, so a test
      // advances it instantly and a desktop build gets the platform's timer. The
      // job keeps its slot while it waits (see `live`), so a wave of failures
      // cannot all retry at once.
      live.retryTimer = this.scheduler.setTimeout(() => {
        live.retryTimer = undefined;
        if (this.disposed) return;
        if (live.cancellation.cancelled) {
          this.finishAsCancelled(live.id);
          this.pump();
          return;
        }
        this.waiting.push(live.id);
        this.pump();
      }, decision.delayMs);
      return;
    }

    this.live.delete(live.id);
    const record = this.update(live.id, (current) => ({
      ...current,
      state: "failed",
      finishedAt: this.clock(),
      // The record's own failure was written by `recordFailure`; the fallback
      // exists so this type can never claim a failure happened without saying
      // what it was, which is the one thing the brief forbids.
      failure: current.failure ?? {
        errorType: "unknown",
        message: "The job failed.",
        retryCount: 0,
        retryable: false,
        at: this.clock(),
      },
    }));

    this.settle(live, { state: "failed", failure: requireFailure(record) });
    this.pump();
    this.emitter.emit("failed", record);
    this.onJobSettled?.(record);
  }

  /**
   * Write the failure the job just produced.
   *
   * `retryable` is the decision the policy already made, passed in rather than
   * derived again here, so that the record and the scheduler cannot disagree: a
   * record that says "will retry" while nothing is scheduled is precisely the
   * silent failure the brief forbids.
   */
  private recordFailure(live: LiveJob, error: unknown, retryable: boolean): void {
    const command = commandFromError(error);
    this.update(live.id, (record) => ({
      ...record,
      failure: jobFailureFrom(error, {
        // `attempts` counts the attempt that just failed, so the retries before
        // it are one fewer.
        retryCount: Math.max(0, record.attempts - 1),
        at: this.clock(),
        retryable,
        ...(command === undefined ? {} : { command }),
      }),
    }));
  }

  private finishAsCancelled(id: string): void {
    const live = this.live.get(id);
    if (live === undefined) return;

    this.clearRetryTimer(live);
    this.dropFromWaiting(id);
    this.live.delete(id);

    const record = this.update(id, (current) =>
      isSettled(current.state)
        ? current
        : {
            ...current,
            state: "cancelled",
            finishedAt: this.clock(),
            // A cancelled job keeps the failure it already had — the user
            // cancelled a job that was in trouble, and hiding the reason would
            // lose the only record of why — but `retryable` is forced false,
            // because nothing will retry it.
            failure:
              current.failure === undefined ? undefined : { ...current.failure, retryable: false },
          },
    );

    if (record.state !== "cancelled") return;
    live.settle?.({ state: "cancelled" });
    this.emitter.emit("settled", record);
    this.onJobSettled?.(record);
  }

  private settle(live: LiveJob, outcome: JobOutcome<unknown>): void {
    live.settle?.(outcome);
    const record = this.records.get(live.id);
    if (record !== undefined) this.emitter.emit("settled", record);
  }

  private clearRetryTimer(live: LiveJob): void {
    if (live.retryTimer === undefined) return;
    this.scheduler.clearTimeout(live.retryTimer);
    live.retryTimer = undefined;
  }

  private dropFromWaiting(id: string): void {
    const index = this.waiting.indexOf(id);
    if (index >= 0) this.waiting.splice(index, 1);
  }

  private record(id: string): JobRecord {
    const record = this.records.get(id);
    if (record === undefined) {
      // Unreachable: a record is created in `enqueue` and only deleted by
      // `prune`, which never touches a live job. Throwing rather than returning
      // a placeholder keeps a bookkeeping slip visible instead of turning it
      // into a job that reports the wrong state.
      throw new Error(`JobQueue: no record for job ${id}`);
    }
    return record;
  }

  /** Write a record and emit. The single place either happens. */
  private update(id: string, change: (record: JobRecord) => JobRecord): JobRecord {
    const current = this.record(id);
    const next = change(current);
    if (next !== current) {
      this.records.set(id, next);
      this.emitter.emit("change", next);
    }
    return next;
  }
}

interface LiveJob {
  readonly id: string;
  readonly request: JobRequest<unknown>;
  readonly policy: RetryPolicy;
  readonly cancellation: Cancellation;
  retryTimer: TimerHandle | undefined;
  settle: ((outcome: JobOutcome<unknown>) => void) | undefined;
}

function isSettled(state: JobState): boolean {
  return state === "completed" || state === "failed" || state === "cancelled";
}

/**
 * The failure a settled record must carry.
 *
 * A type-level guard rather than a cast: a `failed` job with no failure record
 * is the exact state the brief forbids, and this makes it unrepresentable
 * instead of merely unlikely.
 */
function requireFailure(record: JobRecord): JobFailure {
  if (record.failure === undefined) {
    throw new Error("JobQueue: a failed job must carry a failure record");
  }
  return record.failure;
}
