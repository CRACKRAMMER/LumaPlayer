/**
 * The job record and its failure (§ 五十二, 五十三). The brief's rule is that
 * nothing fails silently, so the tests here are about what a failure record
 * *contains*: enough to act on, and no user path.
 */

import { describe, expect, it } from "vitest";
import { MediaError, unsupportedFormatError } from "@luma/media-core";
import { createManualClock } from "../clock";
import {
  JOB_KINDS,
  JOB_STATES,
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
  type JobRecord,
} from "./job";

const clock = createManualClock(1_000);

function record(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    ...createJobRecord({ id: "job-1", kind: "probe", label: "Probing", maxAttempts: 3 }, clock.now),
    ...overrides,
  };
}

const failureInput = { retryCount: 0, at: 5_000, retryable: false };

describe("the taxonomy", () => {
  it("has one kind per background operation, and five states", () => {
    expect([...JOB_KINDS]).toEqual([
      "library-scan",
      "probe",
      "thumbnail",
      "preview-sprite",
      "waveform",
      "cache-cleanup",
      "transcode",
    ]);
    expect([...JOB_STATES]).toEqual(["queued", "running", "completed", "failed", "cancelled"]);
  });

  it("treats cancelled as settled, but not as a failure", () => {
    expect(isJobSettled("completed")).toBe(true);
    expect(isJobSettled("failed")).toBe(true);
    expect(isJobSettled("cancelled")).toBe(true);
    expect(isJobSettled("running")).toBe(false);
    expect(isJobSettled("queued")).toBe(false);
  });

  it("allows a retry to move a running job back to queued, and nothing out of a settled state", () => {
    // `running -> queued` is what a retry does: the job waits out its backoff
    // while keeping its attempts and its failure record.
    expect(canTransition("running", "queued")).toBe(true);
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("queued", "cancelled")).toBe(true);

    for (const settled of ["completed", "failed", "cancelled"] as const) {
      for (const next of JOB_STATES) {
        expect(canTransition(settled, next)).toBe(false);
      }
    }
  });
});

describe("jobFailureFrom", () => {
  it("classifies through media-core's taxonomy rather than a second one", () => {
    const failure = jobFailureFrom(unsupportedFormatError("HEVC is not supported"), failureInput);
    expect(failure.errorType).toBe("unsupported-format");
    expect(failure.retryable).toBe(false);
  });

  it("keeps the exit code, the tool and a stderr excerpt", () => {
    // The three fields a user can act on, and the ones a bug report needs.
    const error = new MediaError("transcode", "ffmpeg exited 1", {
      exitCode: 1,
      stderr: "Invalid data found",
    });
    const failure = jobFailureFrom(error, {
      ...failureInput,
      command: { tool: "ffmpeg", exitCode: 1, stderr: "Invalid data found" },
    });

    expect(failure).toMatchObject({ command: "ffmpeg", exitCode: 1, errorType: "transcode" });
    expect(failure.stderrSummary).toContain("Invalid data found");
  });

  it("prefers the tool's own exit code over the error's", () => {
    // The tool is what actually ran; media-core's `exitCode` is often the same
    // value copied in, but when they disagree the tool is the authority.
    const error = new MediaError("transcode", "failed", { exitCode: 2 });
    const failure = jobFailureFrom(error, {
      ...failureInput,
      command: { tool: "ffmpeg", exitCode: 1 },
    });

    expect(failure.exitCode).toBe(1);
  });

  it("omits fields it does not have, rather than storing empty ones", () => {
    const failure = jobFailureFrom(new MediaError("decode", "bad frame"), failureInput);
    expect("command" in failure).toBe(false);
    expect("exitCode" in failure).toBe(false);
    expect("stderrSummary" in failure).toBe(false);
  });

  it("never produces an empty message", () => {
    // A failure record with nothing to show is the one thing the brief forbids.
    expect(jobFailureFrom(new Error(""), failureInput).message).not.toBe("");
    expect(jobFailure("unknown", "   ", failureInput).message).not.toBe("");
  });

  it("classifies a non-Error as unknown rather than throwing", () => {
    // A rejected promise can carry anything; the failure record must still exist.
    expect(jobFailureFrom("just a string", failureInput).errorType).toBe("unknown");
    expect(jobFailureFrom(undefined, failureInput).errorType).toBe("unknown");
    expect(jobFailureFrom({ code: 42 }, failureInput).errorType).toBe("unknown");
  });

  it("keeps the retryCount and the retry decision the policy made", () => {
    // They are passed in rather than derived here so the record and the
    // scheduler cannot disagree about whether a retry follows.
    const failure = jobFailureFrom(new MediaError("network", "offline"), {
      retryCount: 2,
      at: 9,
      retryable: true,
    });

    expect(failure.retryCount).toBe(2);
    expect(failure.retryable).toBe(true);
    expect(failure.at).toBe(9);
  });
});

