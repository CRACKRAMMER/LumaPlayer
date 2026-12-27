/**
 * The storage half of a platform adapter (§ 三十, § 三十一).
 *
 * The repository itself is `library-core`'s contract and is not restated here —
 * `IndexedDbLibraryRepository` and the desktop's SQLite backend both implement
 * `LibraryRepository` directly, so the domain cannot be handed a platform
 * dialect. What this module adds is the part the domain deliberately has no
 * opinion about:
 *
 *  - **How storage fails.** A quota refusal, a blocked upgrade and a value that
 *    cannot be structurally cloned are web storage realities that the desktop
 *    expresses completely differently. They arrive at the app as one taxonomy
 *    with one retry policy, for the same reason `media-core` has one error
 *    taxonomy: a second one drifts, and the drift shows up as a retry storm.
 *  - **How much room is left.** The UI has to be able to say "Luma's storage is
 *    full" *before* a write fails, and to ask for durable storage so the
 *    browser does not evict the library under pressure.
 *
 * Both are optional capabilities on purpose. An in-memory backend reports no
 * estimate because it has none — inventing one would be a number the UI shows
 * and the user cannot act on.
 */

import type { LibraryRepository } from "@luma/library-core";

/** Which backend is underneath, for diagnostics (§ 85) and for tests to assert. */
export type StorageKind = "indexeddb" | "sqlite" | "memory";

export const STORAGE_FAILURE_KINDS = [
  /** The origin is out of space. The remedy is eviction, not a retry (§ 五十五). */
  "quota",
  /** Another context holds an older schema open, so an upgrade cannot start. */
  "blocked",
  /** The stored schema is newer than this build understands. */
  "version",
  /** The runtime has no storage at all: no IndexedDB, no database file, no space. */
  "unsupported",
  /** The value cannot be structurally cloned — a `Blob` where a plain object was expected. */
  "clone",
  /** The connection is closing, closed, or gone. */
  "unavailable",
  /** The caller cancelled. */
  "aborted",
  /** Anything else. Kept rare: an unclassified storage failure is a bug in the taxonomy. */
  "unknown",
] as const;

export type StorageFailureKind = (typeof STORAGE_FAILURE_KINDS)[number];

/**
 * Permanent failures are the ones where trying again cannot help.
 *
 * `quota` is the interesting entry and the reason this table exists rather than
 * a boolean at each call site: a full origin will refuse the same write
 * forever, so a retry loop turns a full disk into a busy loop. What the user
 * needs is the eviction path (§ 五十五), which is a *different* operation.
 */
const DEFAULT_RETRYABLE: Record<StorageFailureKind, boolean> = {
  quota: false,
  blocked: true,
  version: false,
  unsupported: false,
  clone: false,
  unavailable: true,
  aborted: false,
  unknown: false,
};

export interface StorageErrorOptions {
  readonly cause?: unknown;
  /** Whether the operation may be attempted again. Defaults per-kind. */
  readonly retryable?: boolean;
  /** Structured context: the store name, the operation, the backend's own code. */
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * The one storage error type.
 *
 * `message` is written for a human and carries no path, no filename and no URL:
 * § 88 forbids local media paths leaving the device, and a storage error is
 * exactly the kind of record that gets copied into a bug report.
 */
export class StorageError extends Error {
  override readonly name = "StorageError";
  readonly kind: StorageFailureKind;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(kind: StorageFailureKind, message: string, options: StorageErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.retryable = options.retryable ?? DEFAULT_RETRYABLE[kind];
    this.details = options.details ?? {};
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      kind: this.kind,
      message: this.message,
      retryable: this.retryable,
      details: this.details,
    };
  }
}

export function isStorageError(value: unknown): value is StorageError {
  return value instanceof StorageError;
}

/** A storage failure that means "this platform cannot store anything at all". */
export function storageUnsupported(message: string, details: Record<string, unknown> = {}): StorageError {
  return new StorageError("unsupported", message, { details, retryable: false });
}

/**
 * Map a backend's native failure onto the taxonomy.
 *
 * The DOM names are matched here rather than at each call site because the
 * IndexedDB API reports *everything* as a `DOMException` whose `name` is the
 * only machine-readable part. The desktop backend passes its Rust error payload
 * through the same function: a structured `{ kind }` already in the taxonomy is
 * preserved, so the two backends cannot disagree about what a quota failure is.
 */
