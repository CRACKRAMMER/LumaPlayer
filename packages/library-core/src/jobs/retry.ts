/**
 * Whether to try again (§ 五十四), as a pure function.
 *
 * ## Why this is a function and not a loop
 *
 * The brief requires bounded retry with permanent errors never retried, and
 * names one explicitly: an unsupported codec. The tempting implementation is a
 * `retry(fn, { attempts: 3 })` call around each job — which is exactly how that
 * rule gets broken, because the decision ("is this worth trying again?") then
 * lives inside an async control-flow helper that a test can only reach by
 * running real timers and real failures.
 *
 * `decideRetry` takes a job, an error and a policy, and returns a decision. No
 * timers, no clock, no IO. Every rule below is therefore testable by calling it,
 * and the scheduler that *does* wait does nothing but honour the result.
 *
 * ## The taxonomy is media-core's
 *
 * `MediaErrorKind` and its per-kind retryability already exist in
 * `@luma/media-core`, and are already used by the playback pipeline. A second
 * taxonomy here would eventually disagree with the first — the same error would
 * be retried by the scanner and abandoned by the player — so this module
 * re-derives nothing: it reads `MediaError.retryable`, which media-core set from
 * `DEFAULT_RETRYABLE`, and adds only the rules a *job* needs on top.
 *
 * ## The conservative default
 *
 * An error the taxonomy could not classify (`unknown`) is treated as
 * **permanent** unless a caller opts in with `retryableUnknownErrors`. That
 * looks backwards — "unknown" is the one case where trying again might help —
 * but the failure mode it prevents is worse than the one it causes: retrying an
 * unclassified error three times with backoff turns one confusing failure into
 * four, delays the message the user needs, and hides a bug in the taxonomy
 * behind a retry log. Retrying when unsure is a habit that only looks safe.
 *
 * The exceptions, in both directions, are explicit and named:
 *  - `aborted` is never retried — the user cancelled, and a "retry" here would
 *    resurrect work they stopped (media-core's `isRetryable` already refuses it).
 *  - `unsupported-format` is never retried — the codec is absent, and no amount
 *    of waiting adds it. This is the brief's named case.
 *  - `network` and `stream-server` are retried — both are, by definition,
 *    conditions that change on their own.
 */

import { isRetryable, toMediaError, type MediaErrorKind } from "@luma/media-core";
import type { JobKind, JobRecord } from "./job";

/**
 * Largest attempt count a policy may name.
 *
 * The brief requires retry to be bounded, so the bound is enforced here rather
 * than trusted: a settings file or a caller passing `maxAttempts: 1e9` would
 * otherwise produce a job that retries for a week. Five is the ceiling because a
 * sixth attempt of a 4-second backoff chain is already over a minute of waiting,
 * which no user is still watching.
 */
export const MAX_JOB_ATTEMPTS_CEILING = 5;

export interface RetryPolicy {
  /** Total attempts, the first one included. `1` means "no retries". */
  readonly maxAttempts: number;
  /** Delay before the first retry. Doubles per attempt. */
  readonly baseDelayMs: number;
  /** Ceiling on the backoff, so the last wait is not absurd. */
  readonly maxDelayMs: number;
  /** Fraction of the delay randomised, `0`–`1`, to avoid a thundering herd. */
  readonly jitter: number;
  /** Whether an unclassified error may be retried. See the header. */
  readonly retryableUnknownErrors: boolean;
  /** Extra kinds this caller knows are transient in its context. */
  readonly extraRetryableKinds?: readonly MediaErrorKind[];
}

/**
 * Defaults, per kind.
 *
 * They differ because the cost of a retry does: re-probing a file costs a
 * second and can fix a transient read error, while re-running a transcode costs
 * minutes of CPU and is retried only once, because a transcode that failed for a
 * transient reason (a full disk, a killed process) is often better surfaced than
 * repeated. A scan is not retried at all — the *file* failed, not the scan, and
 * the next scan will pick it up; retrying the whole folder would re-walk
 * thousands of entries to reach one.
 */
