/**
 * The one place this package talks to Rust.
 *
 * Every desktop backend file calls through here rather than importing
 * `@tauri-apps/api` itself, and that is not tidiness: it means there is exactly
 * one function that turns a rejected IPC call into something Luma's own code
 * understands, and exactly one place a reviewer has to read to know what a
 * failure from the shell looks like.
 *
 * ## What crosses back, and why it is not an `Error`
 *
 * A `#[tauri::command]` that returns `Err` sends the *serialised value*, not a
 * JavaScript `Error`. Luma's commands return `MediaError`, which serialises as
 * `{ kind, message, subject? }` with `kind` in kebab-case and `subject` a
 * pseudonym rather than a path (`src-tauri/crates/luma-media/src/error.rs`).
 * Rejecting a promise with that plain object is what Tauri does, and every
 * caller up the stack — `jobFailureFrom`, an error toast, a retry decision —
 * expects a `MediaError` from `@luma/media-core` instead.
 *
 * So the translation happens here, once, and it is a *translation* rather than a
 * wrapper: the Rust `kind` is kept in `details.refusal`, so nothing is lost, and
 * the message and subject pass through unchanged because Rust already wrote both
 * to be safe to show (§ 53, § 88 — `MediaError::with_subject` exists precisely
 * so the value that broke a rule is only ever carried redacted).
 *
 * ## Why the fallback kind is a parameter
 *
 * Rust's `RefusalKind::Tool` means "the program ran and exited non-zero", and it
 * is the same value whether ffprobe failed to read a container or ffmpeg failed
 * to write one. `@luma/media-core`'s taxonomy distinguishes those — `metadata`
 * against `transcode` — and only the caller knows which command it invoked. A
 * single fixed mapping would collapse two kinds that the retry policy and the
 * "Unable to play this" copy both branch on.
 */

import type { MediaErrorKind } from "@luma/media-core";
import { MediaError, toMediaError } from "@luma/media-core";
import type { Unsubscribe } from "@luma/shared";

/**
 * The IPC call, structurally typed.
 *
 * `@tauri-apps/api`'s own `invoke` satisfies this, and a test can satisfy it
 * with a `Map` lookup — which is why the adapter takes one rather than importing
 * the module: an SDK that reads `window.__TAURI_INTERNALS__` cannot run in a
 * jsdom process, and mocking a module is a heavier seam than passing a function.
 */
export type InvokeFn = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Subscribe to a shell event, structurally typed. `listen` from
 * `@tauri-apps/api/event` satisfies it.
 *
 * Returns Tauri's own unlisten function, which is a promise because removing a
 * listener is an IPC round trip.
 */
export type ListenFn = <T>(
  event: string,
  handler: (event: { readonly payload: T }) => void,
) => Promise<Unsubscribe>;

export interface Bridge {
  call<T>(
    command: string,
    args: Record<string, unknown> | undefined,
    fallbackKind: MediaErrorKind,
  ): Promise<T>;
  /**
   * Subscribe, resolving to a removal that is safe to call twice and safe to
   * call before the subscription is established.
   *
   * Both matter: a React effect's cleanup can run before `listen`'s promise
   * settles (a strict-mode double mount does exactly this), and the naive
   * version leaves an orphaned listener holding the whole store alive.
   */
  listen<T>(event: string, handler: (payload: T) => void): Promise<Unsubscribe>;
}

export interface BridgeOptions {
  readonly invoke?: InvokeFn;
  readonly listen?: ListenFn;
}

export function createBridge(options: BridgeOptions = {}): Bridge {
  const invoke = options.invoke ?? defaultInvoke;
  const listen = options.listen ?? defaultListen;

  return {
    async call<T>(
      command: string,
      args: Record<string, unknown> | undefined,
      fallbackKind: MediaErrorKind,
    ): Promise<T> {
      try {
        return await invoke<T>(command, args);
      } catch (failure) {
        throw toDesktopError(failure, fallbackKind);
      }
    },

    async listen<T>(event: string, handler: (payload: T) => void): Promise<Unsubscribe> {
      // The payload is unwrapped here, once, so that no adapter above has to
      // know about Tauri's `{ event, id, payload }` envelope.
      const subscription = await listen<T>(event, (message) => {
        handler(message.payload);
      });

      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        subscription();
      };
    },
  };
}

/** The `RefusalKind`s Rust can send, spelled as `error.rs` serialises them. */
export const REFUSAL_KINDS = [
  "scope",
  "traversal",
  "scheme",
  "malformed",
  "oversize",
  "unsupported",
  "tool",
  "timeout",
  "cancelled",
] as const;

export type RefusalKind = (typeof REFUSAL_KINDS)[number];

