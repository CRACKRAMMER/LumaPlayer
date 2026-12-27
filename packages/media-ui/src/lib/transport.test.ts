import { describe, expect, it } from "vitest";

import { MediaError, memorySource } from "@luma/media-core";
import {
  EMPTY_QUEUE,
  PLAYBACK_STATUSES,
  createQueue,
  type PlaybackState,
  type PlaybackStatus,
} from "@luma/player-core";

import {
  canAdvance,
  canRetreat,
  canStop,
  canTogglePlay,
  isBusy,
  isErrorRetryable,
  isPlayIntent,
  playbackError,
} from "./transport";

const source = memorySource(new Uint8Array([0]), { origin: "picker", displayName: "a.mp4" });
const other = memorySource(new Uint8Array([1]), { origin: "picker", displayName: "b.mp4" });

const recoverable = new MediaError("network", "The stream stopped responding.", { retryable: true });
const permanent = new MediaError("decode", "This file's video codec is not supported.");

/**
 * One of each of the nine states.
 *
 * Written as literals rather than reached by driving the machine: the question
 * these tests ask is "given this state, what does the transport say", and a
 * fixture that had to *arrive* at `error` would be testing the machine instead.
 * The union is checked by the compiler, so a literal that stopped matching the
 * machine is a type error rather than a test that keeps passing.
 */
const STATES: Readonly<Record<PlaybackStatus, PlaybackState>> = {
  idle: { status: "idle" },
  loading: { status: "loading", source, position: 0 },
  ready: { status: "ready", duration: 300, position: 0 },
  playing: { status: "playing", duration: 300, position: 42 },
  paused: { status: "paused", duration: 300, position: 42 },
  buffering: { status: "buffering", duration: 300, position: 42, resumeTo: "playing" },
  seeking: { status: "seeking", duration: 300, position: 42, target: 120, resumeTo: "playing" },
  ended: { status: "ended", duration: 300, position: 300 },
  error: { status: "error", error: recoverable, retryable: true, source },
};

/** Which statuses a predicate answers `true` for, in the brief's order. */
function truthyFor(predicate: (state: PlaybackState) => boolean): PlaybackStatus[] {
  return PLAYBACK_STATUSES.filter((status) => predicate(STATES[status]));
}

describe("the fixture covers the machine", () => {
  it("has exactly one state per status", () => {
    expect(Object.keys(STATES)).toHaveLength(9);
    expect(new Set(PLAYBACK_STATUSES).size).toBe(9);
    for (const status of PLAYBACK_STATUSES) expect(STATES[status].status).toBe(status);
  });
});

describe("isPlayIntent", () => {
  it("means 'the player is or is about to be playing'", () => {
    // The states where the play button has become a pause button: playing, and
    // transient states (`buffering`, `seeking`) whose `resumeTo` is `playing`.
    expect(truthyFor(isPlayIntent)).toEqual(["playing", "buffering", "seeking"]);
    expect(
      isPlayIntent({ status: "seeking", duration: 300, position: 42, target: 120, resumeTo: "paused" }),
    ).toBe(false);
    expect(
      isPlayIntent({ status: "buffering", duration: 300, position: 42, resumeTo: "paused" }),
    ).toBe(false);
  });
});

describe("canTogglePlay", () => {
  it("is false only where there is no media to start or stop", () => {
    expect(truthyFor(canTogglePlay)).toEqual([
      "ready",
      "playing",
      "paused",
      "buffering",
      "seeking",
      "ended",
    ]);
  });

  it("is never true in a state where the button would be disabled", () => {
    // The pause icon must not appear on a button that cannot be pressed. The one
    // state where the two almost come apart is `buffering`, and there the icon
    // is right to say "pause": the user can press it, and that is what stops a
    // stalled stream from resuming.
    for (const status of PLAYBACK_STATUSES) {
      const state = STATES[status];
      if (isPlayIntent(state)) expect(canTogglePlay(state)).toBe(true);
    }
  });
});

describe("canStop", () => {
  it("is the same rule as canTogglePlay, for the same reason", () => {
    expect(truthyFor(canStop)).toEqual(truthyFor(canTogglePlay));
  });
});

describe("isBusy", () => {
  it("is true for the three states where a spinner is honest", () => {
    // `seeking` is one of them: a seek into an unbuffered region is a visible
    // wait, and the state machine keeps it out of `buffering` precisely so the
    // timeline can go on showing the target.
    expect(truthyFor(isBusy)).toEqual(["loading", "buffering", "seeking"]);
  });
});

describe("playbackError", () => {
  it("surfaces the error only in the error state", () => {
    expect(truthyFor((state) => playbackError(state) !== undefined)).toEqual(["error"]);
    expect(playbackError(STATES.error)).toBe(recoverable);
    expect(playbackError(STATES.playing)).toBeUndefined();
  });
});

describe("isErrorRetryable", () => {
  it("follows the error's own retryable flag", () => {
    expect(isErrorRetryable(STATES.error)).toBe(true);
    expect(
      isErrorRetryable({ status: "error", error: permanent, retryable: false, source }),
    ).toBe(false);
  });

  it("is false in every state that is not an error", () => {
    expect(truthyFor(isErrorRetryable)).toEqual(["error"]);
  });
});

describe("canRetreat", () => {
  it("is true whenever anything is loaded", () => {
    // `previous` rewinds rather than doing nothing when there is no queue, so
    // the only state where it is pointless is the one with no media.
    expect(truthyFor(canRetreat)).toEqual([
      "ready",
      "playing",
      "paused",
      "buffering",
      "seeking",
      "ended",
    ]);
  });
});

describe("canAdvance", () => {
  const entries = [
    { id: "a", source },
    { id: "b", source: other },
  ];

  it("is false with nothing queued", () => {
    expect(canAdvance(EMPTY_QUEUE)).toBe(false);
  });

  it("is true with something after the current entry", () => {
    expect(canAdvance(createQueue(entries))).toBe(true);
  });

  it("defers to the queue's own rules", () => {
    // Not "is this the last entry" — that would be a second implementation of
    // repeat-all, and it would disagree with `next` the first time the mode
    // changed. Repeat-one is deliberately *not* an exception here: it repeats a
    // track when it ends on its own, which is not what the user's Next button
    // means, and `controller.next()` refuses at the end in that mode too.
    const atEnd = createQueue(entries, { startAtId: "b" });
    expect(canAdvance(atEnd)).toBe(false);
    expect(canAdvance({ ...atEnd, repeat: "all" })).toBe(true);
    expect(canAdvance({ ...atEnd, repeat: "one" })).toBe(false);
  });
});
