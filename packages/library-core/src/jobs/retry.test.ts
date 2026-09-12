/**
 * The retry decision, tested as the pure function it is (§ 五十四).
 *
 * No timers, no clock, no sleeping: every rule is a call. The rules that matter
 * most are the ones that say *no* — an unsupported codec, a cancellation, and an
 * error nobody could classify.
 */

import { describe, expect, it } from "vitest";
import { MediaError, unsupportedFormatError, type MediaErrorKind } from "@luma/media-core";
import { createManualClock } from "../clock";
import { createJobRecord, type JobRecord, type JobKind } from "./job";
import {
  DEFAULT_JOB_RETRY,
  MAX_JOB_ATTEMPTS_CEILING,
  backoffDelayMs,
  decideRetry,
  isManuallyRetryable,
  retryPolicyFor,
  type RetryPolicy,
} from "./retry";

const clock = createManualClock(1_000);

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    ...createJobRecord({ id: "job-1", kind: "probe", label: "Probing", maxAttempts: 3 }, clock.now),
    state: "running",
    attempts: 1,
    ...overrides,
  };
}

function policy(overrides: Partial<RetryPolicy> = {}): RetryPolicy {
  return {
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
    jitter: 0,
    retryableUnknownErrors: false,
    ...overrides,
  };
}

describe("retryPolicyFor", () => {
  it("gives every job kind a bounded policy", () => {
    // The brief requires retry to be bounded, so no kind may be left without a
    // ceiling — and a sixth attempt is already over a minute of waiting.
    for (const kind of Object.keys(DEFAULT_JOB_RETRY) as JobKind[]) {
      const resolved = retryPolicyFor(kind);
      expect(resolved.maxAttempts).toBeGreaterThanOrEqual(1);
      expect(resolved.maxAttempts).toBeLessThanOrEqual(MAX_JOB_ATTEMPTS_CEILING);
      expect(resolved.baseDelayMs).toBeGreaterThan(0);
      expect(resolved.jitter).toBeGreaterThanOrEqual(0);
      expect(resolved.jitter).toBeLessThanOrEqual(1);
    }
  });

  it("does not retry a library scan at all", () => {
    // The *file* failed, not the scan; the next scan picks it up, and retrying
    // the whole folder would re-walk thousands of entries to reach one file.
    expect(retryPolicyFor("library-scan").maxAttempts).toBe(1);
    expect(retryPolicyFor("probe").maxAttempts).toBeGreaterThan(1);
  });

  it("clamps a policy that a settings file could have written", () => {
    // `maxAttempts: 1e9` would otherwise be a job that retries for a week.
    expect(retryPolicyFor("probe", policy({ maxAttempts: 1e9 })).maxAttempts).toBe(
      MAX_JOB_ATTEMPTS_CEILING,
    );
    expect(retryPolicyFor("probe", policy({ maxAttempts: 0 })).maxAttempts).toBe(1);
    expect(retryPolicyFor("probe", policy({ maxAttempts: Number.NaN })).maxAttempts).toBe(1);
    expect(retryPolicyFor("probe", policy({ maxAttempts: 2.7 })).maxAttempts).toBe(2);
  });

  it("clamps the delays and the jitter independently", () => {
    const resolved = retryPolicyFor(
      "probe",
      policy({ baseDelayMs: -1, maxDelayMs: -1, jitter: 5 }),
    );
    expect(resolved.baseDelayMs).toBe(500);
    expect(resolved.maxDelayMs).toBe(30_000);
    expect(resolved.jitter).toBe(1);
  });
});

