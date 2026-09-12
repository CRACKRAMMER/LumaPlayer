/**
 * The error taxonomy from the project brief (§ Error Types), plus the extra
 * cases that turned out to matter once the playback pipeline was written.
 *
 * Every error carries a discriminated `kind` so UI can branch on it without
 * string matching, and so the retry policy can tell a permanent failure from a
 * transient one. `isRetryable` is the single place that decision is made — the
 * brief is explicit that an unsupported codec must never be retried, and
 * scattering that judgement across call sites is how that rule gets broken.
 */

export const MEDIA_ERROR_KINDS = [
  /** The container or codec cannot be played by this runtime, and no fallback ran. */
  "unsupported-format",
  /** The runtime advertises support but decoding failed at runtime. */
  "decode",
  /** Transport failure: offline, DNS, TLS, CORS, a 5xx. */
  "network",
  /** The file is not there any more, or the handle is stale. */
  "file-not-found",
  /** The OS refused access (sandbox, permissions, a revoked file handle). */
  "permission",
  /** ffmpeg/ffprobe exited non-zero, or the fallback session failed. */
  "transcode",
  /** A probe returned data that could not be understood. */
  "metadata",
  /** A subtitle file could not be parsed. */
  "subtitle-parse",
  /** The user or a lifecycle event cancelled the operation. */
  "aborted",
  /** A localhost stream server could not be reached or refused the token. */
  "stream-server",
  /** Anything else. Kept rare: an unclassified error is a bug in the taxonomy. */
  "unknown",
] as const;

export type MediaErrorKind = (typeof MEDIA_ERROR_KINDS)[number];

export interface MediaErrorOptions {
  /** Underlying failure, kept for diagnostics and never shown verbatim to users. */
  cause?: unknown;
  /** Whether the operation may be attempted again. Defaults per-kind. */
  retryable?: boolean;
  /** Structured context: codec name, HTTP status, exit code, path digest, … */
  details?: Readonly<Record<string, unknown>>;
  /** ffprobe/ffmpeg exit code, when the failure came from a media tool. */
  exitCode?: number;
  /** A short excerpt of stderr, already truncated and redacted. */
  stderr?: string;
  /** The URL or path involved, already redacted for logging. */
  source?: string;
}

/**
 * The one error type that crosses package boundaries.
 *
 * `message` is written for a human and is safe to surface: it never contains a
 * full local path, because `details` carries the redacted form instead. The UI
 * layer composes the final copy (see the "Unable to play this video directly"
 * flow in the brief), so this message is a summary rather than final wording.
 */
export class MediaError extends Error {
  override readonly name = "MediaError";
  readonly kind: MediaErrorKind;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>>;
  readonly exitCode: number | undefined;
  readonly stderr: string | undefined;
  readonly source: string | undefined;

  constructor(kind: MediaErrorKind, message: string, options: MediaErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.retryable = options.retryable ?? DEFAULT_RETRYABLE[kind];
    this.details = options.details ?? {};
    this.exitCode = options.exitCode;
    this.stderr = options.stderr;
    this.source = options.source;
  }

  /** True when the error should be presented as "this format is not supported". */
  get isFormatProblem(): boolean {
    return this.kind === "unsupported-format" || this.kind === "decode";
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      kind: this.kind,
      message: this.message,
      retryable: this.retryable,
      details: this.details,
      ...(this.exitCode === undefined ? {} : { exitCode: this.exitCode }),
      ...(this.stderr === undefined ? {} : { stderr: this.stderr }),
      ...(this.source === undefined ? {} : { source: this.source }),
    };
  }
}

/**
 * Permanent failures are the ones where trying again cannot help: the file is
 * gone, the codec is absent, the bytes are malformed. Retrying those wastes
 * time and floods the log, which the brief forbids.
 */
