import { describe, expect, it } from "vitest";
import {
  COMPLETION_THRESHOLD,
  bufferedAhead,
  clampToSeekable,
  isBuffered,
  isComplete,
  isSeekable,
  liveEdge,
  liveState,
  mergeTimeRanges,
  playbackProgress,
  rangeContaining,
  remainingTime,
  resumePosition,
  shouldResume,
  toTimeRanges,
  totalBuffered,
} from "./time";

/** A stand-in for the DOM `TimeRanges` object an element exposes. */
function timeRanges(pairs: readonly (readonly [number, number])[]): {
  length: number;
  start(index: number): number;
  end(index: number): number;
} {
  return {
    length: pairs.length,
    start: (index) => pairs[index]?.[0] ?? 0,
    end: (index) => pairs[index]?.[1] ?? 0,
  };
}

describe("toTimeRanges", () => {
  it("reads a TimeRanges object into plain data", () => {
    expect(
      toTimeRanges(
        timeRanges([
          [0, 10],
          [20, 30],
        ]),
      ),
    ).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
    ]);
  });

  it("returns nothing for a missing object", () => {
    expect(toTimeRanges(undefined)).toEqual([]);
    expect(toTimeRanges(null)).toEqual([]);
  });

  it("drops degenerate and non-finite ranges", () => {
    expect(
      toTimeRanges(
        timeRanges([
          [10, 10],
          [30, 20],
          [0, 5],
        ]),
      ),
    ).toEqual([{ start: 0, end: 5 }]);
  });

  it("stops rather than throwing when the object is detached", () => {
    // A `TimeRanges` from a torn-down element throws on every access.
    const detached = {
      length: 3,
      start: () => {
        throw new DOMException("detached");
      },
      end: () => 0,
    };

    expect(toTimeRanges(detached)).toEqual([]);
  });
});

