/**
 * A scripted shell, and the reason the desktop backend is testable at all.
 *
 * `bridge.ts` takes its `invoke` and `listen` as arguments precisely so that
 * this file can exist: a real `@tauri-apps/api` reads
 * `window.__TAURI_INTERNALS__` at call time, which a jsdom process does not
 * have, and mocking a module is a heavier seam than passing a function.
 *
 * ## It fakes the *transport*, not the bridge
 *
 * The distinction matters more than it looks. A fake that implemented `Bridge`
 * itself would have to reimplement `toDesktopError` — and a test double that
 * reimplements the thing under test agrees with itself and proves nothing. So
 * this class scripts `InvokeFn`/`ListenFn` and hands them to the *real*
 * `createBridge`, which means every adapter test runs the real refusal
 * translation, the real retryable override and the real idempotent removal.
 *
 * ## One script mechanism, three shorthands
 *
 * A command is answered from a queue of *steps*, and the last step repeats. The
 * queue is the whole mechanism; `answersWith`, `refuses` and `failsWith` are
 * one-step scripts, and the per-call cases that need a step sequence use
 * `scripts` directly. There is deliberately no second path — a fake with two
 * ways to be scripted is a fake where one of them is subtly unlike the other.
 *
 * ## It records as well as answers
 *
 * The record is the point for most of these tests. What a command was *called
 * with* is the behaviour under test far more often than what it returned —
 * "does the picker filter by media extensions", "was the id the dropped one",
 * "did the read use the subtitle limit". So the shell answers from a script and
 * keeps every call.
 *
 * ## Refusals are shaped like Rust's, not like an `Error`
 *
 * A `#[tauri::command]` that returns `Err` rejects with the *serialised value*.
 * A script that rejected with an `Error` would exercise a path that cannot
 * happen and would leave `readRefusal`'s strict shape check untested.
 */

import type { Unsubscribe } from "@luma/shared";
import { createBridge, type Bridge, type InvokeFn, type ListenFn, type RefusalKind } from "../bridge";

/** One recorded `invoke`. */
export interface RecordedCall {
  readonly command: string;
  readonly args: Record<string, unknown> | undefined;
}

/** A refusal as Rust serialises it: a plain object, never an `Error`. */
export interface RefusalScript {
  readonly kind: RefusalKind;
  readonly message: string;
  readonly subject?: string;
}

/** One step of a scripted command. */
export type Step =
  | { readonly answer: unknown }
  | { readonly refuse: RefusalScript }
  | { readonly fail: unknown };

/** Resolve with `value`. A promise here is adopted, so it can hang. */
export function answer(value: unknown): Step {
  return { answer: value };
}

/** Reject with a Rust-shaped refusal. */
export function refuse(refusal: RefusalScript): Step {
  return { refuse: refusal };
}

/** Reject with something that is not a refusal at all. */
export function fail(error: unknown): Step {
  return { fail: error };
}

export class FakeShell {
  readonly calls: RecordedCall[] = [];

  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  private readonly scripted = new Map<string, Step[]>();
  private listenFailure: unknown;

  /**
   * The raw transport, for anything that composes its own `Bridge`.
   *
   * This is what `createDesktopPlatformAdapter` wants: it takes the two
   * functions a shell provides and builds the translated `Bridge` itself. Handing
   * it `bridge().call` instead would be a category error — that function has
   * already translated, and stubbing it into the `InvokeFn` slot makes the
   * adapter's real translation a second pass over an already-translated value.
   */
  transport(): { readonly invoke: InvokeFn; readonly listen: ListenFn } {
    return { invoke: this.invoke, listen: this.listen };
  }

  /** A real `Bridge` over this shell's script. */
  bridge(): Bridge {
    return createBridge(this.transport());
  }

  /** Script `command` with a sequence of steps. The last one repeats. */
  scripts(command: string, steps: readonly Step[]): this {
    this.scripted.set(command, [...steps]);
    return this;
  }

  /** Answer `command` with `value`, every time. */
  answersWith(command: string, value: unknown): this {
    return this.scripts(command, [answer(value)]);
  }