/**
 * How each of Luma's own refusal kinds reads in `media-core`'s taxonomy.
 *
 * The two lists answer different questions — Rust's is "which rule refused
 * this", media-core's is "what does a user need to know and may this be retried"
 * — so the mapping is a judgement rather than a rename, and each line says which
 * judgement it is:
 *
 *  - `scope` and `traversal` are the app refusing to touch something. media-core
 *    spells that `permission`, and it is non-retryable, which is right: the same
 *    request cannot become allowed.
 *  - `scheme` and `unsupported` both mean "Luma cannot do this, and no amount of
 *    trying will change that". `unsupported-format` is the kind the UI already
 *    renders as "this format is not supported", and it is permanent.
 *  - `malformed` and `oversize` are input that was not shaped like the thing it
 *    claimed to be, or was bigger than anything Luma reads. Neither has a
 *    counterpart, and `unknown` is honest — media-core documents it as "an
 *    unclassified error is a bug in the taxonomy", which is exactly what this
 *    is, and the `details.refusal` field says which rule it was.
 *  - `cancelled` is `aborted`. media-core's own rule — never retry a cancelled
 *    operation — is the same rule, and `isRetryable` enforces it independently
 *    of the flag.
 *  - `tool` and `timeout` are placeholders: the caller overrides both.
 */
const KIND_BY_REFUSAL: Record<RefusalKind, MediaErrorKind> = {
  scope: "permission",
  traversal: "permission",
  scheme: "unsupported-format",
  malformed: "unknown",
  oversize: "unknown",
  unsupported: "unsupported-format",
  tool: "unknown",
  timeout: "unknown",
  cancelled: "aborted",
};

/**
 * The one place Rust's policy differs from media-core's default.
 *
 * A timeout is the only failure the shell retries and media-core does not:
 * `MediaErrorKind` has no `timeout`, so the kind says `unknown` (permanent by
 * default) while the shell's own `RefusalKind::is_retryable` says otherwise.
 * Stating the override here rather than letting the default stand is what keeps
 * a slow disk from looking like a broken file.
 */
const RETRYABLE_OVERRIDE: Partial<Record<RefusalKind, boolean>> = {
  timeout: true,
};

/**
 * Turn whatever came back from a rejected `invoke` into a `MediaError`.
 *
 * Exported because the drag/drop and launch paths receive errors through the
 * *event* channel rather than through a command, and they need the same reading.
 */
export function toDesktopError(failure: unknown, fallbackKind: MediaErrorKind): MediaError {
  const payload = readRefusal(failure);
  if (payload === undefined) {
    // Not a Luma refusal: a JavaScript exception from the IPC layer itself, or a
    // rejection from something between. media-core's own classifier handles it,
    // including "this was an abort, not a failure".
    return toMediaError(failure, fallbackKind);
  }

  const kind = payload.kind === "tool" ? fallbackKind : KIND_BY_REFUSAL[payload.kind];
  const retryable = RETRYABLE_OVERRIDE[payload.kind];

  return new MediaError(kind, payload.message, {
    ...(retryable === undefined ? {} : { retryable }),
    // `subject` is already a pseudonym — `MediaError::with_subject` in Rust
    // refuses to take a raw path — so carrying it here is safe, and `source` is
    // media-core's own field for "the redacted thing this was about".
    ...(payload.subject === undefined ? {} : { source: payload.subject }),
    details: {
      // The refusal itself, for the failure record and for a test that wants to
      // assert which rule fired rather than which bucket it landed in.
      refusal: payload.kind,
      ...(payload.subject === undefined ? {} : { subject: payload.subject }),
    },
    cause: failure,
  });
}

interface RefusalPayload {
  readonly kind: RefusalKind;
  readonly message: string;
  readonly subject?: string;
}

/**
 * Recognise the shape a `MediaError` serialises to, and nothing that merely
 * looks like it.
 *
 * Deliberately strict. A plain object with a `kind` field could be anything —
 * an IndexedDB failure record, a `MediaError` from this side of the boundary
 * that has already been translated — and reading one as a Rust refusal would
 * silently re-label a failure. The `kind` has to be one of the nine values
 * `RefusalKind` can produce, and the message has to be a string.
 */
function readRefusal(value: unknown): RefusalPayload | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { kind?: unknown; message?: unknown; subject?: unknown };
  if (typeof candidate.kind !== "string") return undefined;
  if (!isRefusalKind(candidate.kind)) return undefined;
  if (typeof candidate.message !== "string" || candidate.message === "") return undefined;
  return {
    kind: candidate.kind,
    message: candidate.message,
    ...(typeof candidate.subject === "string" && candidate.subject !== ""
      ? { subject: candidate.subject }
      : {}),
  };
}

function isRefusalKind(value: string): value is RefusalKind {
  return (REFUSAL_KINDS as readonly string[]).includes(value);
}

/**
 * The real `invoke`, imported lazily.
 *
 * A dynamic import rather than a top-level one because `@tauri-apps/api` reads
 * `window.__TAURI_INTERNALS__` at call time and is a *peer* dependency of this
 * package: a bundler building the web app must be able to tree-shake
 * `@luma/platform/desktop` away entirely, and a static import here is what would
 * stop it.
 */
async function defaultInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

async function defaultListen<T>(
  event: string,
  handler: (message: { readonly payload: T }) => void,
): Promise<Unsubscribe> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, handler);
}
