import { describe, expect, it } from "vitest";

import { MediaError, memorySource } from "@luma/media-core";
import type { PlaybackState } from "@luma/player-core";

import {
  NO_SCRUB,
  SEEK_SETTLE_TOLERANCE_SECONDS,
  commitPosition,
  displayedPosition,
  isActive,
  isScrubbing,
  isSettling,
  previewPosition,
  settleScrub,
  type TimelineScrub,
} from "./scrub";

/**
 * The states are written out rather than driven through the machine, because
 * this module's whole job is to answer *given* a state. `PlaybackState` is a
 * discriminated union the compiler checks, so a literal that stopped matching
 * the machine would be a type error rather than a test that quietly kept
 * passing.
 */
const source = memorySource(new Uint8Array([0]), {
  origin: "picker",
  displayName: "fixture.mp4",
});

const playing = (position: number, duration = 300): PlaybackState => ({
  status: "playing",
  duration,
  position,
});
const seeking = (position: number, target: number, duration = 300): PlaybackState => ({
  status: "seeking",
  duration,
  position,
  target,
  resumeTo: "playing",
});

describe("previewPosition", () => {
  it("keeps a finite position", () => {
    expect(previewPosition(42)).toEqual({ kind: "preview", position: 42 });
  });

  it("refuses a position that is not a number", () => {
    // `NaN` reaching the state as a seek target is the failure mode this
    // prevents; see the note on `fractionFromPointer`.
    expect(previewPosition(Number.NaN)).toBe(NO_SCRUB);
    expect(previewPosition(Number.POSITIVE_INFINITY)).toBe(NO_SCRUB);
  });

  it("replaces a drag with a newer drag", () => {
    const dragging: TimelineScrub = { kind: "preview", position: 10 };
    expect(previewPosition(20, dragging)).toEqual({ kind: "preview", position: 20 });
  });

  it("does not overwrite a latch it is the same value as", () => {
    // One arrow press, as Radix delivers it: commit first, change second. Taking
    // the second one would leave the handle held by a drag that already ended.
    const latch = commitPosition(47, 42);
    expect(previewPosition(47, latch)).toBe(latch);
  });

  it("does overwrite a latch it disagrees with", () => {
    // A user who has taken hold of the handle again and moved it: the seek that
    // is still settling is no longer where they are pointing.
    const latch = commitPosition(47, 42);
    expect(previewPosition(80, latch)).toEqual({ kind: "preview", position: 80 });
  });
});

describe("commitPosition", () => {
  it("records where the seek was asked for and where it was asked from", () => {
    expect(commitPosition(120, 42)).toEqual({ kind: "settling", position: 120, origin: 42 });
  });

  it("refuses to latch on a position that is not a number", () => {
    expect(commitPosition(Number.NaN, 42)).toBe(NO_SCRUB);
  });

  it("falls back to the target when the origin is not a number", () => {
    // The origin is only used to compare against the engine's report. With no
    // usable origin, `position` is the honest substitute: the hold condition
    // then asks "is the engine still at the target", which releases on the first
    // confirmation rather than holding forever.
    expect(commitPosition(120, Number.NaN)).toEqual({
      kind: "settling",
      position: 120,
      origin: 120,
    });
  });
});

describe("predicates", () => {
  const preview: TimelineScrub = { kind: "preview", position: 10 };
  const settling: TimelineScrub = { kind: "settling", position: 120, origin: 42 };

  it("separates a drag from a seek in flight", () => {
    expect(isScrubbing(preview)).toBe(true);
    expect(isScrubbing(settling)).toBe(false);
    expect(isScrubbing(NO_SCRUB)).toBe(false);

    expect(isSettling(settling)).toBe(true);
    expect(isSettling(preview)).toBe(false);
    expect(isSettling(NO_SCRUB)).toBe(false);
  });

  it("counts both as active, because both hold the handle", () => {
    expect(isActive(preview)).toBe(true);
    expect(isActive(settling)).toBe(true);
    expect(isActive(NO_SCRUB)).toBe(false);
  });
});

