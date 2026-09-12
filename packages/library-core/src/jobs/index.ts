/**
 * Background jobs: one abstraction for scanning, probing, thumbnails, preview
 * sprites, waveforms, cache cleanup and transcoding (§ 五十二–五十四).
 *
 * The three files divide the concern along the line the rules fall on:
 * `job.ts` is the record and its failure shape (what a caller can *see*),
 * `retry.ts` is the decision (pure, so it is testable without a timer), and
 * `queue.ts` is the runner (the only part that touches time).
 */

export {
  JOB_KINDS,
  JOB_STATES,
  MAX_FAILURE_MESSAGE_LENGTH,
  MAX_STDERR_SUMMARY_LENGTH,
  canTransition,
  commandFromError,
  createJobRecord,
  describeJob,
  isJobSettled,
  jobDurationMs,
  jobFailure,
  jobFailureFrom,
  jobFraction,
  redactFreeText,
  summariseStderr,
} from "./job";
export type {
  JobCommand,
  JobFailure,
  JobFailureInput,
  JobInit,
  JobKind,
  JobRecord,
  JobState,
} from "./job";

export {
  DEFAULT_JOB_RETRY,
  MAX_JOB_ATTEMPTS_CEILING,
  backoffDelayMs,
  decideRetry,
  isManuallyRetryable,
  retryPolicyFor,
} from "./retry";
export type { RetryDecision, RetryInput, RetryPolicy, RetryReason } from "./retry";

export { JobQueue } from "./queue";
export type {
  JobContext,
  JobHandle,
  JobOutcome,
  JobQueueEvents,
  JobQueueOptions,
  JobRequest,
} from "./queue";
