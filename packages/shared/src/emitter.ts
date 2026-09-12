/**
 * A small typed event emitter.
 *
 * This backs every observable boundary in Luma — the playback engine, the
 * player controller, background jobs, the library scanner. It is deliberately
 * hand-written rather than pulled from a package for three reasons:
 *
 *  1. Listener-set mutation during dispatch must be well defined. Engines
 *     routinely unsubscribe from inside their own handler (an `ended` listener
 *     that tears down and reloads); a naive `forEach` over a live Set silently
 *     skips listeners. We iterate a snapshot.
 *  2. A throwing listener must not abandon the listeners after it, and must not
 *     corrupt engine state. Failures are isolated and routed to an optional
 *     error sink.
 *  3. Playback emits `time-update` at up to display rate. Dispatch has to be
 *     allocation-light and free of megamorphic call sites.
 */

export type EventMap = Record<string, unknown>;

export type Listener<T> = (payload: T) => void;

export type Unsubscribe = () => void;

export interface EmitterOptions {
  /**
   * Called when a listener throws. Dispatching continues to the remaining
   * listeners either way; without a sink the error is re-thrown asynchronously
   * so it still surfaces in the console rather than vanishing.
   */
  onListenerError?: (error: unknown, event: string) => void;
}

export class Emitter<Events extends EventMap> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();
  private readonly options: EmitterOptions;
  private dispatching = 0;

  constructor(options: EmitterOptions = {}) {
    this.options = options;
  }

  /** Subscribe to an event. Returns an idempotent unsubscribe function. */
  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): Unsubscribe {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<never>);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = this.listeners.get(event);
      if (!current) return;
      current.delete(listener as Listener<never>);
      if (current.size === 0) this.listeners.delete(event);
    };
  }

  /** Subscribe for a single dispatch, then automatically unsubscribe. */
  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): Unsubscribe {
    const off = this.on(event, (payload) => {
      off();
      listener(payload);
    });
    return off;
  }

  /** Subscribe until `signal` aborts. Useful for component-scoped listeners. */
  onUntilAborted<K extends keyof Events>(
    event: K,
    listener: Listener<Events[K]>,
    signal: AbortSignal,
  ): Unsubscribe {
    const off = this.on(event, listener);
    if (signal.aborted) {
      off();
    } else {
      signal.addEventListener("abort", off, { once: true });
    }
    return off;
  }

  /** Subscribe to several events with one handler; returns one unsubscribe. */
  onAny<K extends keyof Events>(
    events: readonly K[],
    listener: (event: K, payload: Events[K]) => void,
  ): Unsubscribe {
    const offs = events.map((event) =>
      this.on(event, (payload) => listener(event, payload as Events[K])),
    );
    return () => {
      for (const off of offs) off();
    };
  }

  /** Number of listeners for an event (0 when none). Used by tests and diagnostics. */
  listenerCount(event: keyof Events): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /** True while an event dispatch is on the stack. */
  get isDispatching(): boolean {
    return this.dispatching > 0;
  }

  /**
   * Dispatch synchronously to every current listener.
   *
   * Listeners added during dispatch are not called for this event; listeners
   * removed during dispatch are not called if they have not run yet.
   */
  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;

    // Snapshot: handlers may subscribe/unsubscribe while we iterate.
    const snapshot = Array.from(set);
    this.dispatching++;
    try {
      for (const listener of snapshot) {
        // A listener removed earlier in this same dispatch must not fire.
        if (!set.has(listener)) continue;
        try {
          (listener as Listener<Events[K]>)(payload);
        } catch (error) {
          this.reportListenerError(error, String(event));
        }
      }
    } finally {
      this.dispatching--;
    }
  }

  /**
   * Dispatch on a microtask so the caller is never blocked by listener work.
   * Coalesces per event: emitting `time-update` ten times in one tick runs
   * listeners once, with the latest payload.
   */
  emitCoalesced<K extends keyof Events>(event: K, payload: Events[K]): void {
    const pending = this.coalesced.get(event);
    if (pending) {
      pending.payload = payload;
      return;
    }
    const entry = { payload, handle: 0 as unknown as ReturnType<typeof queueMicrotask> };
    this.coalesced.set(event, entry);
    entry.handle = queueMicrotask(() => {
      // Clear before dispatch so a listener that emits again re-queues rather
      // than being swallowed into an already-running dispatch.
      this.coalesced.delete(event);
      this.emit(event, entry.payload as Events[K]);
    });
  }

  private readonly coalesced = new Map<keyof Events, { payload: unknown; handle: unknown }>();

  /** Remove every listener. Does not affect an in-flight dispatch's snapshot. */
  removeAllListeners(): void {
    this.listeners.clear();
    this.coalesced.clear();
  }

  private reportListenerError(error: unknown, event: string): void {
    if (this.options.onListenerError) {
      try {
        this.options.onListenerError(error, event);
        return;
      } catch {
        // An error sink that itself throws must not break dispatch.
      }
    }
    queueMicrotask(() => {
      throw error;
    });
  }
}

/**
 * A single-value observable. Cheap enough to create per-`MediaTimeline`-row,
 * which is why the UI layer prefers it to React context for high-frequency
 * values such as `currentTime`.
 */
export class Signal<T> {
  private current: T;
  private readonly emitter = new Emitter<{ change: T }>();

  constructor(initial: T) {
    this.current = initial;
  }

  get value(): T {
    return this.current;
  }

  set(next: T): void {
    if (Object.is(next, this.current)) return;
    this.current = next;
    this.emitter.emit("change", next);
  }

  /** Apply a transform to the current value. */
  update(fn: (current: T) => T): void {
    this.set(fn(this.current));
  }

  subscribe(listener: Listener<T>, options: { immediate?: boolean } = {}): Unsubscribe {
    if (options.immediate) listener(this.current);
    return this.emitter.on("change", listener);
  }
}
