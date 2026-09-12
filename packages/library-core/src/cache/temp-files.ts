/**
 * Temp-file lifecycle (§ 五十六).
 *
 * FFmpeg writes partial output next to its input or in a scratch directory, and
 * a transcode that is cancelled, crashes, or is killed with the process leaves
 * it behind. Left alone, a few interrupted 4 GB transcodes fill a disk. The
 * brief names the four situations that must reclaim them — app startup, job
 * completion, job cancellation, and recovery after an abnormal exit — and this
 * module turns those into a decision.
 *
 * ## What makes a temp file an orphan
 *
 * Not age, and not "it is in the temp directory". The reliable signal is
 * *ownership*: every record carries the id of the run that created it, and every
 * run mints a fresh id at startup. A record whose owner is not the current run,
 * or whose owning job is no longer known to the runner, cannot still be needed
 * by anyone — nothing will ever read it again.
 *
 * Age is only the fallback for records that carry no job at all. Using age as the
 * primary rule is what makes the naive version of this dangerous: a long
 * transcode legitimately holds a temp file for an hour, and a one-hour age limit
 * would delete the output of the job that is busy producing it.
 *
 * ## What is never reclaimed
 *
 * A file belonging to a job that is *running right now*. That check comes first,
 * before every other rule including the age fallback, for the same reason the
 * cache never evicts an entry in use: deleting the scratch file of a live job
 * turns a slow operation into a failed one, at the worst possible moment.
 *
 * ## Promotion
 *
 * A job's output is not always garbage. A remux writes a temp file and, on
 * success, the platform moves it into the cache so a second play is instant;
 * that record is flagged `promote` and is deliberately *kept* when its job
 * completes, because deleting it at exactly the moment it becomes useful is the
 * bug this flag exists to prevent. The age fallback catches it if the promotion
 * never happens.
 */

/**
 * One scratch file Luma created.
 *
 * The path is here — unlike a job failure record, which redacts it (§ 五十三) —
 * because this is a *local instruction* to delete a specific file, not
 * diagnostics that leave the machine. Hiding it from the deleter would make the
 * record useless.
 */
export interface TempFileRecord {
  readonly path: string;
  /** The run that created it. `TempFileRecord` from another id is an orphan. */
  readonly ownerId: string;
  readonly jobId?: string;
  readonly createdAt: number;
  readonly sizeBytes?: number;
  /**
   * True when a successful completion should move this into the cache rather
   * than delete it.
   */
  readonly promote?: boolean;
  /** Set once the promotion succeeded; after this the record is not a temp file. */
  readonly promotedAt?: number;
}

/**
 * What the runner knows about each job.
 *
 * Passed as sets rather than as a query function so the decision stays pure and
 * so a caller cannot accidentally make it depend on iteration order.
 */
export interface TempFileContext {
  readonly now: number;
  /** This run's id. Anything else belongs to a run that is no longer alive. */
  readonly currentOwnerId: string;
  readonly activeJobIds: ReadonlySet<string>;
  readonly completedJobIds: ReadonlySet<string>;
  readonly cancelledJobIds: ReadonlySet<string>;
  /**
   * Age past which a record with no live owner is reclaimed. Only consulted for
   * records whose ownership cannot otherwise be decided.
   */
  readonly maxAgeMs: number;
  /** True for the sweep at startup, where nothing is active yet by definition. */
  readonly startup?: boolean;
}

export type ReclaimReason =
  /** Created by a previous run of the app that did not clean up after itself. */
  | "startup-orphan"
  /** Owned by a different live run; not ours to reason about beyond deleting. */
  | "foreign-owner"
  /** Its job finished and did not promote it. */
  | "job-completed"
  /** Its job was cancelled, so whatever it wrote is incomplete by definition. */
  | "job-cancelled"
  /** Its job is not known to the runner any more. */
  | "job-unknown"
  /** No job, no owner, older than the limit. */
  | "expired";

