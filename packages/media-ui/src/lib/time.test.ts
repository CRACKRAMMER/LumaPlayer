import { describe, expect, it } from "vitest";

import { UNKNOWN_TIME } from "@luma/shared";

import { formatPositionLabel, formatTimeRangeLabel, formatTimelineTime } from "./time";

describe("formatTimelineTime", () => {
  it("renders elapsed time on its own", () => {
    expect(formatTimelineTime(65, 300, "elapsed")).toBe("1:05");
    expect(formatTimelineTime(0, 300, "elapsed")).toBe("0:00");
  });

  it("renders the duration on its own", () => {
    expect(formatTimelineTime(65, 300, "duration")).toBe("5:00");
  });

  it("renders remaining time as a negative number", () => {
    // Signed on purpose: an unsigned number beside an unsigned elapsed time
    // leaves the reader to work out which readout they are looking at.
    expect(formatTimelineTime(60, 300, "remaining")).toBe("-4:00");
    expect(formatTimelineTime(300, 300, "remaining")).toBe("-0:00");
  });

  it("does not run remaining time negative past the end", () => {
    // A reported position past the duration is normal at the end of a file.
    expect(formatTimelineTime(305, 300, "remaining")).toBe("-0:00");
  });

  it("forces hours on both sides once either needs them", () => {
    // The width is what matters: a readout that grows from `59:59` to `1:00:00`
    // moves every control laid out beside it.
    expect(formatTimelineTime(65, 3725)).toBe("00:01:05");
    expect(formatTimelineTime(3725, 3725)).toBe("01:02:05");
    expect(formatTimelineTime(3725, 3725, "duration")).toBe("01:02:05");
  });

  it("uses the shared placeholder when there is no duration to count down to", () => {
    // A live stream: `remainingTime` has no answer, and inventing one would put
    // a countdown on a broadcast with no end.
    expect(formatTimelineTime(120, Number.POSITIVE_INFINITY, "remaining")).toBe(UNKNOWN_TIME);
    expect(formatTimelineTime(120, Number.POSITIVE_INFINITY)).toBe("2:00");
  });

  it("defaults to elapsed", () => {
    expect(formatTimelineTime(65, 300)).toBe("1:05");
  });
});

describe("formatTimeRangeLabel", () => {
  it("pairs the two numbers for an accessible label", () => {
    expect(formatTimeRangeLabel(65, 300)).toBe("1:05 / 5:00");
  });

  it("keeps both sides the same width on a long file", () => {
    expect(formatTimeRangeLabel(65, 3725)).toBe("00:01:05 / 01:02:05");
  });
});

describe("formatPositionLabel", () => {
  it("formats one position, with hours only when there are hours", () => {
    // Unlike the pair in `formatTimelineTime`, a lone position has nothing to
    // line up with, so an hour segment appears when the position reaches one and
    // not before.
    expect(formatPositionLabel(65)).toBe("1:05");
    expect(formatPositionLabel(3725)).toBe("01:02:05");
  });
});