describe("mergeTimeRanges", () => {
  it("coalesces ranges that merely touch", () => {
    // Two fetches each appended a range; without merging, the seek bar draws an
    // unbuffered sliver at the join and `isBuffered(10)` answers wrongly.
    expect(
      mergeTimeRanges([
        { start: 0, end: 10 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([{ start: 0, end: 20 }]);
  });

  it("coalesces overlapping ranges and keeps the furthest end", () => {
    expect(
      mergeTimeRanges([
        { start: 0, end: 15 },
        { start: 10, end: 20 },
      ]),
    ).toEqual([{ start: 0, end: 20 }]);
  });

  it("keeps genuinely separate ranges apart", () => {
    expect(
      mergeTimeRanges([
        { start: 0, end: 10 },
        { start: 20, end: 30 },
      ]),
    ).toHaveLength(2);
  });

  it("sorts before merging, so out-of-order input still coalesces", () => {
    expect(
      mergeTimeRanges([
        { start: 20, end: 30 },
        { start: 0, end: 10 },
      ]),
    ).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 30 },
    ]);
  });

  it("passes a single range through unchanged", () => {
    const single = [{ start: 5, end: 9 }];
    expect(mergeTimeRanges(single)).toBe(single);
  });
});

describe("buffered queries", () => {
  const buffered = mergeTimeRanges([
    { start: 0, end: 10 },
    { start: 20, end: 30 },
  ]);

  it("finds the containing range", () => {
    expect(rangeContaining(buffered, 5)?.end).toBe(10);
    expect(rangeContaining(buffered, 25)?.start).toBe(20);
  });

  it("treats range ends as exclusive and starts inclusive", () => {
    expect(isBuffered(buffered, 0)).toBe(true);
    expect(isBuffered(buffered, 10)).toBe(false);
    expect(isBuffered(buffered, 20)).toBe(true);
  });

  it("measures the buffer ahead of a position", () => {
    expect(bufferedAhead(buffered, 4)).toBe(6);
    expect(bufferedAhead(buffered, 15)).toBe(0);
  });

  it("sums the buffer across ranges", () => {
    expect(totalBuffered(buffered)).toBe(20);
    expect(totalBuffered([])).toBe(0);
  });
});

describe("seekability", () => {
  it("clamps into the seekable window at both ends", () => {
    const seekable = [{ start: 100, end: 200 }];

    expect(clampToSeekable(seekable, 50)).toBe(100);
    expect(clampToSeekable(seekable, 250)).toBe(200);
    expect(clampToSeekable(seekable, 150)).toBe(150);
  });

  it("snaps forward out of a hole rather than backward", () => {
    const seekable = [
      { start: 0, end: 10 },
      { start: 50, end: 60 },
    ];

    expect(clampToSeekable(seekable, 30)).toBe(50);
  });

  it("reports undefined when nothing is seekable", () => {
    // A live stream before its window opens. Returning 0 here would be a
    // visible jump to the start of the file.
    expect(clampToSeekable([], 10)).toBeUndefined();
    expect(isSeekable([])).toBe(false);
    expect(isSeekable([{ start: 0, end: 1 }])).toBe(true);
  });
});

describe("live state", () => {
  it("only treats an infinite duration as live", () => {
    expect(liveState(Number.POSITIVE_INFINITY, 10).isLive).toBe(true);
    // `NaN` is what `duration` reads before metadata loads; a LIVE badge during
    // loading would be a bug the user sees on every file.
    expect(liveState(Number.NaN, 10).isLive).toBe(false);
    expect(liveState(600, 10).isLive).toBe(false);
  });

  it("measures the distance behind the live edge", () => {
    // 20 s back, comfortably outside the 12 s edge tolerance.
    const state = liveState(Number.POSITIVE_INFINITY, 80, [{ start: 0, end: 100 }]);

    expect(state.offsetFromEdge).toBe(20);
    expect(state.atEdge).toBe(false);
  });

  it("counts as at the edge within the tolerance", () => {
    expect(liveState(Number.POSITIVE_INFINITY, 95, [{ start: 0, end: 100 }]).atEdge).toBe(true);
  });

  it("assumes the edge when nothing is seekable yet", () => {
    expect(liveState(Number.POSITIVE_INFINITY, 0, []).atEdge).toBe(true);
  });

  it("reads the live edge from the last seekable instant", () => {
    expect(
      liveEdge([
        { start: 0, end: 100 },
        { start: 100, end: 130 },
      ]),
    ).toBe(130);
    expect(liveEdge([])).toBeUndefined();
  });
});

describe("progress", () => {
  it("reports a fraction, clamped to 0–1", () => {
    expect(playbackProgress(200, 50)).toBe(0.25);
    expect(playbackProgress(200, 500)).toBe(1);
    expect(playbackProgress(200, -5)).toBe(0);
  });

  it("returns undefined when the duration is not knowable", () => {
    expect(playbackProgress(Number.POSITIVE_INFINITY, 10)).toBeUndefined();
    expect(playbackProgress(Number.NaN, 10)).toBeUndefined();
    expect(playbackProgress(0, 10)).toBeUndefined();
  });
});

describe("resume and completion", () => {
  it("does not offer to resume the first few seconds", () => {
    expect(shouldResume(600, 5)).toBe(false);
    expect(shouldResume(600, 60)).toBe(true);
  });

  it("does not offer to resume something already finished", () => {
    expect(shouldResume(600, 600 * COMPLETION_THRESHOLD)).toBe(false);
    // An `ended` file that sits at 94% because the container's duration is a
    // little long is still finished.
    expect(shouldResume(600, 564, true)).toBe(false);
  });

  it("treats an ended item as complete regardless of the clock", () => {
    expect(isComplete(600, 10, true)).toBe(true);
    expect(isComplete(600, 600 * COMPLETION_THRESHOLD)).toBe(true);
    expect(isComplete(600, 10)).toBe(false);
  });

  it("starts from a stored position when it is a real one", () => {
    expect(resumePosition(600, 120)).toBe(120);
  });

  it("ignores a stored position beyond the duration", () => {
    // The file was replaced with a shorter cut; starting at the stale position
    // would begin at the end.
    expect(resumePosition(600, 900)).toBe(0);
  });

  it("ignores a stored position at the very end or the very start", () => {
    expect(resumePosition(600, 598)).toBe(0);
    expect(resumePosition(600, 2)).toBe(0);
    expect(resumePosition(600, 0)).toBe(0);
    expect(resumePosition(600, undefined)).toBe(0);
  });

  it("ignores a stored position when the media already ended", () => {
    expect(resumePosition(600, 120, true)).toBe(0);
  });

  it("ignores a stored position when the duration is unknown", () => {
    expect(resumePosition(Number.POSITIVE_INFINITY, 120)).toBe(0);
    expect(resumePosition(Number.NaN, 120)).toBe(0);
  });
});

describe("remainingTime", () => {
  it("counts down and never goes negative", () => {
    expect(remainingTime(600, 100)).toBe(500);
    expect(remainingTime(600, 900)).toBe(0);
  });

  it("returns undefined without a duration", () => {
    expect(remainingTime(Number.POSITIVE_INFINITY, 10)).toBeUndefined();
    expect(remainingTime(0, 10)).toBeUndefined();
  });
});
