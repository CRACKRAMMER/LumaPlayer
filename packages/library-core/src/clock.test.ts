/**
 * Injected time, and the fake scheduler the retry tests depend on. If either of
 * these is wrong, every timing assertion elsewhere is vacuous: a scheduler that
 * fires timers regardless of the deadline, or that leaves the clock frozen,
 * makes an exponential backoff test pass without the backoff existing.
 */

import { describe, expect, it } from "vitest";
import { createManualClock, createManualScheduler, systemClock, systemScheduler } from "./clock";

describe("createManualClock", () => {
  it("starts where it was told to, and does not read the wall clock", () => {
    expect(createManualClock().now()).toBe(0);
    expect(createManualClock(1_234).now()).toBe(1_234);
  });

  it("only moves when the test moves it", () => {
    // The whole point of injection: a rule that read `Date.now()` internally
    // would drift here and the assertion would flake instead of failing.
    const clock = createManualClock(100);
    expect(clock.now()).toBe(100);
    expect(clock.advance(50)).toBe(150);
    expect(clock.now()).toBe(150);
    expect(clock.advance(-25)).toBe(125);
  });

  it("can jump to an absolute time, for a record written yesterday", () => {
    const clock = createManualClock(0);
    clock.advance(10_000);
    clock.set(500);
    expect(clock.now()).toBe(500);
    // `now` is stable as a value: passing it around does not pin the time.
    const read = clock.now;
    clock.advance(1);
    expect(read()).toBe(501);
  });
});

describe("createManualScheduler", () => {
  it("does not run anything until it is asked to", () => {
    const scheduler = createManualScheduler();
    let fired = false;
    scheduler.setTimeout(() => {
      fired = true;
    }, 10);

    expect(fired).toBe(false);
    expect(scheduler.pending()).toBe(1);
    scheduler.advance(9);
    expect(fired).toBe(false);
    scheduler.advance(1);
    expect(fired).toBe(true);
    expect(scheduler.pending()).toBe(0);
  });

  it("runs due timers in due order, not in the order they were scheduled", () => {
    // A queue that fired in insertion order would run the retry before the
    // timeout that precedes it, which is invisible in a one-timer test.
    const scheduler = createManualScheduler();
    const order: string[] = [];
    scheduler.setTimeout(() => order.push("late"), 30);
    scheduler.setTimeout(() => order.push("early"), 10);
    scheduler.setTimeout(() => order.push("middle"), 20);

    scheduler.advance(100);
    expect(order).toEqual(["early", "middle", "late"]);
  });

  it("runs a timer the handler itself scheduled, in the same advance", () => {
    // Without the re-scan per round, a retry chain needs one `advance` per
    // attempt and the tests silently measure nothing about the chain.
    const clock = createManualClock();
    const scheduler = createManualScheduler(clock);
    const seen: number[] = [];

    scheduler.setTimeout(() => {
      seen.push(clock.now());
      scheduler.setTimeout(() => seen.push(clock.now()), 50);
    }, 100);

    scheduler.advance(1_000);
    expect(seen).toEqual([100, 150]);
    expect(scheduler.pending()).toBe(0);
  });

  it("moves the attached clock to each timer's due time, then to the deadline", () => {
    // A handler reading the clock must see the time its timer was due at, or a
    // backoff computed from elapsed time is computed from a frozen value.
    const clock = createManualClock(1_000);
    const scheduler = createManualScheduler(clock);
    const seen: number[] = [];

    scheduler.setTimeout(() => seen.push(clock.now()), 200);
    scheduler.advance(500);
    expect(seen).toEqual([1_200]);
    expect(clock.now()).toBe(1_500);

    // Advancing with nothing due still moves time, so a test can express
    // "an hour later" without scheduling a timer to get there.
    scheduler.advance(3_600_000);
    expect(clock.now()).toBe(3_601_500);
  });

  it("never moves the clock backwards when the deadline precedes a fired timer", () => {
    // `clearTimeout` and a re-scan both re-read the clock; a handler that
    // advanced it itself must not be undone by the trailing `set`.
    const clock = createManualClock(0);
    const scheduler = createManualScheduler(clock);
    scheduler.setTimeout(() => clock.set(9_999), 10);

    scheduler.advance(10);
    expect(clock.now()).toBe(9_999);
  });

  it("drops a timer cleared before it is due", () => {
    const scheduler = createManualScheduler();
    let fired = false;
    const handle = scheduler.setTimeout(() => {
      fired = true;
    }, 10);

    scheduler.clearTimeout(handle);
    expect(scheduler.pending()).toBe(0);
    scheduler.advance(1_000);
    expect(fired).toBe(false);
  });

  it("honours a clearTimeout issued from inside a handler for a timer due in the same advance", () => {
    // The case that decides whether a cancel button works: both timers are due
    // inside one window, and the first cancels the second.
    const scheduler = createManualScheduler();
    const fired: string[] = [];

    scheduler.setTimeout(() => {
      fired.push("first");
      // Declared below, and read only when the handler runs — which is after the
      // assignment, because nothing fires until `advance`.
      scheduler.clearTimeout(second);
    }, 10);
    const second = scheduler.setTimeout(() => fired.push("second"), 20);

    scheduler.advance(100);
    expect(fired).toEqual(["first"]);
    expect(scheduler.pending()).toBe(0);
  });

  it("clamps a negative or zero delay to the current time but does not run it eagerly", () => {
    // A negative delay means "due already"; running it inside `setTimeout` would
    // re-enter a handler that is still being scheduled.
    const clock = createManualClock(5_000);
    const scheduler = createManualScheduler(clock);
    let fired = false;
    scheduler.setTimeout(() => {
      fired = true;
    }, -100);

    expect(fired).toBe(false);
    scheduler.advance(0);
    expect(fired).toBe(true);
  });

  it("ignores a clearTimeout handed something that is not one of its handles", () => {
    const scheduler = createManualScheduler();
    const other = createManualScheduler();
    let fired = false;
    const handle = other.setTimeout(() => {
      fired = true;
    }, 10);

    scheduler.clearTimeout(handle);
    expect(scheduler.pending()).toBe(0);

    other.advance(100);
    expect(fired).toBe(true);
  });
});

describe("systemClock / systemScheduler", () => {
  it("are the real thing, wrapped", async () => {
    // Worth one assertion each: the desktop and web entry points use these, and
    // a typo in the adapter is only visible here.
    const before = Date.now();
    expect(systemClock()).toBeGreaterThanOrEqual(before);

    await new Promise<void>((resolve) => {
      systemScheduler.setTimeout(() => resolve(), 0);
    });

    const cancellable = systemScheduler.setTimeout(() => {
      throw new Error("a cleared timer must not run");
    }, 0);
    systemScheduler.clearTimeout(cancellable);
  });
});
