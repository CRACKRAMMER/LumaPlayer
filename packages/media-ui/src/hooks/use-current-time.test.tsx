/*
 * The playhead hook's two claims, both of which are about what it does *not* do.
 *
 * § 70 is about not re-rendering the world at display rate, and this hook is the
 * one place in the package that legitimately re-renders per frame. So the tests
 * that matter are the boundaries: it reads the position once on mount, it moves
 * on clock changes, and it ignores unrelated events including `state-changed`,
 * which fires on every `timeupdate` and which a naive implementation would
 * subscribe to and then re-render on anyway.
 *
 * ## The test double
 *
 * `PlayerController` is a large class and the hook touches two members of it.
 * The stub below implements exactly those two and is cast to the controller type
 * at the boundary, because building a real controller means an engine and a
 * media element, and jsdom has neither (`scripts/test-setup.ts` stubs
 * `HTMLMediaElement` down to properties that never fire events). The cast is
 * confined to the `fakeController` factory and commented there; nothing in the
 * assertions depends on the controller behaving like a controller — the events
 * are emitted by the test, so what is verified is the hook's subscription, not
 * the player's event fan-out. That fan-out is `player-core`'s to test, and it
 * has 448 tests of its own.
 */

import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";

import { useCurrentTime } from "./use-current-time";

import type { PlayerController } from "@luma/player-core";

/** A tiny emitter, with only the two methods the hook calls. */
function fakeController(position: number) {
  const listeners = new Map<string, Set<(...args: never[]) => void>>();
  let state = { status: "playing" as const, position, duration: 600, live: false };

  const controller = {
    getState: () => state,
    on: (event: string, listener: (...args: never[]) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
  } as unknown as PlayerController;

  return {
    controller,
    /** Move the playhead and announce it the way the engine does. */
    advanceTo: (next: number) => {
      state = { ...state, position: next };
      for (const listener of listeners.get("time-update") ?? []) {
        (listener as unknown as (payload: { position: number; duration: number }) => void)({
          position: next,
          duration: 600,
        });
      }
    },
    seekTo: (next: number) => {
      state = { ...state, position: next };
      for (const listener of listeners.get("seeked") ?? []) listener();
    },
    /** Announce something that is not a playhead move. */
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) {
        (listener as unknown as (payload: unknown) => void)({});
      }
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
  };
}

/*
 * A committed-render counter, read from the module because jsdom cannot count
 * React renders and how many there were is the whole question here.
 *
 * Two details are load-bearing.
 *
 * **It counts in this component, not in a wrapper.** A `useState` update from a
 * hook re-renders the component that called the hook and not its parent, so a
 * counter kept in a wrapper would sit still while the component underneath it
 * re-rendered sixty times a second — and every test below would pass for the
 * wrong reason. The first version of this file did exactly that.
 *
 * **It counts in an effect, not in the render body.** Reassigning a module
 * variable during render is a side effect in a function React may call twice or
 * throw away, and the repository's lint rules reject it — correctly, since a
 * discarded render would still have been counted. An effect runs once per
 * *committed* render, which is what "did this repaint" actually means: React's
 * eager bail-out means a `setState` with an unchanged value schedules no render
 * and commits nothing, so the count does not move.
 */
let commits = 0;

function Probe({ controller }: { readonly controller: PlayerController | undefined }) {
  const time = useCurrentTime(controller);
  useEffect(() => {
    commits += 1;
  });
  return <span data-slot="probe">{time.toFixed(2)}</span>;
}

describe("useCurrentTime", () => {
  it("reads the position the controller is already at, without waiting for an event", () => {
    // Subscribing and waiting would show 0:00 for a player that has been
    // playing for ten minutes — visible as a subtitle that does not appear
    // until the next timeupdate, which is 250ms of missing dialogue.
    commits = 0;
    const fake = fakeController(42.5);
    render(<Probe controller={fake.controller} />);

    expect(screen.getByText("42.50")).toBeTruthy();
  });

  it("moves on a time update", () => {
    const fake = fakeController(1);
    render(<Probe controller={fake.controller} />);

    // Wrapped in `act`: the emission is a React state update from outside
    // React's own event system, and without this the assertion runs before the
    // render it caused has been flushed.
    act(() => fake.advanceTo(2.5));
    expect(screen.getByText("2.50")).toBeTruthy();
  });

  it("syncs a paused seek even without a following time update", () => {
    const fake = fakeController(0);
    const { unmount } = render(<Probe controller={fake.controller} />);
    act(() => fake.seekTo(1.25));
    expect(screen.getByText("1.25")).toBeTruthy();
    unmount();
    expect(fake.listenerCount("seeked")).toBe(0);
  });

  it("ignores events unrelated to clock position", () => {
    /*
     * The load-bearing test. `state-changed` fires on every `timeupdate`
     * because the state machine allocates a new state object for a moved
     * position, so a hook that subscribed to it would re-render at display rate
     * while believing it only re-rendered on transitions. The subscription list
     * is asserted directly as well as behaviourally: the count shows that the
     * hook was not merely resilient, it was never woken.
     */
    const fake = fakeController(5);
    render(<Probe controller={fake.controller} />);

    expect(fake.listenerCount("time-update")).toBe(1);
    expect(fake.listenerCount("state-changed")).toBe(0);
    expect(fake.listenerCount("progress")).toBe(0);

    const before = commits;
    act(() => {
      fake.emit("state-changed");
      fake.emit("progress");
      fake.emit("duration-changed");
    });
    expect(commits).toBe(before);
  });

  it("does not render when a time update repeats the position it already has", () => {
    const fake = fakeController(7);
    render(<Probe controller={fake.controller} />);

    const before = commits;
    act(() => fake.advanceTo(7));
    expect(commits).toBe(before);

    act(() => fake.advanceTo(7.5));
    expect(commits).toBe(before + 1);
  });

  it("returns zero and subscribes to nothing when there is no controller", () => {
    commits = 0;
    render(<Probe controller={undefined} />);

    // A player that has not mounted yet. Zero is the position of nothing
    // loaded, and it is a number `formatClock` can print rather than a
    // `undefined` every caller would have to guard.
    expect(screen.getByText("0.00")).toBeTruthy();
  });
});
