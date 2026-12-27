/**
 * The scrubbing contract, driven through a real controller.
 *
 * The unit tests for the policy itself are in `src/lib/scrub.test.ts`. What is
 * only testable here is the part that is not pure: *when* a seek is issued, and
 * whether the latch survives the renders between the release and the player's
 * confirmation.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createTestPlayer, openMedia, TEST_DURATION } from "../testing/harness";
import { useTimelineScrub } from "./use-timeline-scrub";

describe("useTimelineScrub", () => {
  it("starts at the player's own position with nothing latched", async () => {
    const player = createTestPlayer();
    await openMedia(player);
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    expect(result.current.position).toBe(0);
    expect(result.current.scrubbing).toBe(false);
    expect(result.current.settling).toBe(false);
    expect(result.current.active).toBe(false);
  });

  it("never seeks while the handle is being dragged", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      // A drag: dozens of values, and not one of them is a seek. This is the
      // whole reason the design system's slider separates change from commit.
      for (const position of [10, 40, 90, 120, 150]) result.current.preview(position);
    });

    expect(player.engine.seeks).toEqual([]);
    expect(result.current.position).toBe(150);
    expect(result.current.scrubbing).toBe(true);
    expect(result.current.settling).toBe(false);
  });

  it("holds the dragged position while the player keeps playing underneath", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      result.current.preview(200);
    });
    act(() => {
      // The engine's own clock is still where it was, and its reports must not
      // drag the handle back to it.
      player.engine.tick(3);
      player.engine.tick(4);
    });

    expect(result.current.position).toBe(200);
  });

  it("seeks exactly once when the interaction ends", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      result.current.preview(120);
      result.current.preview(150);
      result.current.commit(150);
    });

    expect(player.engine.seeks).toEqual([150]);
    expect(result.current.position).toBe(150);
  });

  it("keeps the handle at the released position until the player confirms it", async () => {
    // The engine is in deferred mode: `seek` records the target and the machine
    // stays where it was, which is the window every real engine has between
    // assigning `currentTime` and the element's `seeking` event.
    const player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      player.engine.tick(42);
    });
    expect(result.current.position).toBe(42);

    act(() => {
      result.current.commit(120);
    });

    // The engine has been told; nothing has moved yet.
    expect(player.engine.seeks).toEqual([120]);
    expect(player.controller.getState().status).toBe("playing");
    expect(result.current.position).toBe(120);
    expect(result.current.settling).toBe(true);

    // A late `time-update` from before the seek is the classic snap-back: the
    // element reports 42.2 and a timeline that trusted it would jump backwards.
    act(() => {
      player.engine.tick(42.2);
    });
    expect(result.current.position).toBe(120);

    // The element reports, and the machine enters `seeking`.
    act(() => {
      player.engine.beginSeek();
    });
    expect(player.controller.getState().status).toBe("seeking");
    expect(result.current.position).toBe(120);

    // It lands.
    act(() => {
      player.engine.finishSeek();
    });
    expect(result.current.position).toBe(120);
    expect(result.current.settling).toBe(false);

    // And from here the player's own position drives the handle again.
    act(() => {
      player.engine.tick(121);
    });
    expect(result.current.position).toBe(121);
  });

  it("releases the latch when the player goes somewhere the seek did not ask for", async () => {
    // A refused seek, or a seek that landed somewhere else entirely. Holding the
    // user's number from here would be the handle arguing with the player.
    const player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      player.engine.tick(42);
    });
    act(() => {
      result.current.commit(120);
    });
    expect(result.current.position).toBe(120);

    act(() => {
      player.engine.tick(60);
    });

    expect(result.current.settling).toBe(false);
    expect(result.current.position).toBe(60);
  });

  it("drops the latch when the player stops existing", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      result.current.commit(120);
    });
    act(() => {
      player.engine.stop();
    });

    expect(result.current.settling).toBe(false);
    expect(result.current.position).toBe(0);
  });

  it("returns to the player's position when the interaction is cancelled", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      player.engine.tick(42);
    });
    act(() => {
      result.current.preview(200);
    });
    expect(result.current.position).toBe(200);

    act(() => {
      result.current.cancel();
    });

    expect(result.current.position).toBe(42);
    expect(result.current.active).toBe(false);
    expect(player.engine.seeks).toEqual([]);
  });

  it("refuses to seek media that cannot be seeked", async () => {
    // A live stream. The timeline does not draw a handle for it, so this is the
    // second line of defence: a caller driving the hook directly must not put a
    // rejection in the log for a control the user was never offered.
    const player = createTestPlayer();
    await openMedia(player, { duration: Number.POSITIVE_INFINITY, autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    expect(result.current.state.status).toBe("playing");

    act(() => {
      result.current.commit(120);
    });

    expect(player.engine.seeks).toEqual([]);
    expect(result.current.active).toBe(false);
  });

  it("reads the origin from the controller at the moment of the seek", async () => {
    // The origin is what distinguishes "the engine has not acted yet" from "the
    // engine went somewhere else", so it has to be where the player actually was
    // when the seek was asked for — not where it was on some earlier render.
    const player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    // The position moves after the last render the hook saw, which is what a
    // `time-update` landing between a render and a click looks like.
    act(() => {
      player.engine.tick(90);
    });
    act(() => {
      player.engine.tick(91);
    });

    act(() => {
      result.current.commit(200);
    });

    // The latch is settled against the player's report at the origin, so a
    // report of 91 — the position the seek was issued from — holds rather than
    // releasing to the old position.
    act(() => {
      player.engine.tick(91);
    });
    expect(result.current.position).toBe(200);

    act(() => {
      player.engine.beginSeek();
      player.engine.finishSeek();
    });
    expect(result.current.position).toBe(200);
    expect(result.current.settling).toBe(false);
  });

  it("does not re-latch on renders that changed nothing", async () => {
    // `settleScrub` is called during render, and it returns the identical object
    // while it holds. If it did not, this hook would call `setState` on every
    // `state-changed` and turn the latch into a render loop.
    const player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      result.current.commit(TEST_DURATION / 2);
    });
    const latch = result.current.scrub;

    act(() => {
      // Three reports, each within the tolerance of the origin, so the latch
      // holds for all three and the hook re-renders for all three.
      player.engine.tick(0.1);
      player.engine.tick(0.2);
      player.engine.tick(0.3);
    });

    // The state moved — the render really did run — and the latch is the same
    // object it was. The `in` check is the honest narrowing: a loaded state
    // carries a clock whatever else it is doing, and this test does not care
    // which of them the deferred seek left the player in.
    const state = result.current.state;
    if (!("position" in state)) throw new Error(`expected a position, got ${state.status}`);
    expect(state.position).toBeCloseTo(0.3, 10);
    expect(result.current.scrub).toBe(latch);
    expect(result.current.position).toBe(TEST_DURATION / 2);
  });

  it("releases settling immediately on seeked even for short paused scrubs or keyframe snaps", async () => {
    const player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: false });
    const { result } = renderHook(() => useTimelineScrub(player.controller));

    act(() => {
      player.engine.tick(40);
    });
    // Scrub to 42s while paused; the video snaps back to an earlier keyframe at
    // 40.1s (within 0.5s of origin, >0.5s from target). Without listening to
    // `seeked`, `settleScrub` would mistake 40.1s for "engine hasn't acted yet"
    // and stay stuck in `settling` forever.
    act(() => {
      result.current.commit(42);
    });
    expect(result.current.settling).toBe(true);

    act(() => {
      player.engine.beginSeek();
      player.engine.finishSeek(40.1);
    });

    expect(result.current.settling).toBe(false);
    expect(result.current.active).toBe(false);
    expect(result.current.position).toBeCloseTo(40.1, 5);
  });
});