  /** Answer `command` with each value in turn, then repeat the last. */
  answersInTurn(command: string, values: readonly unknown[]): this {
    return this.scripts(command, values.map(answer));
  }

  /** Reject `command` with a Rust-shaped refusal, every time. */
  refuses(command: string, refusal: RefusalScript): this {
    return this.scripts(command, [refuse(refusal)]);
  }

  /** Reject `command` with something that is not a refusal at all. */
  failsWith(command: string, error: unknown): this {
    return this.scripts(command, [fail(error)]);
  }

  /** Make `listen` itself fail, as a shell with no event API would. */
  refusesListening(failure: unknown): this {
    this.listenFailure = failure;
    return this;
  }

  /** Every recorded call to one command, oldest first. */
  callsTo(command: string): readonly RecordedCall[] {
    return this.calls.filter((call) => call.command === command);
  }

  /** The most recent call to one command. Throws when there was none. */
  lastCall(command: string): RecordedCall {
    const found = this.callsTo(command).at(-1);
    if (found === undefined) throw new Error(`${command} was never called`);
    return found;
  }

  /** The `request` field of the most recent call, which most commands take. */
  lastRequest(command: string): Record<string, unknown> {
    const request = this.lastCall(command).args?.["request"];
    if (typeof request !== "object" || request === null) {
      throw new Error(`${command} was called without a request object`);
    }
    return request as Record<string, unknown>;
  }

  /**
   * Deliver an event, wrapped the way Tauri wraps one.
   *
   * The envelope is built here rather than by the caller so that a test asserts
   * on what a *listener* received, not on what the shell thinks it sent — the
   * unwrapping in `bridge.listen` is then inside the assertion rather than
   * assumed by it.
   */
  emit<T>(event: string, payload: T): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener({ event, id: 1, payload });
    }
  }

  /** How many listeners one event currently has. */
  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /**
   * Let every pending microtask settle.
   *
   * A subscription attaches its shell listener asynchronously, so a test that
   * subscribes and immediately emits would emit into an empty room. This helper
   * exists so the tests do not each grow their own `await Promise.resolve()`
   * chain of the right length — how many ticks the work needs is an
   * implementation detail, and a test that hard codes it breaks when the
   * implementation gains a step.
   *
   * The bound is deliberately generous rather than exact. What is being waited
   * on is not one promise but a *chain*: a drop of three documents is three
   * sequential reads, and each read is a `Promise.race` over an `async` call
   * that awaits an `async` transport — five or so links, so roughly fifteen
   * turns for that drop. Each turn flushes the whole queue, so a larger bound
   * costs nothing, while one that under-waits fails as a confusing `undefined`
   * a long way from the cause.
   *
   * Microtasks and not a timer: one test in this package runs under fake timers,
   * where a `setTimeout` here would never fire.
   */
  async settle(): Promise<void> {
    for (let turn = 0; turn < 64; turn += 1) await Promise.resolve();
  }

  private readonly invoke = async <T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T> => {
    this.calls.push({ command, args });

    const steps = this.scripted.get(command);
    if (steps === undefined || steps.length === 0) {
      throw new Error(`FakeShell has no script for ${command}`);
    }
    // The last step repeats, so a test that scripts two answers for three calls
    // is not an index error — and the repetition is visible in `calls`.
    const step = steps.length === 1 ? steps[0] : steps.shift();
    if (step === undefined) throw new Error(`FakeShell lost the script for ${command}`);

    if ("answer" in step) return step.answer as T;
    if ("refuse" in step) throw step.refuse;
    throw step.fail;
  };

  private readonly listen = async <T>(
    event: string,
    handler: (message: { readonly payload: T }) => void,
  ): Promise<Unsubscribe> => {
    if (this.listenFailure !== undefined) throw this.listenFailure;

    const registered = this.listeners.get(event) ?? new Set();
    registered.add(handler as (message: unknown) => void);
    this.listeners.set(event, registered);

    let live = true;
    return () => {
      if (!live) return;
      live = false;
      registered.delete(handler as (message: unknown) => void);
    };
  };
}