describe("decideRetry — the permanent cases", () => {
  it("never retries an unsupported codec, which the brief names explicitly", () => {
    const decision = decideRetry({
      job: job({ attempts: 1 }),
      error: unsupportedFormatError("HEVC is not supported in this browser"),
      policy: policy({ maxAttempts: 5 }),
    });

    expect(decision.retry).toBe(false);
    expect(decision.reason).toBe("unsupported-format");
    expect(decision.delayMs).toBe(0);
    expect(decision.explanation).toContain("cannot change that");
  });

  it("refuses it even when a caller lists it as retryable in its context", () => {
    // The escape hatch is for a *transient* kind the taxonomy is wrong about.
    // If it could reach `unsupported-format` the brief's rule would be a default
    // rather than a rule.
    const decision = decideRetry({
      job: job(),
      error: unsupportedFormatError("no codec"),
      policy: policy({ maxAttempts: 5, extraRetryableKinds: ["unsupported-format"] }),
    });

    expect(decision.retry).toBe(false);
    expect(decision.reason).toBe("unsupported-format");
  });

  it("never retries a cancellation, whatever the error says", () => {
    // A "retry" here would resurrect work the user explicitly stopped.
    const decision = decideRetry({
      job: job(),
      error: new MediaError("aborted", "The user cancelled"),
      policy: policy({ maxAttempts: 5 }),
    });

    expect(decision.retry).toBe(false);
    expect(decision.reason).toBe("cancelled");
  });

  it("does not retry a file that is gone or a permission refusal", () => {
    // Retrying these wastes time and floods the log, which the brief forbids.
    for (const kind of ["file-not-found", "permission", "decode", "metadata"] as MediaErrorKind[]) {
      const decision = decideRetry({
        job: job(),
        error: new MediaError(kind, "nope"),
        policy: policy({ maxAttempts: 5 }),
      });
      expect(decision.retry).toBe(false);
      expect(decision.reason).toBe("permanent");
    }
  });

  it("treats an unclassified error as permanent unless the policy opts in", () => {
    // Retrying an unclassified error turns one confusing failure into four and
    // hides a bug in the taxonomy behind a retry log.
    const error = new Error("something odd");
    const strict = decideRetry({ job: job(), error, policy: policy({ maxAttempts: 5 }) });
    expect(strict.retry).toBe(false);
    expect(strict.reason).toBe("unclassified");

    // ...and the opt-in has to actually change the answer. media-core marks
    // `unknown` as not retryable, so a policy read *after* that verdict would
    // leave this option inert while still documenting it.
    const lenient = decideRetry({
      job: job(),
      error,
      policy: policy({ maxAttempts: 5, retryableUnknownErrors: true }),
    });
    expect(lenient.retry).toBe(true);
    expect(lenient.reason).toBe("transient");
  });

  it("still counts the attempts for an opted-in unclassified error", () => {
    // The opt-in lifts the kind rule, not the budget: an unknown error that has
    // used its attempts is finished like any other.
    const decision = decideRetry({
      job: job({ attempts: 2, maxAttempts: 2 }),
      error: new Error("something odd"),
      policy: policy({ maxAttempts: 2, retryableUnknownErrors: true }),
    });
    expect(decision.reason).toBe("attempts-exhausted");
  });

  it("refuses a job that has already settled", () => {
    // Otherwise a retry resurrects a job the UI has already drawn as finished.
    for (const state of ["completed", "cancelled"] as const) {
      const decision = decideRetry({
        job: job({ state }),
        error: new MediaError("network", "offline"),
        policy: policy(),
      });
      expect(decision.retry).toBe(false);
      expect(decision.reason).toBe("settled");
    }
  });

  it("reports the attempts budget, not the error, when the attempts are gone", () => {
    const decision = decideRetry({
      job: job({ attempts: 3, maxAttempts: 3 }),
      error: new MediaError("network", "offline"),
      policy: policy({ maxAttempts: 3 }),
    });

    expect(decision.reason).toBe("attempts-exhausted");
    expect(decision.explanation).toContain("3 attempts");
  });

  it("names a single attempt in the singular", () => {
    const decision = decideRetry({
      job: job({ attempts: 1 }),
      error: new MediaError("network", "offline"),
      policy: policy({ maxAttempts: 1 }),
    });
    expect(decision.explanation).toContain("1 attempt)");
  });
});