describe("displayedPosition", () => {
  it("draws the player's own position when nothing is happening", () => {
    expect(displayedPosition(playing(42), NO_SCRUB)).toBe(42);
  });

  it("draws the drag while the user is dragging", () => {
    // The player is still playing underneath and `time-update` keeps firing; the
    // handle belongs to the finger, not to the engine.
    expect(displayedPosition(playing(42), { kind: "preview", position: 200 })).toBe(200);
  });

  it("draws the seek's target while the seek is in flight", () => {
    // The state machine holds `position` at where the seek started, on purpose.
    // Drawing it is the snap this whole module exists to prevent.
    expect(displayedPosition(seeking(42, 120), NO_SCRUB)).toBe(120);
  });

  it("holds the released position through the window before the engine acts", () => {
    // The engine has been told and has not moved the machine yet: the state
    // still reads "playing at 42". Drawing 42 here is the handle jumping
    // backwards under the user's hand.
    const latch = commitPosition(120, 42);
    expect(displayedPosition(playing(42), latch)).toBe(120);
  });

  it("outranks an in-flight seek with a fresh drag", () => {
    // A user who grabs the handle again while a seek is landing is telling the
    // player where they want to be; the older seek's target is stale.
    const drag: TimelineScrub = { kind: "preview", position: 250 };
    expect(displayedPosition(seeking(42, 120), drag)).toBe(250);
  });

  it("has nothing to draw for a state with no position", () => {
    expect(displayedPosition({ status: "idle" }, NO_SCRUB)).toBe(0);
    expect(displayedPosition({ status: "loading", source, position: 0 }, NO_SCRUB)).toBe(0);
    expect(
      displayedPosition(
        {
          status: "error",
          error: new MediaError("network", "The stream stopped."),
          retryable: true,
        },
        NO_SCRUB,
      ),
    ).toBe(0);
  });

  it("still draws a held position when the source went away underneath it", () => {
    // `settleScrub` releases the latch for these states, so this is the frame
    // before that reconciliation — and drawing zero there would be a visible
    // jump for a frame that the next render undoes.
    expect(
      displayedPosition({ status: "idle" }, { kind: "settling", position: 120, origin: 42 }),
    ).toBe(120);
  });
});