export interface Reclamation {
  readonly record: TempFileRecord;
  readonly reason: ReclaimReason;
}

export interface TempFileReclamationPlan {
  /** Delete these. Order is oldest first, so a partial run still makes progress. */
  readonly reclaim: readonly Reclamation[];
  /** Files that stay, for a reason the caller can display. */
  readonly keep: readonly TempFileRecord[];
  /** Kept specifically because their job is running. Never a reclaim candidate. */
  readonly active: readonly TempFileRecord[];
  readonly reclaimBytes: number;
}

/**
 * Decide which temp files are orphaned.
 *
 * The order of the checks is the specification:
 *
 *  1. A job that is running now wins over everything else.
 *  2. A cancelled job's files are always garbage — a cancelled transcode left a
 *     partial file, and a partial file is not a cache entry.
 *  3. A completed job's files are garbage *unless* flagged for promotion; that
 *     record stays so the platform can move it, and the age fallback will catch
 *     it if nothing ever does.
 *  4. At startup, anything not active is from a previous run. That is the
 *     abnormal-exit recovery case: nobody is going to come back for it.
 *  5. Otherwise, an owner that is not this run, or a job the runner no longer
 *     knows, means the same thing — reclaim.
 *  6. A record with no job at all only expires by age.
 */
export function planTempFileReclamation(
  records: readonly TempFileRecord[],
  context: TempFileContext,
): TempFileReclamationPlan {
  const reclaim: Reclamation[] = [];
  const keep: TempFileRecord[] = [];
  const active: TempFileRecord[] = [];

  const ordered = [...records].sort((a, b) => a.createdAt - b.createdAt);

  for (const record of ordered) {
    const jobId = record.jobId;

    if (jobId !== undefined && context.activeJobIds.has(jobId)) {
      active.push(record);
      keep.push(record);
      continue;
    }

    const reason = orphanReason(record, context);
    if (reason === undefined) {
      keep.push(record);
      continue;
    }
    reclaim.push({ record, reason });
  }

  return {
    reclaim,
    keep,
    active,
    reclaimBytes: reclaim.reduce((sum, entry) => sum + positive(entry.record.sizeBytes), 0),
  };
}

/** Why a record is an orphan, or `undefined` when it should be kept. */
export function orphanReason(
  record: TempFileRecord,
  context: TempFileContext,
): ReclaimReason | undefined {
  const jobId = record.jobId;

  // A running job's scratch file is never an orphan, whatever its age.
  if (jobId !== undefined && context.activeJobIds.has(jobId)) return undefined;

  if (jobId !== undefined && context.cancelledJobIds.has(jobId)) return "job-cancelled";

  if (jobId !== undefined && context.completedJobIds.has(jobId)) {
    // The promotion window: a completed job's output becomes a cache entry, and
    // deleting it here would destroy the thing the job was run to produce.
    if (record.promote === true && record.promotedAt === undefined) return undefined;
    return "job-completed";
  }

  if (context.startup === true) {
    // Nothing is running at startup, so a record that survived to here was left
    // by a run that did not exit cleanly. This is the abnormal-exit recovery.
    return record.ownerId === context.currentOwnerId ? "startup-orphan" : "foreign-owner";
  }

  if (record.ownerId !== context.currentOwnerId) return "foreign-owner";
  if (jobId !== undefined) return "job-unknown";

  return expired(record, context) ? "expired" : undefined;
}

/** A promotion succeeded: the file now belongs to the cache, not to the job. */
export function markPromoted(record: TempFileRecord, now: number): TempFileRecord {
  return { ...record, promotedAt: now };
}

/** Whether a record should be dropped from the temp index entirely. */
export function isSettled(record: TempFileRecord): boolean {
  return record.promotedAt !== undefined;
}

function expired(record: TempFileRecord, context: TempFileContext): boolean {
  if (!Number.isFinite(context.maxAgeMs) || context.maxAgeMs <= 0) return false;
  return context.now - record.createdAt >= context.maxAgeMs;
}

function positive(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}
