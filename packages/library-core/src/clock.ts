/**
 * Injected time.
 *
 * Every rule in this package that depends on "now" — when an item was added,
 * when a position was recorded, whether a temp file has outlived its job — reads
 * it from a `Clock` instead of calling `Date.now()`. Two things follow, and both
 * are the point:
 *
 *  1. Tests are deterministic and instant. A test for "a temp file from a
 *     previous run is reclaimed at startup" would otherwise need a real sleep.
 *  2. Ordering bugs become visible. Sorting by `lastPlayedAt` only behaves
 *     correctly when two records written in the same millisecond are
 *     distinguished; with an injected clock a test can produce that case on
 *     purpose, which is impossible against the wall clock.
 *
 * `@luma/shared` has no clock type — `Logger` takes a bare `now: () => number`,
 * which is the same idea but not reusable as a value — so this is the smallest
 * thing that can be passed around and faked.
 */

/** Milliseconds since the epoch. The only shape of "now" used in this package. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();

export interface ManualClock {
  /** The current time. Pass as a `Clock`. */
  readonly now: Clock;
  /** Move time forward. Returns the new time. */
  advance(milliseconds: number): number;
  /** Jump to an absolute time, e.g. to test a record written "yesterday". */
  set(milliseconds: number): void;
}

/**
 * A clock the test controls.
 *
 * Starts at `0` rather than at the wall clock on purpose: a test that asserts an
 * exact timestamp reads better as `expect(item.addedAt).toBe(1_000)` after an
 * `advance(1_000)` than as arithmetic against `Date.now()`.
 */
export function createManualClock(start = 0): ManualClock {
  let current = start;
  return {
    now: () => current,
    advance(milliseconds: number) {
      current += milliseconds;
      return current;
    },
    set(milliseconds: number) {
      current = milliseconds;
    },
  };
}

/**
 * A timer, as a value.
 *
 * The job queue schedules retry delays, and a test for bounded retry must not
 * actually wait out an exponential backoff. Injection is also what lets the
 * desktop adapter hand over a scheduler that survives a suspended WebView,
 * which `setTimeout` alone does not.
 */
export interface Scheduler {
  setTimeout(handler: () => void, milliseconds: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** Opaque to callers; only the scheduler that produced it can interpret it. */
export type TimerHandle = unknown;

export const systemScheduler: Scheduler = {
  setTimeout: (handler, milliseconds) => setTimeout(handler, milliseconds),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ManualScheduler extends Scheduler {
  /**
   * Fire every timer due within `milliseconds`, in due order, advancing the
   * attached clock as it goes. Timers scheduled by the handlers themselves are
   * considered too, which is what makes a retry chain advance in one call.
   */
  advance(milliseconds: number): void;
  /** Timers still waiting. Zero means nothing is pending — a useful assertion. */
  pending(): number;
}

/** Distinguishes one manual scheduler's handles from another's. */
let nextSchedulerId = 1;

/**
 * A scheduler backed by a queue the test drains.
 *
 * `clock` is advanced alongside the timers so a handler that reads the clock
 * sees the time its timer was due at, rather than a frozen value. Without that,
 * a backoff chain using both would compute its second delay from a stale time.
 */
export function createManualScheduler(clock: ManualClock = createManualClock()): ManualScheduler {
  interface Pending {
    readonly id: number;
    readonly owner: number;
    readonly dueAt: number;
    readonly handler: () => void;
    cancelled: boolean;
  }

  // Every scheduler tags its handles with its own id. Two manual schedulers
  // living in one test — or one worker reusing a module registry — hold handles
  // of an identical shape, so a `clearTimeout` written for one would silently
  // cancel a timer in the other, and a retry test would measure nothing. The
  // real scheduler gets this for free from `setTimeout`'s opaque handle; here it
  // has to be explicit, or the "only the scheduler that produced it can
  // interpret it" contract above is aspirational.
  const owner = nextSchedulerId++;
  let nextId = 1;
  let timers: Pending[] = [];

  /** The entry this handle refers to, if this scheduler produced it. */
  const owned = (handle: TimerHandle): Pending | undefined => {
    if (typeof handle !== "object" || handle === null) return undefined;
    const candidate = handle as Partial<Pending>;
    return candidate.owner === owner ? (handle as Pending) : undefined;
  };

  const runDue = (deadline: number): void => {
    for (;;) {
      // Re-scan each round: a handler may schedule a timer that is also due
      // before the deadline, and it must run in this call rather than the next.
      const due = timers
        .filter((timer) => !timer.cancelled && timer.dueAt <= deadline)
        .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);

      const next = due[0];
      if (!next) break;

      timers = timers.filter((timer) => timer !== next);
      clock.set(Math.max(clock.now(), next.dueAt));
      next.handler();
    }

    clock.set(Math.max(clock.now(), deadline));
    // Cancelled entries are only dropped here so that `clearTimeout` inside a
    // handler is observed by the loop above.
    timers = timers.filter((timer) => !timer.cancelled);
  };

  return {
    setTimeout(handler, milliseconds) {
      const entry: Pending = {
        id: nextId++,
        owner,
        dueAt: clock.now() + Math.max(0, milliseconds),
        handler,
        cancelled: false,
      };
      timers.push(entry);
      return entry;
    },
    clearTimeout(handle) {
      // A handle this scheduler did not produce is ignored, not thrown on: the
      // caller may legitimately hold a handle for a timer that already fired.
      const entry = owned(handle);
      if (entry) entry.cancelled = true;
    },
    advance(milliseconds) {
      runDue(clock.now() + Math.max(0, milliseconds));
    },
    pending() {
      return timers.filter((timer) => !timer.cancelled).length;
    },
  };
}