describe("commandFromError", () => {
  it("reads the tool name the desktop adapter puts on an IPC error", () => {
    const error = Object.assign(new Error("ffprobe failed"), {
      exitCode: 1,
      stderr: "boom",
      details: { tool: "ffprobe" },
    });
    expect(commandFromError(error)).toEqual({ tool: "ffprobe", exitCode: 1, stderr: "boom" });
  });

  it("returns nothing for an error that names no tool", () => {
    // A wrong tool name in a failure report is worse than none.
    expect(commandFromError(new Error("plain"))).toBeUndefined();
    expect(commandFromError(undefined)).toBeUndefined();
    expect(commandFromError({ details: { tool: "" } })).toBeUndefined();
    expect(commandFromError({ details: { tool: 7 } })).toBeUndefined();
  });

  it("omits an exit code or stderr that is not of the right type", () => {
    expect(commandFromError({ details: { tool: "ffmpeg" }, exitCode: "1", stderr: 42 })).toEqual({
      tool: "ffmpeg",
    });
  });
});

describe("redaction (§ 五十三)", () => {
  it("removes a user path from a message, keeping enough to correlate reports", () => {
    const failure = jobFailureFrom(
      new Error("ENOENT: no such file or directory, open '/home/ana/Videos/film.mkv'"),
      failureInput,
    );

    expect(failure.message).not.toContain("/home/ana");
    expect(failure.message).not.toContain("ana");
    // The extension survives, so two reports of the same file can be matched
    // without knowing what the user watches.
    expect(failure.message).toContain(".mkv");
  });

  it("redacts a URL's credentials and query, which regularly carry a token", () => {
    const failure = jobFailureFrom(
      new Error("https://user:pw@cdn.example.com/live.m3u8?token=SECRET failed"),
      failureInput,
    );

    expect(failure.message).not.toContain("SECRET");
    expect(failure.message).not.toContain("pw");
  });

  it("keeps a bare filename, which carries no directory", () => {
    // The spec's rule is about paths. Stripping the filename would remove the
    // only useful part of an ffprobe error.
    expect(redactFreeText("Could not open movie.mkv")).toBe("Could not open movie.mkv");
  });

  it("redacts every path-shaped token, one digest each", () => {
    const text = redactFreeText("copy /home/ana/a.mkv to /home/ana/b.mkv failed");

    expect(text).not.toContain("/home/ana");
    // Two paths, two digests: one digest for the whole sentence would make two
    // different failures indistinguishable.
    const first = text.split(" ")[1];
    const third = text.split(" ")[3];
    expect(first).not.toBe(third);
  });

  it("redacts Windows and UNC paths, and keeps punctuation outside the digest", () => {
    expect(redactFreeText("open C:\\Users\\ana\\film.mkv.")).not.toContain("ana");
    expect(redactFreeText("open \\\\nas\\media\\film.mkv")).not.toContain("nas");

    const quoted = redactFreeText("open '/home/ana/film.mkv'.");
    expect(quoted.startsWith("open '")).toBe(true);
    expect(quoted.endsWith("'.")).toBe(true);
  });

  it("bounds the message, so a huge error cannot fill the record", () => {
    const failure = jobFailureFrom(new Error("x".repeat(5_000)), failureInput);
    expect(failure.message.length).toBeLessThanOrEqual(300);
  });
});

describe("summariseStderr", () => {
  it("collapses the newlines ffprobe pads its output with", () => {
    expect(summariseStderr("line one\n\n\n   line two\r\n")).toBe("line one line two");
  });

  it("keeps the tail, because a tool prints its error last", () => {
    // Keeping the head would keep the version banner and drop the reason.
    const stderr = `${"banner ".repeat(400)}Invalid data found when processing input`;
    const summary = summariseStderr(stderr);

    expect(summary.length).toBeLessThanOrEqual(MAX_STDERR_SUMMARY_LENGTH + 1);
    expect(summary).toContain("Invalid data found");
    expect(summary.startsWith("…")).toBe(true);
  });

  it("redacts paths inside stderr, which is mostly filenames", () => {
    const summary = summariseStderr("/home/ana/Videos/film.mkv: Invalid data found");
    expect(summary).not.toContain("/home/ana");
    expect(summary).toContain(".mkv");
  });

  it("returns nothing for whitespace, so no empty field is stored", () => {
    expect(summariseStderr("   \n\n  ")).toBe("");
    expect(summariseStderr("")).toBe("");
  });

  it("does not start an excerpt mid-word when it can avoid it", () => {
    const stderr = `alpha ${"word ".repeat(300)}omega`;
    const summary = summariseStderr(stderr);
    expect(summary.slice(1).startsWith(" ")).toBe(false);
  });
});