describe("decideRetry — the transient cases", () => {
  it("retries a network failure, because it changes on its own", () => {
    const decision = decideRetry({
      job: job({ attempts: 1 }),
      error: new MediaError("network", "offline"),
      policy: policy({ maxAttempts: 3 }),
    });

    expect(decision.retry).toBe(true);
    expect(decision.reason).toBe("transient");
    expect(decision.nextAttempt).toBe(2);
    expect(decision.delayMs).toBeGreaterThan(0);
  });

  it("retries a localhost stream server failure", () => {
    expect(
      decideRetry({
        job: job(),
        error: new MediaError("stream-server", "refused the token"),
        policy: policy(),
      }).retry,
    ).toBe(true);
  });

  it("retries a kind the caller declares transient in its context", () => {
    // "This host's 404 is a cold cache" — a fact the taxonomy cannot know.
    const decision = decideRetry({
      job: job(),
      error: new MediaError("file-not-found", "404"),
      policy: policy({ extraRetryableKinds: ["file-not-found"] }),
    });

    expect(decision.retry).toBe(true);
    expect(decision.reason).toBe("transient");
  });

  it("counts the attempt the retry would be", () => {
    expect(
      decideRetry({
        job: job({ attempts: 2 }),
        error: new MediaError("network", "x"),
        policy: policy({ maxAttempts: 3 }),
      }).nextAttempt,
    ).toBe(3);
  });

  it("says how long the wait is, so the Jobs panel can show it", () => {
    // One attempt has already been made, so the wait is one doubling past the
    // base delay — not the base delay itself.
    const decision = decideRetry({
      job: job({ attempts: 1 }),
      error: new MediaError("network", "offline"),
      policy: policy({ baseDelayMs: 2_000, jitter: 0 }),
    });
    expect(decision.explanation).toContain("4 s");
  });
});

describe("backoffDelayMs", () => {
  it("doubles per attempt, from the base delay", () => {
    // attempt = attempts already made, so the first retry waits `baseDelayMs`.
    const p = policy({ baseDelayMs: 1_000, jitter: 0 });
    expect(backoffDelayMs(1, p)).toBe(2_000);
    expect(backoffDelayMs(2, p)).toBe(4_000);
    expect(backoffDelayMs(3, p)).toBe(8_000);
  });

  it("stops at the ceiling", () => {
    const p = policy({ baseDelayMs: 1_000, maxDelayMs: 5_000, jitter: 0 });
    expect(backoffDelayMs(10, p)).toBe(5_000);
  });

  it("applies jitter downwards only, so a failed job is never retried early", () => {
    // The point is to spread a batch that failed together, not to make any one
    // of them faster.
    const p = policy({ baseDelayMs: 1_000, jitter: 0.25 });
    const noRandom = backoffDelayMs(1, p, () => 0);
    const fullRandom = backoffDelayMs(1, p, () => 1);
    const middle = backoffDelayMs(1, p, () => 0.5);

    expect(noRandom).toBe(2_000);
    expect(fullRandom).toBe(1_500);
    expect(middle).toBe(1_750);
    expect(fullRandom).toBeLessThanOrEqual(noRandom);
  });

  it("produces the same delay for the same random value, so a test can assert it", () => {
    const p = policy({ jitter: 0.5 });
    expect(backoffDelayMs(2, p, () => 0.3)).toBe(backoffDelayMs(2, p, () => 0.3));
  });

  it("never returns a negative or non-finite delay", () => {
    // A negative delay would be a `setTimeout` that fires immediately, turning
    // a backoff into a hot loop.
    const p = policy({ jitter: 1 });
    expect(backoffDelayMs(1, p, () => Number.NaN)).toBeGreaterThanOrEqual(0);
    expect(backoffDelayMs(1, p, () => 5)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(backoffDelayMs(1, p, () => -3))).toBe(true);
    expect(backoffDelayMs(0, p, () => 0)).toBeGreaterThanOrEqual(0);
  });

  it("does not overflow to Infinity for a large attempt count", () => {
    const p = policy({ baseDelayMs: 1_000, maxDelayMs: 30_000, jitter: 0 });
    expect(backoffDelayMs(1_000, p)).toBe(30_000);
  });
});

describe("isManuallyRetryable", () => {
  it("offers a button for a failure that could plausibly succeed next time", () => {
    const failure = {
      errorType: "network" as const,
      message: "offline",
      retryCount: 2,
      retryable: false,
      at: 0,
    };
    expect(isManuallyRetryable(job({ state: "failed", failure }))).toBe(true);
  });

  it("does not offer one for an unsupported codec", () => {
    // Offering "Try again" for a codec the machine does not have teaches the
    // user that the button does nothing.
    const failure = {
      errorType: "unsupported-format" as const,
      message: "no HEVC",
      retryCount: 0,
      retryable: false,
      at: 0,
    };
    expect(isManuallyRetryable(job({ state: "failed", failure }))).toBe(false);
  });

  it("is not offered for a job that has not failed, or one with no record", () => {
    expect(isManuallyRetryable(job({ state: "completed" }))).toBe(false);
    expect(isManuallyRetryable(job({ state: "cancelled" }))).toBe(false);
    expect(isManuallyRetryable(job({ state: "failed" }))).toBe(false);
  });
});
