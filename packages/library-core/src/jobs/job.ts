/**
 * The background job (§ 五十二): one shape for every long-running operation.
 *
 * Scanning, probing, thumbnail extraction, preview sprite generation, waveform
 * analysis, cache cleanup and transcoding have nothing in common except that
 * they are all long, all cancellable, and all capable of failing in ways the
 * user needs to know about. Modelling them separately means the Jobs screen has
 * to know about seven different progress protocols, and — worse — means the
 * requirement that **nothing fails silently** has to be re-implemented seven
 * times, which is six chances to forget it.
 *
 * ## Never failing silently
 *
 * That is the whole reason `JobFailure` carries as much as it does. A real
 * failure report from this app has to answer "what broke, and what do I do?"
 * (§ 五十三):
 *
 *  - `errorType` — the media-core taxonomy, so a UI can branch without parsing
 *    a string, and so the retry policy and the message agree about what happened.
 *  - `command` — which *tool* failed (`ffprobe`, `ffmpeg`, the scan itself). The
 *    full argv is deliberately not kept: it contains the user's path, and the
 *    path is what `redactPath` exists to remove.
 *  - `exitCode` — a non-zero exit is the single most useful field for a
 *    media-tool failure, and the one users can search for.
 *  - `stderrSummary` — bounded, whitespace-collapsed, and **redacted**.
 *  - `retryCount` — how many times this was already tried, so "failed" can mean
 *    "failed once, retrying" or "gave up after 3 attempts".
 *
 * ## Why the failure record is sanitised at construction
 *
 * A path can reach the failure record through two doors: the message (Node's
 * `ENOENT: …, open '/home/ana/x.mkv'`) and stderr (ffprobe prints the full path
 * of everything it touches). Sanitising at the call site would mean relying on
 * every future caller to remember; sanitising in `jobFailureFrom` means the type
 * cannot hold an unredacted path. What surfaces in diagnostics is a stable
 * digest plus the extension — enough to correlate two reports of the same file
 * without knowing what the user watches.
 */

import { redactPath, redactUrl, truncate } from "@luma/shared";
import { toMediaError, type MediaError, type MediaErrorKind } from "@luma/media-core";
import type { Clock } from "../clock";

