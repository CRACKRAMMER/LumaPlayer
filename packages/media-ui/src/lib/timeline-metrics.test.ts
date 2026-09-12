import { describe, expect, it } from "vitest";

import {
  clamp01,
  fractionFromPointer,
  rangeStyle,
  timelineFraction,
  timelinePosition,
  timelineStep,
  toPercent,
} from "./timeline-metrics";

describe("timelineFraction", () => {
  it("maps a position onto 0–1", () => {
    expect(timelineFraction(150, 300)).toBe(0.5);
    expect(timelineFraction(0, 300)).toBe(0);
    expect(timelineFraction(300, 300)).toBe(1);
  });

  it("clamps rather than overflowing", () => {
    // A reported position past the duration happens: the element's clock and the
    // container's duration disagree by a few milliseconds on every real file.
    expect(timelineFraction(310, 300)).toBe(1);
    expect(timelineFraction(-4, 300)).toBe(0);
  });

  it("has no answer for media with no duration", () => {
    expect(timelineFraction(10, Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(timelineFraction(10, 0)).toBeUndefined();
    expect(timelineFraction(10, -5)).toBeUndefined();
    expect(timelineFraction(10, Number.NaN)).toBeUndefined();
  });

  it("has no answer for a position that is not a number", () => {
    expect(timelineFraction(Number.NaN, 300)).toBeUndefined();
    expect(timelineFraction(Number.POSITIVE_INFINITY, 300)).toBeUndefined();
  });
});

describe("timelinePosition", () => {
  it("is the inverse of timelineFraction", () => {
    expect(timelinePosition(0.5, 300)).toBe(150);

    // A fraction is allowed to have no answer, so the round trip is only
    // meaningful once the fraction exists. The check is the premise of the test,
    // not a courtesy: `timelineFraction(42, 300)` is 0.14 and this asserts it.
    const fraction = timelineFraction(42, 300);
    if (fraction === undefined) throw new Error("expected a fraction for 42 of 300");
    expect(timelinePosition(fraction, 300)).toBeCloseTo(42, 10);
  });

  it("clamps the fraction and refuses a duration it cannot scale by", () => {
    expect(timelinePosition(4, 300)).toBe(300);
    expect(timelinePosition(-1, 300)).toBe(0);
    expect(timelinePosition(0.5, 0)).toBe(0);
    expect(timelinePosition(0.5, Number.POSITIVE_INFINITY)).toBe(0);
    expect(timelinePosition(Number.NaN, 300)).toBe(0);
  });
});

describe("clamp01", () => {
  it("clamps and refuses non-numbers", () => {
    expect(clamp01(0.4)).toBe(0.4);
    expect(clamp01(-3)).toBe(0);
    expect(clamp01(9)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("toPercent", () => {
  it("rounds to four decimals", () => {
    // The precision is the point: on a three-hour film, three decimals is about
    // a second of visible drift on a wide screen.
    expect(toPercent(0.5)).toBe("50%");
    expect(toPercent(0)).toBe("0%");
    expect(toPercent(1)).toBe("100%");
    expect(toPercent(1 / 3)).toBe("33.3333%");
  });

  it("clamps before formatting", () => {
    expect(toPercent(2)).toBe("100%");
    expect(toPercent(Number.NaN)).toBe("0%");
  });
});

describe("rangeStyle", () => {
  it("turns a span into offsets and a width", () => {
    expect(rangeStyle(30, 60, 300)).toEqual({ left: "10%", width: "10%" });
    expect(rangeStyle(0, 150, 300)).toEqual({ left: "0%", width: "50%" });
  });

  it("collapses a reversed or empty span rather than drawing a negative one", () => {
    expect(rangeStyle(60, 30, 300)).toEqual({ left: "0%", width: "0%" });
    expect(rangeStyle(30, 30, 300)).toEqual({ left: "0%", width: "0%" });
  });

  it("collapses when there is no duration to measure against", () => {
    expect(rangeStyle(10, 20, Number.POSITIVE_INFINITY)).toEqual({ left: "0%", width: "0%" });
    expect(rangeStyle(10, 20, 0)).toEqual({ left: "0%", width: "0%" });
  });

  it("always returns strings, so no caller has to handle a missing value", () => {
    const style = rangeStyle(Number.NaN, Number.NaN, 300);
    expect(typeof style.left).toBe("string");
    expect(typeof style.width).toBe("string");
  });
});

describe("fractionFromPointer", () => {
  const rect = { left: 100, width: 400 };

  it("measures the pointer inside the rectangle", () => {
    expect(fractionFromPointer(100, rect)).toBe(0);
    expect(fractionFromPointer(300, rect)).toBe(0.5);
    expect(fractionFromPointer(500, rect)).toBe(1);
  });

  it("treats a pointer past the edges as aiming at the ends", () => {
    expect(fractionFromPointer(80, rect)).toBe(0);
    expect(fractionFromPointer(700, rect)).toBe(1);
  });

  it("has no answer for an element with no width", () => {
    // This is not hypothetical: jsdom reports every element as 0×0, and a
    // division by it would put `NaN` into the state as a seek target.
    expect(fractionFromPointer(300, { left: 0, width: 0 })).toBeUndefined();
    expect(fractionFromPointer(300, { left: 0, width: -10 })).toBeUndefined();
  });

  it("has no answer for a pointer that is not a number", () => {
    expect(fractionFromPointer(Number.NaN, rect)).toBeUndefined();
  });
});

describe("timelineStep", () => {
  it("scales the keyboard's granularity by duration", () => {
    expect(timelineStep(30)).toBe(0.1);
    expect(timelineStep(60)).toBe(0.1);
    expect(timelineStep(300)).toBe(0.5);
    expect(timelineStep(600)).toBe(0.5);
    expect(timelineStep(1800)).toBe(1);
    expect(timelineStep(3600)).toBe(1);
    expect(timelineStep(7200)).toBe(5);
  });

  it("still answers for media whose duration is not known", () => {
    // A live stream and a loading source both reach the scrubber with a
    // placeholder span; a `NaN` here would reach Radix as a step.
    expect(timelineStep(0)).toBe(0.1);
    expect(timelineStep(Number.POSITIVE_INFINITY)).toBe(0.1);
    expect(timelineStep(Number.NaN)).toBe(0.1);
  });
});