export const DEFAULT_JOB_RETRY: Readonly<Record<JobKind, RetryPolicy>> = {
  "library-scan": { ...base(2, 1_000), maxAttempts: 1 },
  probe: base(3, 500),
  thumbnail: base(2, 500),
  "preview-sprite": base(2, 1_000),
  waveform: base(2, 1_000),
  "cache-cleanup": base(2, 250),
  transcode: base(2, 2_000),
};

function base(maxAttempts: number, baseDelayMs: number): RetryPolicy {
  return {
    maxAttempts,
    baseDelayMs,
    maxDelayMs: 30_000,
    jitter: 0.25,
    retryableUnknownErrors: false,
  };
}

/**
 * Why a decision came out the way it did.
 *
 * Returned rather than logged so a caller can render it and a test can assert
 * it; "we did not retry" is exactly the kind of fact that otherwise only exists
 * in a log nobody reads.
 */
export type RetryReason =
  /** Transient, and attempts remain. */
  | "transient"
  /** A permanent error: trying again cannot change the answer. */
  | "permanent"
  /** The codec or container is not supported. The brief's named case. */
  | "unsupported-format"
  /** The user cancelled. Not a failure, and not retried. */
  | "cancelled"
  /** No attempts left. */
  | "attempts-exhausted"
  /** Unclassified, and the policy does not retry those. */
  | "unclassified"
  /** Already settled: a retry would resurrect a finished job. */
  | "settled";

export interface RetryDecision {
  readonly retry: boolean;
  readonly reason: RetryReason;
  /** Wait before the next attempt. `0` when not retrying. */
  readonly delayMs: number;
  /** The attempt number the retry would be (`job.attempts + 1`). */
  readonly nextAttempt: number;
  /** Explanation for diagnostics and for the Jobs panel. */
  readonly explanation: string;
}

export interface RetryInput {
  readonly job: JobRecord;
  readonly error: unknown;
  /** Overrides the kind's default. Settings supply this (§ 五十四). */
  readonly policy?: RetryPolicy;
  /** Injectable randomness, so the jitter is deterministic in a test. */
  readonly random?: () => number;
}

/**
 * The policy in force for a kind, clamped into a usable range.
 *
 * Takes the kind rather than a whole job because the queue needs a policy
 * *before* the job's first record exists — to know how many attempts to promise
 * the UI — and a policy taken from a not-yet-started record is the kind of
 * circular reasoning that leaves `maxAttempts` at 1 forever.
 */
export function retryPolicyFor(kind: JobKind, override?: RetryPolicy): RetryPolicy {
  const policy = override ?? DEFAULT_JOB_RETRY[kind];
  return {
    ...policy,
    maxAttempts: clampAttempts(policy.maxAttempts),
    baseDelayMs: nonNegative(policy.baseDelayMs, 500),
    maxDelayMs: nonNegative(policy.maxDelayMs, 30_000),
    jitter: Math.min(1, Math.max(0, policy.jitter)),
  };
}

/**
 * The decision.
 *
 * Order matters and is deliberate: cancellation is checked before anything else
 * (a cancelled job is not a failure to retry, whatever the error says), then the
 * permanent kinds, then the attempt budget. Checking the budget first would
 * report "attempts exhausted" for an unsupported codec, which is a different —
 * and misleading — message for a user.
 */