export function toStorageError(value: unknown): StorageError {
  if (isStorageError(value)) return value;

  if (isDomException(value)) {
    const kind = DOM_KINDS.get(value.name);
    if (kind !== undefined) {
      return new StorageError(kind, messageForDomException(value, kind), {
        cause: value,
        details: { domName: value.name },
      });
    }
    return new StorageError("unknown", value.message || "Storage failed", {
      cause: value,
      details: { domName: value.name },
    });
  }

  // The desktop's IPC boundary delivers plain objects rather than classes, so
  // every field below is a foreign value that has to be checked rather than
  // trusted: `kind` was already validated by the predicate, and `details` and
  // `retryable` are validated here — a `details` that arrived as an array or a
  // string would otherwise be spread into a diagnostics record.
  if (isTaxonomyRecord(value)) {
    return new StorageError(value.kind, value.message ?? "Storage failed", {
      details: isDetailsRecord(value.details) ? value.details : {},
      ...(typeof value.retryable === "boolean" ? { retryable: value.retryable } : {}),
    });
  }

  if (value instanceof Error) {
    return new StorageError("unknown", value.message || "Storage failed", { cause: value });
  }
  return new StorageError("unknown", "Storage failed", { cause: value });
}

const DOM_KINDS = new Map<string, StorageFailureKind>([
  ["QuotaExceededError", "quota"],
  ["NS_ERROR_DOM_QUOTA_REACHED", "quota"],
  ["BlockedError", "blocked"],
  ["DataCloneError", "clone"],
  ["InvalidStateError", "unavailable"],
  ["TransactionInactiveError", "unavailable"],
  ["NotFoundError", "unavailable"],
  ["VersionError", "version"],
  ["AbortError", "aborted"],
]);

function messageForDomException(error: DOMException, kind: StorageFailureKind): string {
  switch (kind) {
    case "quota":
      // § 五十五: the app must not offer "try again" here — it must offer to
      // free space, so the message says what actually has to happen.
      return "Luma has run out of storage space. Free some space or clear cached data.";
    case "blocked":
      return "Another Luma window is holding an older version of the database open.";
    case "version":
      return "This library was written by a newer version of Luma and cannot be opened by this one.";
    case "clone":
      return "This value cannot be stored; it contains something the database cannot copy.";
    case "aborted":
      return "The storage operation was cancelled.";
    default:
      return error.message || "Storage failed";
  }
}

/**
 * Whether a value is a DOM-style error.
 *
 * `instanceof DOMException` alone is not enough, and the gap is not theoretical:
 * the DOM throws across realm boundaries. A storage failure raised by
 * `structuredClone` inside a jsdom environment arrives from the Node realm and
 * is *not* an instance of jsdom's `DOMException`; in a browser the same is true
 * of anything thrown by an iframe or a worker this app talks to. Without the
 * structural fallback every one of those is classified `unknown`, which is the
 * one kind whose own doc comment calls it a bug in the taxonomy.
 *
 * The structural check is deliberately tight: a real `Error` whose `name` is a
 * non-empty string other than `"Error"`, which is the shape every `DOMException`
 * has. A name nobody knows still lands in `unknown` with its message intact, so
 * the fallback cannot silently re-label an ordinary exception as a quota refusal.
 */
function isDomException(value: unknown): value is DOMException {
  if (typeof value !== "object" || value === null) return false;
  if (typeof DOMException !== "undefined" && value instanceof DOMException) return true;
  const named = value as { name?: unknown };
  return value instanceof Error && typeof named.name === "string" && named.name !== "" && named.name !== "Error";
}

/**
 * Whether a foreign value is already in this taxonomy.
 *
 * The predicate declares the three fields the reader below uses, and nothing
 * more: a predicate that claimed the whole shape would be a lie TS then believes
 * for the fields it did not check.
 */
function isTaxonomyRecord(value: unknown): value is {
  kind: StorageFailureKind;
  message?: string;
  details?: unknown;
  retryable?: unknown;
} {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && (STORAGE_FAILURE_KINDS as readonly string[]).includes(kind);
}

/** A plain object, which is the only thing `details` may be. */
function isDetailsRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * How much room storage reports. Absent fields mean the runtime did not say.
 *
 * Optional rather than `number | undefined` on a required key, and the
 * difference is not pedantry: these numbers end up in Diagnostics, which is
 * pasted into a bug report and serialised. An omitted key reads as "not
 * reported"; a key holding `undefined` survives `Object.keys` and a spread and
 * reads as "reported, no value", which is a claim the runtime never made.
 */
export interface StorageEstimate {
  readonly usageBytes?: number;
  readonly quotaBytes?: number;
  /** Whether the browser has been asked for durable storage and granted it. */
  readonly persisted: boolean;
}

/** The repository plus the two questions the domain cannot answer for itself. */
export interface StorageContract {
  readonly kind: StorageKind;
  readonly repository: LibraryRepository;
  /**
   * How full this origin is, or `undefined` when the runtime does not report it.
   *
   * Best-effort: browsers round, and a browser that has not been granted
   * persistent storage reports a quota it may not honour. It is a warning
   * mechanism, never a guarantee to build a pre-flight check on.
   */
  estimate(): Promise<StorageEstimate | undefined>;
  /**
   * Ask for durable storage.
   *
   * `false` means "not granted, or not supported" — never "the data is gone".
   * Callers must treat it as an optimisation; the library works either way, it
   * is simply first in line for eviction under pressure.
   */
  requestPersistence(): Promise<boolean>;
}
