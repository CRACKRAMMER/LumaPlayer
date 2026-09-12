/**
 * Async primitives shared by the engine, the scanner and the job runner.
 *
 * The recurring shapes here are: "run this and tell me when it is done"
 * (`Deferred`), "stop this, possibly while it is mid-flight" (`Cancellation`),
 * and "do not let the UI hang on a promise that may never settle" (`withTimeout`).
 */

/** A promise with its resolver exposed. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason: unknown): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** An error thrown when an operation is cancelled. Distinguishable from a failure. */
export class CancelledError extends Error {
  override readonly name = "CancelledError";
  readonly reason: string | undefined;

  constructor(reason?: string) {
    super(reason ? `Operation cancelled: ${reason}` : "Operation cancelled");
    this.reason = reason;
  }
}

export function isCancelledError(error: unknown): error is CancelledError {
  return error instanceof CancelledError || (error as { name?: string })?.name === "CancelledError";
}

/**
 * An abort handle that does not rely on `AbortController`.
 *
 * `AbortController` is available in every target runtime, but not every
 * cancellation in Luma maps onto `AbortSignal` cleanly — cancelling an ffmpeg
 * child process, for instance, needs to run Rust-side teardown as well. This
 * wraps a controller and adds "already finished" tracking so a late cancel is a
 * no-op rather than an error.
 */
export interface Cancellation {
  readonly signal: AbortSignal;
  readonly cancelled: boolean;
  cancel(reason?: string): void;
  /** Throws `CancelledError` if cancelled. */
  throwIfCancelled(): void;
  /** Links an external signal so cancelling either cancels both. */
  link(signal: AbortSignal): () => void;
  /** Runs `dispose` when cancelled (or immediately if already cancelled). */
  onCancel(dispose: () => void): void;
}

export function createCancellation(reason?: string): Cancellation {
  const controller = new AbortController();
  const disposers: Array<() => void> = [];
  let cancelled = false;
  let cancelReason = reason;

  const runDisposers = (): void => {
    while (disposers.length > 0) {
      const dispose = disposers.pop();
      try {
        dispose?.();
      } catch {
        // Teardown must never mask the cancellation itself.
      }
    }
  };

  const cancel = (why?: string): void => {
    if (cancelled) return;
    cancelled = true;
    cancelReason = why ?? cancelReason;
    controller.abort(cancelReason ? new CancelledError(cancelReason) : undefined);
    runDisposers();
  };

  // An external abort is folded into this cancellation.
  controller.signal.addEventListener("abort", () => {
    cancelled = true;
    runDisposers();
  });

  return {
    signal: controller.signal,
    get cancelled() {
      return cancelled;
    },
    cancel,
    throwIfCancelled() {
      if (cancelled) throw new CancelledError(cancelReason);
    },
    link(signal: AbortSignal) {
      if (signal.aborted) {
        cancel();
        return () => {};
      }
      const onAbort = (): void => cancel();
      signal.addEventListener("abort", onAbort, { once: true });
      return () => signal.removeEventListener("abort", onAbort);
    },
    onCancel(dispose: () => void) {
      if (cancelled) {
        try {
          dispose();
        } catch {
          // ignore
        }
        return;
      }
      disposers.push(dispose);
    },
  };
}

export class TimeoutError extends Error {
  override readonly name = "TimeoutError";
  constructor(
    readonly milliseconds: number,
    message?: string,
  ) {
    super(message ?? `Operation timed out after ${milliseconds}ms`);
  }
}

/**
 * Reject if `promise` does not settle within `milliseconds`.
 * Rejects with `CancelledError` instead of `TimeoutError` when `cancellation`
 * fires first, so callers can distinguish "user stopped this" from "it hung".
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  milliseconds: number,
  cancellation?: Cancellation,
): Promise<T> {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return promise;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const guards: Array<Promise<never>> = [
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(milliseconds)), milliseconds);
    }),
  ];

  if (cancellation) {
    guards.push(
      new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(new CancelledError(cancellation.signal.reason as string | undefined));
        cancellation.signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }

  try {
    return await Promise.race([promise, ...guards]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort && cancellation) cancellation.signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Wait until `predicate` returns true, polling on animation frames when
 * available and falling back to a timer otherwise.
 *
 * Resolves `true` when the predicate is satisfied, `false` when the deadline
 * passes or the cancellation fires. Callers that need to distinguish those two
 * should check `cancellation.cancelled`.
 */
export function waitFor(
  predicate: () => boolean,
  options: { timeoutMs?: number; intervalMs?: number; cancellation?: Cancellation } = {},
): Promise<boolean> {
  const { timeoutMs = 10_000, intervalMs = 16, cancellation } = options;
  const deadline = Date.now() + timeoutMs;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const schedule = (): void => {
      if (settled) return;
      if (cancellation?.cancelled) return finish(false);
      if (Date.now() > deadline) return finish(false);
      if (predicate()) return finish(true);
      timer = setTimeout(schedule, intervalMs);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      cancellation?.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => finish(false);
    cancellation?.signal.addEventListener("abort", onAbort, { once: true });

    schedule();
  });
}

/** Sleep that resolves early (with `false`) when cancelled. */
export function delay(milliseconds: number, cancellation?: Cancellation): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (cancellation?.cancelled) return resolve(false);
    const timer = setTimeout(() => {
      cancellation?.signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    cancellation?.signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Retry with exponential backoff and a hard attempt cap.
 *
 * The brief is explicit that retries must be bounded and that permanent
 * failures must not be retried at all (§ Retry). `shouldRetry` is therefore
 * mandatory rather than optional: the caller has to have thought about which
 * errors are transient.
 */
export interface RetryOptions {
  attempts: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  cancellation?: Cancellation;
  shouldRetry: (error: unknown, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

export async function retry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const {
    attempts,
    baseDelayMs = 250,
    maxDelayMs = 8_000,
    cancellation,
    shouldRetry,
    onRetry,
  } = options;
  if (attempts < 1) throw new Error("retry() requires at least one attempt");

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    cancellation?.throwIfCancelled();
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (isCancelledError(error)) throw error;
      if (attempt >= attempts || !shouldRetry(error, attempt)) throw error;

      // Full jitter: avoids a thundering herd when a scanner retries many files.
      const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const delayMs = Math.round(Math.random() * ceiling);
      onRetry?.(error, attempt, delayMs);
      if (!(await delay(delayMs, cancellation))) throw new CancelledError("retry wait aborted");
    }
  }
  throw lastError;
}

/**
 * Run `worker` over `items` with bounded concurrency, preserving input order.
 *
 * The library scanner uses this to probe files: ffprobe is CPU- and IO-heavy,
 * so unbounded fan-out on a large folder starves the machine.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  cancellation?: Cancellation,
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    for (;;) {
      cancellation?.throwIfCancelled();
      const index = nextIndex++;
      if (index >= items.length) return;
      // `items[index]` is defined: index < items.length is checked above.
      results[index] = await worker(items[index] as T, index);
    }
  };

  const runners = Array.from({ length: Math.min(limit, items.length) }, runWorker);
  await Promise.all(runners);
  return results;
}
