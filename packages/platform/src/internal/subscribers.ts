/**
 * The subscriber set every backend uses.
 *
 * Three places in this package hand events out to whoever subscribed — a drop, a
 * media key, a second launch — and all three need the same three properties:
 *
 *  1. **Unsubscribing is idempotent.** A React strict-mode effect runs its
 *     cleanup twice on every mount; the second call must be a no-op rather than
 *     removing a *later* registration that happens to hold the same function.
 *  2. **One bad subscriber does not break the others.** These are delivered
 *     inside a DOM event or an OS callback, where a throw goes nowhere a user can
 *     see; a subscriber that fails must not stop the rest, and must not turn a
 *     drop into a silent nothing.
 *  3. **The failure is still reported.** Isolating a throw is not swallowing it:
 *     the runtime's own `reportError` channel gets it, and `console.error` is the
 *     fallback for a runtime that has none (jsdom). An empty `catch` here would
 *     be exactly the silent failure § 81 is about.
 *
 * Written once because "iterate a copy of the set" is the kind of detail that is
 * right in one implementation and wrong in the next: delivering over the *live*
 * set would let a subscriber that unsubscribes another one skip it, and one that
 * subscribes another would deliver to a handler the event never reached.
 */

export class Subscribers<T> {
  private readonly handlers = new Set<(value: T) => void>();

  get size(): number {
    return this.handlers.size;
  }

  /** Add a listener; returns the idempotent removal. */
  add(handler: (value: T) => void): () => void {
    this.handlers.add(handler);
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      this.handlers.delete(handler);
    };
  }

  /** Deliver to every listener, isolating one that throws. */
  emit(value: T): void {
    for (const handler of [...this.handlers]) {
      try {
        handler(value);
      } catch (error) {
        reportFailure(error);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}

/**
 * Report a subscriber's failure through the runtime's own channel.
 *
 * `reportError` is the platform's "an uncaught error happened in a callback"
 * hook — the place the browser would have sent it had the listener not been
 * ours — so a devtools console still shows it with a usable stack.
 */
export function reportFailure(error: unknown): void {
  const reporter = (globalThis as { reportError?: (error: unknown) => void }).reportError;
  if (reporter !== undefined) {
    reporter(error);
    return;
  }
  console.error(error);
}