describe("settleScrub", () => {
  it("leaves a drag alone", () => {
    // A preview survives state changes deliberately: the user is still holding
    // the handle while the player plays on underneath it.
    const preview: TimelineScrub = { kind: "preview", position: 200 };
    expect(settleScrub(preview, playing(42))).toBe(preview);
    expect(settleScrub(preview, playing(43))).toBe(preview);
  });

  it("leaves an idle latch alone", () => {
    expect(settleScrub(NO_SCRUB, playing(42))).toBe(NO_SCRUB);
  });

  it("holds while the seek is in flight", () => {
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, seeking(42, 120))).toBe(latch);
  });

  it("releases once the player reports the position that was asked for", () => {
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, playing(120))).toBe(NO_SCRUB);
  });

  it("releases when the player lands near it, not only exactly on it", () => {
    // A browser lands a seek on a keyframe. A tolerance of zero would mean every
    // seek "arrived somewhere else" and the latch would never let go.
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, playing(120.4))).toBe(NO_SCRUB);
    expect(settleScrub(latch, playing(119.6))).toBe(NO_SCRUB);
  });

  it("holds right up to the tolerance and releases just past it", () => {
    // The boundary that decides whether a slow-to-answer engine keeps the latch.
    // The release point is measured against the *origin*, because that is the
    // question "has the player moved at all yet".
    const latch = commitPosition(120, 42);
    const tolerance = SEEK_SETTLE_TOLERANCE_SECONDS;
    expect(settleScrub(latch, playing(42 + tolerance))).toBe(latch);
    expect(settleScrub(latch, playing(42 - tolerance))).toBe(latch);
    expect(settleScrub(latch, playing(42 + tolerance + 0.001))).toBe(NO_SCRUB);
  });

  it("holds while the player is still reporting where the seek started", () => {
    // The deferred window: `element.currentTime` has been assigned and the
    // element has not answered yet.
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, playing(42))).toBe(latch);
    expect(settleScrub(latch, playing(42.4))).toBe(latch);
    expect(settleScrub(latch, playing(41.6))).toBe(latch);
  });

  it("lets go when the player went somewhere else entirely", () => {
    // A refused seek looks like this: the position moved on because playback
    // continued, and it is neither the origin nor the target. The engine's
    // report is the truth, and holding the user's number would be the handle
    // arguing with the player.
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, playing(60))).toBe(NO_SCRUB);
  });

  it("lets go when the media ran to its end mid-seek", () => {
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, { status: "ended", duration: 300, position: 300 })).toBe(NO_SCRUB);
  });

  it("drops the latch when the source was replaced or failed", () => {
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, { status: "idle" })).toBe(NO_SCRUB);
    expect(settleScrub(latch, { status: "loading", source, position: 0 })).toBe(NO_SCRUB);
    expect(
      settleScrub(latch, {
        status: "error",
        error: new MediaError("decode", "This file's video codec is not supported."),
        retryable: false,
      }),
    ).toBe(NO_SCRUB);
  });

  it("keeps holding through a stall that interrupted the seek", () => {
    // `buffering` carries the position the seek started from, like `playing`
    // does, so the same rule applies: hold, because the engine has not moved.
    const latch = commitPosition(120, 42);
    expect(
      settleScrub(latch, { status: "buffering", duration: 300, position: 42, resumeTo: "playing" }),
    ).toBe(latch);
  });

  it("returns the identical object while it holds", () => {
    // Identity matters: `useTimelineScrub` reconciles during render and calls
    // `setState` only when the result is a different object, so a `settleScrub`
    // that rebuilt an equal latch would re-render on every `timeupdate`.
    const latch = commitPosition(120, 42);
    expect(settleScrub(latch, playing(42))).toBe(latch);
  });
});

/**
 * The bug this module exists to prevent, as one sequence.
 *
 * A handle that snaps back is not one wrong render — it is a specific ordering
 * of state reports, and it is worth asserting the whole sequence rather than
 * each rule in isolation.
 */
describe("a seek in flight does not drag the handle backwards", () => {
  it("never draws a position below the one that was released", () => {
    const released = 120;
    const duration = 300;
    const draw = (state: PlaybackState, scrub: TimelineScrub): number =>
      displayedPosition(state, settleScrub(scrub, state));

    let scrub: TimelineScrub = previewPosition(released);
    const drawn: number[] = [];

    // 1. The drag itself, with playback continuing underneath.
    drawn.push(draw(playing(42, duration), scrub));

    // 2. The release. The engine has been told and has not answered.
    scrub = commitPosition(released, 42);
    drawn.push(draw(playing(42, duration), scrub));
    drawn.push(draw(playing(42.2, duration), scrub));

    // 3. The element reports and the machine enters `seeking` — holding the
    //    position the seek started from, as it is designed to.
    scrub = settleScrub(scrub, seeking(42, released, duration));
    drawn.push(draw(seeking(42, released, duration), scrub));

    // 4. It lands, and the machine reports the landed position.
    scrub = settleScrub(scrub, playing(released, duration));
    drawn.push(draw(playing(released, duration), scrub));

    // 5. Playback carries on from there.
    drawn.push(draw(playing(released + 1, duration), scrub));

    for (const position of drawn) {
      expect(position).toBeGreaterThanOrEqual(released);
    }
    expect(drawn).toEqual([released, released, released, released, released, released + 1]);
  });
});