export function decideRetry(input: RetryInput): RetryDecision {
  const { job } = input;
  const policy = retryPolicyFor(job.kind, input.policy);

  if (job.state === "completed" || job.state === "cancelled") {
    return no("settled", job, policy, `The job is already ${job.state}.`);
  }

  const mediaError = toMediaError(input.error);

  if (mediaError.kind === "aborted") {
    return no("cancelled", job, policy, "The job was cancelled.");
  }

  // Checked before the escape hatch below, because it is not negotiable: the
  // brief names unsupported codecs as never-retried, and a policy that could
  // list its way past that would make the rule a default rather than a rule.
  if (mediaError.kind === "unsupported-format") {
    return no(
      "unsupported-format",
      job,
      policy,
      "This format is not supported, and retrying cannot change that.",
    );
  }

  // `isRetryable` is media-core's own verdict, read rather than re-derived. The
  // caller's extra kinds are an override in the *lenient* direction only, for a
  // context that knows better than the taxonomy — "this particular host's 404 is
  // a cold cache", say. There is deliberately no way to force a kind to be
  // permanent: that only removes attempts, and a caller who wants that can set
  // `maxAttempts: 1`.
  const forced = policy.extraRetryableKinds?.includes(mediaError.kind) ?? false;
  if (mediaError.kind === "unknown") {
    // Judged by the policy rather than by the taxonomy, and therefore *before*
    // the generic verdict below: media-core marks `unknown` as not retryable, so
    // reading that first would refuse every unclassified error and leave
    // `retryableUnknownErrors` with no effect whatsoever. An option that is
    // documented and inert is worse than no option, because a caller sets it,
    // believes it, and gets the opposite of what it says.
    if (!forced && !policy.retryableUnknownErrors) {
      return no(
        "unclassified",
        job,
        policy,
        "The failure could not be classified, so it is not retried.",
      );
    }
  } else if (!forced && !isRetryable(mediaError)) {
    return no(
      "permanent",
      job,
      policy,
      `${describeKind(mediaError.kind)} cannot be resolved by retrying.`,
    );
  }

  if (job.attempts >= policy.maxAttempts) {
    return no(
      "attempts-exhausted",
      job,
      policy,
      `Gave up after ${job.attempts} ${job.attempts === 1 ? "attempt" : "attempts"}.`,
    );
  }

  const delayMs = backoffDelayMs(job.attempts, policy, input.random);
  return {
    retry: true,
    reason: "transient",
    delayMs,
    nextAttempt: job.attempts + 1,
    explanation: `Retrying in ${formatSeconds(delayMs)} (attempt ${job.attempts + 1} of ${policy.maxAttempts}).`,
  };
}

/**
 * Exponential backoff with jitter, as a number of milliseconds.
 *
 * Jitter is applied *downwards* only (`delay * (1 - jitter * r)`) rather than in
 * both directions: a job that has already failed should not be retried sooner
 * than its backoff says, and the point of jitter here is to spread a batch of
 * files that failed together at the same moment, not to make any one of them
 * faster.
 *
 * `attempt` is the number of attempts *already made*, so the first retry waits
 * `baseDelayMs`.
 */
export function backoffDelayMs(
  attempt: number,
  policy: RetryPolicy,
  random: () => number = Math.random,
): number {
  const steps = Math.max(0, Math.min(16, Math.floor(attempt)));
  const exponential = policy.baseDelayMs * 2 ** steps;
  const capped = Math.min(policy.maxDelayMs, exponential);
  const spread = capped * policy.jitter * clamp01(random());
  return Math.max(0, Math.round(capped - spread));
}

/**
 * Whether a job should be offered to the user as retryable, for the Jobs panel.
 *
 * Separate from `decideRetry` because the UI asks the question *after* a job has
 * settled, and needs the answer without an error in hand.
 */
export function isManuallyRetryable(job: JobRecord): boolean {
  if (job.state !== "failed") return false;
  const failure = job.failure;
  if (failure === undefined) return false;
  // A permanent failure is not worth a button: offering "Try again" for an
  // unsupported codec teaches the user that the button does nothing.
  return (
    failure.retryable || failure.errorType === "network" || failure.errorType === "stream-server"
  );
}

function no(
  reason: RetryReason,
  job: JobRecord,
  policy: RetryPolicy,
  explanation: string,
): RetryDecision {
  return {
    retry: false,
    reason,
    delayMs: 0,
    nextAttempt: job.attempts,
    explanation: `${explanation} (policy allows ${policy.maxAttempts} ${policy.maxAttempts === 1 ? "attempt" : "attempts"})`,
  };
}

function describeKind(kind: MediaErrorKind): string {
  switch (kind) {
    case "file-not-found":
      return "The file is missing";
    case "permission":
      return "Permission was refused";
    case "decode":
      return "Decoding failed";
    case "metadata":
      return "The metadata could not be read";
    case "subtitle-parse":
      return "The subtitle file could not be parsed";
    case "transcode":
      return "The conversion failed";
    default:
      return "This failure";
  }
}

function clampAttempts(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_JOB_ATTEMPTS_CEILING, Math.max(1, Math.floor(value)));
}

function nonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function formatSeconds(ms: number): string {
  if (ms < 1_000) return `${ms} ms`;
  return `${Math.round(ms / 100) / 10} s`;
}