describe("record helpers", () => {
  it("starts a job queued, with no attempts and no timestamps", () => {
    const job = createJobRecord(
      { id: "job-9", kind: "library-scan", label: "Scanning Videos", maxAttempts: 1 },
      clock.now,
    );

    expect(job).toMatchObject({
      id: "job-9",
      kind: "library-scan",
      state: "queued",
      attempts: 0,
      maxAttempts: 1,
      createdAt: 1_000,
    });
    expect(job.startedAt).toBeUndefined();
    expect(job.finishedAt).toBeUndefined();
    expect(job.failure).toBeUndefined();
  });

  it("reports a fraction only when the job can count its work", () => {
    expect(jobFraction(record({ state: "running" }))).toBeUndefined();
    expect(
      jobFraction(record({ state: "running", completedUnits: 5, totalUnits: 0 })),
    ).toBeUndefined();
    expect(jobFraction(record({ state: "running", completedUnits: 5, totalUnits: 10 }))).toBe(0.5);
    // A job that overshoots its estimate must not render a bar past its end.
    expect(jobFraction(record({ state: "running", completedUnits: 12, totalUnits: 10 }))).toBe(1);
  });

  it("measures to the end, or to now while the job is still running", () => {
    // `now` is a parameter because a running job's duration is a fact about the
    // present. Reading the wall clock here would make the result untestable, and
    // reporting 0 would show a three-minute transcode as "0s elapsed".
    expect(jobDurationMs(record({ state: "queued" }), 1_000)).toBeUndefined();
    expect(jobDurationMs(record({ state: "running", startedAt: 100 }), 1_000)).toBe(900);
    expect(
      jobDurationMs(record({ state: "completed", startedAt: 100, finishedAt: 400 }), 1_000),
    ).toBe(300);
  });
});

describe("describeJob", () => {
  it("says what a running job is doing, with the current item", () => {
    // The brief's banner: "Scanning Videos 428 / 1,024 · Current: movie.mkv".
    const job = record({
      state: "running",
      label: "Scanning Videos",
      completedUnits: 428,
      totalUnits: 1_024,
      subject: "movie.mkv",
    });

    // Ungrouped digits: this is the generic Jobs-panel line. The brief's
    // "428 / 1,024" banner is `scanBannerText`, which formats for the scan
    // header — the two surfaces differ deliberately.
    expect(describeJob(job)).toBe("Scanning Videos: 428 / 1024 · movie.mkv");
    expect(describeJob(record({ state: "running", label: "Scanning", subject: "movie.mkv" }))).toBe(
      "Scanning: running · movie.mkv",
    );
  });

  it("names the states plainly, and says a cancellation was a cancellation", () => {
    expect(describeJob(record({ state: "queued", label: "Probing" }))).toBe("Probing: waiting");
    expect(describeJob(record({ state: "completed", label: "Probing" }))).toBe("Probing: done");
    // A user who cancelled a 10 000-file scan must not be shown "failed".
    expect(describeJob(record({ state: "cancelled", label: "Scanning" }))).toBe(
      "Scanning: cancelled",
    );
  });

  it("never renders a failure without saying why", () => {
    // The visual half of "never fail silently": there is no code path that
    // produces the word "failed" with nothing after it.
    const job = record({
      state: "failed",
      label: "Converting",
      attempts: 3,
      failure: jobFailureFrom(new MediaError("transcode", "ffmpeg exited 1"), {
        retryCount: 2,
        at: 0,
        retryable: false,
        command: { tool: "ffmpeg", exitCode: 1 },
      }),
    });
    const text = describeJob(job);

    expect(text).toContain("ffmpeg");
    expect(text).toContain("ffmpeg exited 1");
    expect(text).toContain("after 3 attempts");
  });

  it("still describes a failed job whose record lost its failure", () => {
    // Unreachable through the queue, which refuses to settle such a job — but
    // the renderer must not be the thing that throws.
    expect(describeJob(record({ state: "failed", label: "Probing" }))).toBe("Probing: failed");
  });
});
