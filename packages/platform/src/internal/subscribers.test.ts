/**
 * `Subscribers`, the one delivery rule three contracts share.
 *
 * These tests are about the three properties the class exists for, each of which
 * is a bug in the obvious implementation: a cleanup that runs twice (React
 * strict mode does exactly this) and removes somebody else's handler; a
 * subscriber that throws and takes the rest of the delivery with it; and a
 * failure that is isolated by being *swallowed*, which is how an error becomes
 * invisible instead of merely non-fatal.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { Subscribers, reportFailure } from "./subscribers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Subscribers", () => {
  it("delivers to every subscriber", () => {
    const subscribers = new Subscribers<number>();
    const seen: string[] = [];
    subscribers.add((value) => seen.push(`a${value}`));
    subscribers.add((value) => seen.push(`b${value}`));

    subscribers.emit(1);
    expect(seen).toEqual(["a1", "b1"]);
    expect(subscribers.size).toBe(2);
  });

  it("unsubscribes idempotently", () => {
    // The second call is the one a double-invoked effect makes. If it removed
    // "the next handler with this function" it would take out a registration
    // that was never this one's to remove.
    const subscribers = new Subscribers<number>();
    const seen: number[] = [];
    const handler = (value: number): void => {
      seen.push(value);
    };

    const remove = subscribers.add(handler);
    remove();
    remove();
    subscribers.emit(1);
    expect(seen).toEqual([]);
    expect(subscribers.size).toBe(0);
  });

  it("delivers over a snapshot, so a subscriber may unsubscribe another one", () => {
    // Delivering over the live set would let the first handler skip the second —
    // a handler the event never reached, with nothing to show for it.
    const subscribers = new Subscribers<number>();
    const seen: string[] = [];
    const second = (value: number): void => {
      seen.push(`second${value}`);
    };

    subscribers.add(() => {
      seen.push("first");
      removeSecond();
    });
    const removeSecond = subscribers.add(second);

    subscribers.emit(1);
    expect(seen).toEqual(["first", "second1"]);
  });

  it("isolates a throwing subscriber and still delivers to the rest", () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);

    const subscribers = new Subscribers<number>();
    const seen: number[] = [];
    subscribers.add(() => {
      throw new Error("this subscriber is broken");
    });
    subscribers.add((value) => seen.push(value));

    expect(() => subscribers.emit(1)).not.toThrow();
    expect(seen).toEqual([1]);
    // Isolated is not swallowed: the runtime's own error channel gets it, which
    // is where a devtools console would have shown an uncaught listener error.
    expect(reportError).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]?.[0] as Error).message).toBe("this subscriber is broken");
  });

  it("falls back to console.error where the runtime has no reportError", () => {
    // Stubbed off explicitly rather than assumed absent: whether a runtime
    // defines `reportError` is a property of the runtime, and this test is about
    // the branch taken when it does not.
    vi.stubGlobal("reportError", undefined);
    const subscribers = new Subscribers<number>();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    subscribers.add(() => {
      throw new Error("no reportError here");
    });

    subscribers.emit(1);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("clears every subscriber at once", () => {
    const subscribers = new Subscribers<number>();
    const seen: number[] = [];
    subscribers.add((value) => seen.push(value));
    subscribers.clear();

    subscribers.emit(1);
    expect(seen).toEqual([]);
    expect(subscribers.size).toBe(0);
  });
});

describe("reportFailure", () => {
  it("prefers the runtime's own uncaught-error channel", () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const error = new Error("boom");

    reportFailure(error);
    expect(reportError).toHaveBeenCalledWith(error);
  });
});