/** The operations that run in the background. */
export const JOB_KINDS = [
  /** § 五十: walking a library folder and probing what it finds. */
  "library-scan",
  /** A single `ffprobe` run for one file. */
  "probe",
  /** One still frame, for the grid and the timeline hover. */
  "thumbnail",
  /** A sprite sheet of frames across a file's duration. */
  "preview-sprite",
  /** Peak data for the audio scrubber. */
  "waveform",
  /** § 五十五: removing files the eviction plan named. */
  "cache-cleanup",
  /** § 五十四: converting a file so a weaker engine can play it. */
  "transcode",
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/**
 * The five states from § 五十二.
 *
 * `cancelled` is separate from `failed` on purpose: a user who cancelled a
 * 10 000-file scan must not be shown "Scanning failed", and the retry policy
 * must not treat a cancellation as something to retry.
 */
export const JOB_STATES = ["queued", "running", "completed", "failed", "cancelled"] as const;
export type JobState = (typeof JOB_STATES)[number];

export function isJobSettled(state: JobState): boolean {
  return state === "completed" || state === "failed" || state === "cancelled";
}

/** Longest stderr excerpt kept. Enough for the last line and its context. */
export const MAX_STDERR_SUMMARY_LENGTH = 600;

/** Longest error message kept after redaction. */
export const MAX_FAILURE_MESSAGE_LENGTH = 300;

/** Which media tool produced a failure, and what it said. */
export interface JobCommand {
  /** Tool name only — `ffprobe`, `ffmpeg`, `scan`. Never the argv. */
  readonly tool: string;
  readonly exitCode?: number;
  readonly stderr?: string;
}

export interface JobFailure {
  readonly errorType: MediaErrorKind;
  /** Redacted, human-readable summary. Safe to render and to log. */
  readonly message: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly stderrSummary?: string;
  /** Attempts already failed, not counting the one being recorded. */
  readonly retryCount: number;
  /** Whether the policy will try again. See `retry.ts`. */
  readonly retryable: boolean;
  readonly at: number;
}

export interface JobFailureInput {
  readonly retryCount: number;
  readonly at: number;
  readonly command?: JobCommand;
  /**
   * What the retry policy decided. Passed in rather than derived here so that
   * the record and the scheduler cannot disagree about whether a retry follows:
   * a failure that says "retrying" and never retries is the silent failure this
   * module exists to prevent.
   */
  readonly retryable: boolean;
}

/**
 * Build the failure record for a thrown error.
 *
 * `toMediaError` is the classification step, and it is media-core's rather than
 * a new one: a second taxonomy would drift from the first, and the retry policy
 * downstream reads the same `kind` this writes.
 */
export function jobFailureFrom(error: unknown, input: JobFailureInput): JobFailure {
  const mediaError: MediaError = toMediaError(error);
  const command = input.command;
  // A tool's own exit code wins over one carried on the error: the tool is what
  // actually ran, and media-core's `exitCode` is often the same value copied in.
  const exitCode = command?.exitCode ?? mediaError.exitCode;

  return {
    errorType: mediaError.kind,
    message: redactFreeText(mediaError.message, MAX_FAILURE_MESSAGE_LENGTH) || "The job failed.",
    // The tool name comes from the caller rather than from the error: only the
    // caller knows whether this ran ffprobe or ffmpeg, and a wrong tool name in
    // a failure report is worse than none.
    ...(command === undefined ? {} : { command: command.tool }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...stderrField(command?.stderr ?? mediaError.stderr),
    retryCount: input.retryCount,
    retryable: input.retryable,
    at: input.at,
  };
}

/**
 * The tool a failure came from, when the error carries one.
 *
 * `details.tool` is the convention the desktop adapter uses for "this was
 * ffprobe", and `exitCode`/`stderr` are media-core's own fields. Reading them
 * here means a failure that came from a tool is reported as one without every
 * job implementation wrapping its errors — and that the tool name reaches the
 * failure record even though the *error* was thrown by an IPC call.
 */
export function commandFromError(error: unknown): JobCommand | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as { exitCode?: unknown; stderr?: unknown; details?: unknown };
  const details =
    typeof candidate.details === "object" && candidate.details !== null
      ? (candidate.details as Record<string, unknown>)
      : undefined;
  const tool = details?.["tool"];
  if (typeof tool !== "string" || tool === "") return undefined;

  return {
    tool,
    ...(typeof candidate.exitCode === "number" ? { exitCode: candidate.exitCode } : {}),
    ...(typeof candidate.stderr === "string" ? { stderr: candidate.stderr } : {}),
  };
}

/** A failure the job queue raised itself, e.g. a cancelled dependency. */
export function jobFailure(
  errorType: MediaErrorKind,
  message: string,
  input: JobFailureInput,
): JobFailure {
  return {
    errorType,
    // The same fallback `jobFailureFrom` applies, for the same reason: redaction
    // can empty a message that was only a path, and a failure record with
    // nothing in it is the one shape the brief forbids.
    message: redactFreeText(message, MAX_FAILURE_MESSAGE_LENGTH) || "The job failed.",
    ...(input.command === undefined ? {} : { command: input.command.tool }),
    ...(input.command?.exitCode === undefined ? {} : { exitCode: input.command.exitCode }),
    ...stderrField(input.command?.stderr),
    retryCount: input.retryCount,
    retryable: input.retryable,
    at: input.at,
  };
}

export interface JobRecord {
  readonly id: string;
  readonly kind: JobKind;
  /** What the job is doing, for the Jobs panel: "Scanning Videos". */
  readonly label: string;
  /** The file or folder name in flight, for "Current: movie.mkv" (§ 五十一). */
  readonly subject?: string;
  readonly state: JobState;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  /** Attempts made so far, including the current one. `0` while queued. */
  readonly attempts: number;
  /** Ceiling on attempts, from the policy. Retries included (§ 五十四). */
  readonly maxAttempts: number;
  /** Units done and total, when the job can count them. */
  readonly completedUnits?: number;
  readonly totalUnits?: number;
  readonly failure?: JobFailure;
  /** What the job produced, kept so a caller can act on it after the fact. */
  readonly result?: unknown;
}

export interface JobInit {
  readonly id: string;
  readonly kind: JobKind;
  readonly label: string;
  readonly subject?: string;
  readonly maxAttempts: number;
}

export function createJobRecord(init: JobInit, clock: Clock): JobRecord {
  return {
    id: init.id,
    kind: init.kind,
    label: init.label,
    ...(init.subject === undefined ? {} : { subject: init.subject }),
    state: "queued",
    createdAt: clock(),
    attempts: 0,
    maxAttempts: init.maxAttempts,
  };
}

/** Fraction done, or `undefined` when the job cannot count its work. */
export function jobFraction(job: JobRecord): number | undefined {
  if (job.completedUnits === undefined || job.totalUnits === undefined || job.totalUnits <= 0) {
    return undefined;
  }
  return Math.min(1, job.completedUnits / job.totalUnits);
}

/**
 * How long the job has been running, or how long it took.
 *
 * `now` is passed in rather than read from the wall clock, because a *running*
 * job's duration is a fact about the present moment: without it this returned
 * `0` for every job that had not finished, which is what a Jobs panel would
 * have displayed as "0s elapsed" for a three-minute transcode.
 */
export function jobDurationMs(job: JobRecord, now: number): number | undefined {
  if (job.startedAt === undefined) return undefined;
  return (job.finishedAt ?? now) - job.startedAt;
}

/**
 * The one-line status the Jobs panel and the scan banner render.
 *
 * Lives here rather than in the UI so the same sentence is produced from the
 * same data wherever a job is shown — and so the "failed" case cannot be
 * rendered without saying *why*, which is the visual half of "never fail
 * silently".
 */
export function describeJob(job: JobRecord): string {
  switch (job.state) {
    case "queued":
      return `${job.label}: waiting`;
    case "running": {
      if (job.completedUnits !== undefined && job.totalUnits !== undefined) {
        return `${job.label}: ${job.completedUnits} / ${job.totalUnits}${subjectSuffix(job)}`;
      }
      return `${job.label}: running${subjectSuffix(job)}`;
    }
    case "completed":
      return `${job.label}: done`;
    case "cancelled":
      return `${job.label}: cancelled`;
    case "failed": {
      const failure = job.failure;
      if (failure === undefined) return `${job.label}: failed`;
      const tool = failure.command === undefined ? "" : ` (${failure.command})`;
      const tries = job.attempts > 1 ? `, after ${job.attempts} attempts` : "";
      return `${job.label}: failed${tool} — ${failure.message}${tries}`;
    }
  }
}

/** Whether a state change is legal, so the queue cannot jump from done to running. */
export function canTransition(from: JobState, to: JobState): boolean {
  switch (from) {
    case "queued":
      return to === "running" || to === "cancelled" || to === "failed";
    case "running":
      // `queued` again is legal and is what a retry does: the job goes back to
      // waiting for its backoff to elapse, keeping its attempts and its failure.
      return to === "completed" || to === "failed" || to === "cancelled" || to === "queued";
    case "completed":
    case "failed":
    case "cancelled":
      return false;
  }
}

// --- Redaction -------------------------------------------------------------

function subjectSuffix(job: JobRecord): string {
  return job.subject === undefined ? "" : ` · ${job.subject}`;
}

function stderrField(stderr: string | undefined): { stderrSummary?: string } {
  if (stderr === undefined || stderr.trim() === "") return {};
  const summary = summariseStderr(stderr);
  return summary === "" ? {} : { stderrSummary: summary };
}

/**
 * Reduce stderr to something safe and useful.
 *
 * Three transformations, in this order:
 *
 *  1. **Redact** anything that looks like a path or a URL — ffprobe's stderr is
 *     mostly filenames, and a diagnostics record is the last place they belong.
 *  2. **Collapse** whitespace: ffprobe pads its output with newlines and
 *     carriage returns that make a log line look empty, and a summary that is
 *     90% newlines wastes the budget it is truncated against.
 *  3. **Truncate from the front**, keeping the *tail*: a tool prints context
 *     first and its actual error last, so keeping the head would keep the
 *     least informative part.
 */
export function summariseStderr(stderr: string, limit = MAX_STDERR_SUMMARY_LENGTH): string {
  const collapsed = redactFreeText(stderr, Number.POSITIVE_INFINITY).replace(/\s+/g, " ").trim();
  if (collapsed.length <= limit) return collapsed;

  const tail = collapsed.slice(collapsed.length - limit);
  // Cut at a space so the excerpt does not start mid-word.
  const space = tail.indexOf(" ");
  return `…${space > 0 && space < 40 ? tail.slice(space + 1) : tail}`;
}

/**
 * Redact path- and URL-shaped tokens in free text.
 *
 * Token-level rather than a regex over the whole string, because the two
 * redactors need the token boundaries to work: `redactPath` hashes whatever it
 * is given, so handing it a whole sentence would produce one digest for the
 * sentence rather than one per path, and a diagnostic would lose the ability to
 * tell two failures apart.
 *
 * What counts as path-shaped:
 *  - anything with a URL scheme (`https://…`, `file://…`);
 *  - anything starting with `/` or `~`;
 *  - anything with a Windows drive prefix (`C:\…`) or a UNC prefix (`\\host\…`).
 *
 * A bare relative filename (`movie.mkv`) is *not* redacted: it carries no
 * directory, and stripping it would remove the only useful part of an ffprobe
 * error. The tradeoff is deliberate — a failure record is diagnostics, and the
 * spec's rule is about paths, not about filenames.
 */
export function redactFreeText(text: string, limit = MAX_FAILURE_MESSAGE_LENGTH): string {
  // First redact quoted paths that may contain spaces (e.g. `open '/Users/ana/My Videos/clip.mkv'`),
  // since whitespace tokenisation would otherwise leave everything after the first space unredacted.
  const quotedRedacted = text.replace(
    /(['"`])((?:[a-zA-Z]:[\\/]|\\\\|\/|~)[^'"`\r\n]+)\1/g,
    (_match, quote: string, inner: string) => `${quote}${redactTokenBody(inner)}${quote}`,
  );
  const redacted = quotedRedacted
    .split(/(\s+)/)
    .map((token) => (isWhitespace(token) ? token : redactToken(token)))
    .join("");
  return truncate(redacted.trim(), limit);
}

function isWhitespace(token: string): boolean {
  return /^\s+$/.test(token);
}

function redactToken(token: string): string {
  // Trailing punctuation is not part of the path: `open '/a/b.mkv'.` must keep
  // its period outside the digest, or two reports of the same file differ.
  const trailing = /[.,;:)\]}'"]+$/.exec(token)?.[0] ?? "";
  const core = trailing === "" ? token : token.slice(0, token.length - trailing.length);
  const leading = /^[([{'"`]+/.exec(core)?.[0] ?? "";
  const body = leading === "" ? core : core.slice(leading.length);

  const redacted = redactTokenBody(body);
  return redacted === body ? token : `${leading}${redacted}${trailing}`;
}

function redactTokenBody(body: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(body)) return redactUrl(body);
  if (body.startsWith("/") || body.startsWith("~")) return redactPath(body);
  if (/^[a-zA-Z]:[\\/]/.test(body)) return redactPath(body);
  if (body.startsWith("\\\\")) return redactPath(body);
  return body;
}