const DEFAULT_RETRYABLE: Record<MediaErrorKind, boolean> = {
  "unsupported-format": false,
  decode: false,
  network: true,
  "file-not-found": false,
  permission: false,
  transcode: false,
  metadata: false,
  "subtitle-parse": false,
  aborted: false,
  "stream-server": true,
  unknown: false,
};

export function isMediaError(value: unknown): value is MediaError {
  return value instanceof MediaError;
}

/** Wrap anything thrown into a `MediaError`, preserving an existing one. */
export function toMediaError(
  value: unknown,
  fallbackKind: MediaErrorKind = "unknown",
  fallbackMessage = "An unexpected media error occurred",
): MediaError {
  if (isMediaError(value)) return value;
  if (value instanceof Error) {
    if (value.name === "AbortError" || value.name === "CancelledError") {
      return new MediaError("aborted", value.message || "Operation cancelled", { cause: value });
    }
    return new MediaError(fallbackKind, value.message || fallbackMessage, { cause: value });
  }
  return new MediaError(fallbackKind, fallbackMessage, { cause: value });
}

/** Retry only when the error says so, and never when it was cancelled. */
export function isRetryable(error: unknown): boolean {
  return isMediaError(error) ? error.retryable && error.kind !== "aborted" : false;
}

/**
 * Classify an `HTMLMediaElement` failure.
 *
 * The browser gives us a `MediaError` code and nothing else — no codec name, no
 * exit status. This maps the little we get onto the taxonomy, and is
 * deliberately conservative: `MEDIA_ERR_SRC_NOT_SUPPORTED` is treated as
 * unsupported-format (permanent) because that is what it almost always means
 * for a local file, and the desktop fallback flow exists precisely to handle it.
 */
export function classifyMediaElementError(
  mediaError: { code?: number; message?: string } | null | undefined,
  source?: string,
): MediaError {
  const code = mediaError?.code;
  const message = mediaError?.message;

  switch (code) {
    // MEDIA_ERR_ABORTED
    case 1:
      return new MediaError("aborted", "Playback was aborted", { source });
    // MEDIA_ERR_NETWORK
    case 2:
      return new MediaError("network", "A network error interrupted playback", {
        source,
        details: message ? { message } : {},
      });
    // MEDIA_ERR_DECODE
    case 3:
      return new MediaError("decode", "The media could not be decoded", {
        source,
        details: message ? { message } : {},
      });
    // MEDIA_ERR_SRC_NOT_SUPPORTED
    case 4:
      return new MediaError(
        "unsupported-format",
        "This format is not supported by the current playback engine",
        { source, details: message ? { message } : {} },
      );
    default:
      return new MediaError("unknown", message || "Playback failed", {
        source,
        details: code === undefined ? {} : { code },
      });
  }
}

/** Classify a `fetch`/XHR failure, separating transport from content problems. */
export function classifyNetworkError(error: unknown, source?: string): MediaError {
  if (isMediaError(error)) return error;

  if (error instanceof DOMException && error.name === "AbortError") {
    return new MediaError("aborted", "Request was cancelled", { cause: error, source });
  }

  const message = error instanceof Error ? error.message : String(error);

  // CORS surfaces as a bare TypeError in fetch — it is indistinguishable from
  // "host unreachable" at this layer, and both mean the same thing to a user.
  if (/cors|cross-origin|failed to fetch|networkerror|load failed/i.test(message)) {
    return new MediaError("network", "The media could not be reached", {
      cause: error,
      source,
      details: { reason: "transport" },
    });
  }

  return new MediaError("network", message || "A network error occurred", { cause: error, source });
}

/**
 * Permanent by construction: the runtime told us up front it cannot play this.
 * Kept as a named helper because the message reaches the user verbatim in the
 * "not supported by your browser" flow.
 */
export function unsupportedFormatError(
  description: string,
  details: Readonly<Record<string, unknown>> = {},
): MediaError {
  return new MediaError("unsupported-format", description, { details, retryable: false });
}
