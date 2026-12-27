import { describe, expect, it } from "vitest";

import type { Cue } from "./cue";
import { createCue } from "./cue";
import type { CueTimelineChange } from "./timeline";
import { CueTimeline, DualSubtitleTimeline } from "./timeline";

function cue(start: number, end: number, index: number, text = `cue ${index}`): Cue {
  return createCue({ start, end, rawText: text, index, idPrefix: "t" });
}

/** `count` cues covering `[i, i + length)` one second apart. */
function cueSeries(count: number, length = 1): Cue[] {
  return Array.from({ length: count }, (_unused, index) => cue(index, index + length, index));
}

/** Let the coalescing microtask run. */
async function flush(): Promise<void> {
  await Promise.resolve();
}

describe("CueTimeline", () => {
  it("finds the active cue on a large sparse file", () => {
    const timeline = new CueTimeline(cueSeries(5000));

    expect(timeline.cueCount).toBe(5000);
    expect(timeline.duration).toBe(5000);
    expect(timeline.at(0)[0]?.index).toBe(0);
    expect(timeline.at(1.5)[0]?.index).toBe(1);
    expect(timeline.at(2500.5)[0]?.index).toBe(2500);
    expect(timeline.at(4999.5)[0]?.index).toBe(4999);
  });

  it("treats the end of a cue as exclusive", () => {
    const timeline = new CueTimeline(cueSeries(3));

    // The cue that ends at 1 is gone at 1, so consecutive cues never both show.
    expect(timeline.at(1).map((entry) => entry.index)).toEqual([1]);
    expect(timeline.at(0.999)[0]?.index).toBe(0);
    expect(timeline.at(2)[0]?.index).toBe(2);
  });

  it("answers with nothing outside the file, including at the boundaries", () => {
    const timeline = new CueTimeline(cueSeries(5000));

    expect(timeline.at(-0.001)).toEqual([]);
    expect(timeline.at(-1000)).toEqual([]);
    expect(timeline.at(5000)).toEqual([]);
    expect(timeline.at(Number.NaN)).toEqual([]);
    expect(timeline.at(Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it("handles a single cue, and an empty file", () => {
    expect(new CueTimeline([cue(1, 2, 0)]).at(1.5)).toHaveLength(1);
    expect(new CueTimeline([cue(1, 2, 0)]).at(2)).toEqual([]);
    expect(new CueTimeline([]).at(0)).toEqual([]);
    expect(new CueTimeline([]).duration).toBe(0);
    expect(new CueTimeline([]).cueCount).toBe(0);
  });

  it("returns every cue that is open at once, in document order", () => {
    const cues = [
      cue(0, 10, 0, "sign"),
      cue(5, 6, 1, "translation"),
      cue(5.5, 9, 2, "speaker two"),
    ];
    const timeline = new CueTimeline(cues);

    expect(timeline.at(5.5).map((entry) => entry.text)).toEqual([
      "sign",
      "translation",
      "speaker two",
    ]);
    expect(timeline.at(9.5).map((entry) => entry.text)).toEqual(["sign"]);
  });

  it("finds a long cue that starts before a burst of short ones", () => {
    // `maxEnd` is what makes this cheap: the search must not walk back through
    // 400 cues that all ended long ago.
    const cues = [cue(0, 1000, 0, "long")];
    for (let index = 1; index <= 400; index++)
      cues.push(cue(index * 0.5, index * 0.5 + 0.25, index));

    const timeline = new CueTimeline(cues);

    expect(timeline.at(200.4).map((entry) => entry.text)).toEqual(["long"]);
    expect(timeline.at(100.4).map((entry) => entry.text)).toEqual(["long"]);
  });

  it("ignores a cue whose times are not numbers", () => {
    const cues = [cue(1, 2, 0, "good"), cue(Number.NaN, 3, 1, "poisoned")];

    const timeline = new CueTimeline(cues);

    expect(timeline.cueCount).toBe(1);
    expect(timeline.at(1.5).map((entry) => entry.text)).toEqual(["good"]);
    expect(timeline.at(2.5)).toEqual([]);
  });

  it("applies a positive delay to queries, not to the cues", () => {
    const timeline = new CueTimeline(cueSeries(5), { delay: 1000 });

    expect(timeline.delay).toBe(1000);
    // At 2 s the timeline looks up 1 s, where the second cue is open.
    expect(timeline.at(2)[0]?.index).toBe(1);
    expect(timeline.at(1)[0]?.index).toBe(0);
    expect(timeline.at(0)).toEqual([]);
  });

  it("applies a negative delay the same way", () => {
    const timeline = new CueTimeline(cueSeries(5), { delay: -500 });

    expect(timeline.at(0.4)[0]?.index).toBe(0);
    expect(timeline.at(3.5)[0]?.index).toBe(4);
    expect(timeline.at(4.6)).toEqual([]);
  });

  it("re-queries at the last known time when the delay changes", async () => {
    const timeline = new CueTimeline(cueSeries(5));
    const changes: CueTimelineChange[] = [];
    timeline.on("change", (change) => changes.push(change));

    timeline.update(2.5);
    await flush();
    timeline.setDelay(2000);

    // 2.5 s with a 2 s delay looks up 0.5 s, which is the first cue, and the
    // change is dispatched without waiting for the next cue boundary.
    expect(timeline.current().map((entry) => entry.index)).toEqual([0]);
    await flush();
    expect(changes).toHaveLength(2);
    expect(changes[1]?.previous.map((entry) => entry.index)).toEqual([2]);

    timeline.update(2.6);
    await flush();
    expect(changes).toHaveLength(2);
  });

  it("emits only when the rendered result differs", async () => {
    const timeline = new CueTimeline(cueSeries(3));
    let count = 0;
    const seen: CueTimelineChange[] = [];
    timeline.on("change", (change) => {
      count++;
      seen.push(change);
    });

    timeline.update(0.1);
    timeline.update(0.2);
    timeline.update(0.9);
    await flush();

    // Three frames inside one cue are one render.
    expect(count).toBe(1);
    expect(seen[0]?.time).toBe(0.1);

    timeline.update(1.1);
    await flush();
    expect(count).toBe(2);
    expect(seen[1]?.previous.map((entry) => entry.index)).toEqual([0]);
    expect(seen[1]?.cues.map((entry) => entry.index)).toEqual([1]);
  });

  it("stops reporting after the subscription is released", async () => {
    const timeline = new CueTimeline(cueSeries(3));
    let count = 0;
    const off = timeline.on("change", () => count++);

    timeline.update(0.1);
    await flush();
    expect(count).toBe(1);

    off();
    off();
    timeline.update(1.1);
    await flush();
    expect(count).toBe(1);
  });

  it("returns a range as a half-open interval", () => {
    const timeline = new CueTimeline(cueSeries(5));

    // The cue ending at 1 is not in [1, 2), and the one starting at 2 is not
    // either: both ends of the range are half-open.
    expect(timeline.range(1, 2).map((entry) => entry.index)).toEqual([1]);
    expect(timeline.range(0, 5).map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4]);
    expect(timeline.range(0.5, 3.5).map((entry) => entry.index)).toEqual([0, 1, 2, 3]);
    expect(timeline.range(3, 3)).toEqual([]);
    expect(timeline.range(5, 6)).toEqual([]);
  });

  it("applies the delay to a range too", () => {
    const timeline = new CueTimeline(cueSeries(5), { delay: 1000 });

    expect(timeline.range(1, 2).map((entry) => entry.index)).toEqual([0]);
  });

  it("excludes comments unless they were asked for", () => {
    const cues = [
      cue(0, 5, 0, "shown"),
      createCue({
        start: 0,
        end: 5,
        rawText: "hidden",
        index: 1,
        idPrefix: "t",
        isComment: true,
        source: "comment",
      }),
    ];

    expect(new CueTimeline(cues).at(1).map((entry) => entry.text)).toEqual(["shown"]);
    expect(
      new CueTimeline(cues, { includeComments: true }).at(1).map((entry) => entry.text),
    ).toEqual(["shown", "hidden"]);
  });

  it("treats a nonsense delay as no delay", () => {
    expect(new CueTimeline(cueSeries(3), { delay: Number.NaN }).delay).toBe(0);
    expect(new CueTimeline(cueSeries(3), { delay: 0.4 }).delay).toBe(0);
    expect(new CueTimeline(cueSeries(3), { delay: 0.6 }).delay).toBe(1);
  });
});

describe("DualSubtitleTimeline", () => {
  const primaryCues = [cue(1, 3, 0, "Hello"), cue(5, 7, 1, "Again")];
  const secondaryCues = [cue(1, 3, 0, "Bonjour"), cue(5, 7, 1, "Encore")];

  it("keeps the two languages as separate structured lines", () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues, secondary: secondaryCues });

    const state = dual.update(2);

    expect(state.changed).toBe(true);
    expect(state.primary.role).toBe("primary");
    expect(state.secondary.role).toBe("secondary");
    expect(state.primary.cues.map((entry) => entry.text)).toEqual(["Hello"]);
    expect(state.secondary.cues.map((entry) => entry.text)).toEqual(["Bonjour"]);
    // Two objects, two styles, two sets of custom properties. Not one string.
    expect(state.primary.style).not.toBe(state.secondary.style);
    expect(state.primary.cssVariables["--luma-subtitle-font-size"]).toBe("4.5cqh");
    expect(state.secondary.cssVariables["--luma-subtitle-font-size"]).toBe("3.4cqh");
  });

  it("places the secondary line above and below the primary in brightness", () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues, secondary: secondaryCues });

    const { primary, secondary } = dual.at(2);

    expect(secondary.style.fontSize).toBeLessThan(primary.style.fontSize);
    expect(secondary.style.opacity).toBeLessThan(primary.style.opacity);
    expect(secondary.style.position.verticalOffset).toBeGreaterThan(
      primary.style.position.verticalOffset,
    );
  });

  it("gives each side its own delay", () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues, secondary: secondaryCues });

    dual.setDelays(1000, 0);
    const state = dual.update(1.5);

    expect(state.primary.cues).toEqual([]);
    expect(state.secondary.cues.map((entry) => entry.text)).toEqual(["Bonjour"]);
    expect(dual.primary.delay).toBe(1000);
    expect(dual.secondary.delay).toBe(0);
  });

  it("leaves the secondary line empty when there is only one track", () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues });
    const state = dual.update(2);

    expect(state.primary.cues).toHaveLength(1);
    expect(state.secondary.cues).toEqual([]);
    // It still carries a resolved style, so the renderer has nothing to special
    // case when the second track appears later.
    expect(state.secondary.style.position.alignment).toBe("bottom-center");
  });

  it("resolves defaults, then the document style, then the cue, then the user", () => {
    const styled = createCue({
      start: 1,
      end: 3,
      rawText: "Hello",
      index: 0,
      idPrefix: "t",
      style: { fontFamily: "Cue Font", color: "#00ff00" },
      alignment: "top-left",
    });

    const dual = new DualSubtitleTimeline({
      primary: [styled],
      documentStyle: { fontFamily: "Document Font", color: "#123456", lineHeight: 2 },
      primaryStyle: { fontFamily: "User Font", preset: "large" },
    });

    const { style } = dual.at(2).primary;

    // The user wins over the document and over the cue; the cue wins over the
    // document; anything nobody set falls back to the default.
    expect(style.fontFamily).toBe("User Font");
    expect(style.color).toBe("#00ff00");
    expect(style.lineHeight).toBe(2);
    // The preset's own font size survives because the user disabled nothing.
    expect(style.fontSize).toBe(6);
    // The cue's line-level alignment is applied after the document style.
    expect(style.position.alignment).toBe("top-left");
  });

  it("lets a user override take the alignment back from the file", () => {
    const styled = createCue({
      start: 1,
      end: 3,
      rawText: "Hello",
      index: 0,
      idPrefix: "t",
      alignment: "top-left",
    });

    const dual = new DualSubtitleTimeline({
      primary: [styled],
      primaryStyle: { position: { alignment: "middle-center" } },
    });

    expect(dual.at(2).primary.style.position.alignment).toBe("middle-center");
  });

  it("merges the styles of several cues open at once, later ones winning", () => {
    const first = createCue({
      start: 0,
      end: 10,
      rawText: "sign",
      index: 0,
      idPrefix: "t",
      style: { color: "#ff0000", fontWeight: 400 },
    });
    const second = createCue({
      start: 5,
      end: 6,
      rawText: "line",
      index: 1,
      idPrefix: "t",
      style: { color: "#0000ff" },
    });

    const dual = new DualSubtitleTimeline({ primary: [first, second] });
    const { style } = dual.at(5.5).primary;

    expect(style.color).toBe("#0000ff");
    expect(style.fontWeight).toBe(400);
  });

  it("emits once for a run of frames inside one cue", async () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues, secondary: secondaryCues });
    const seen: Array<{ changed: boolean }> = [];
    dual.on("change", (state) => seen.push(state));

    expect(dual.update(2).changed).toBe(true);
    expect(dual.update(2.5).changed).toBe(false);
    expect(dual.update(2.9).changed).toBe(false);
    await flush();

    expect(seen).toHaveLength(1);
    expect(seen[0]?.changed).toBe(true);

    dual.update(6);
    await flush();
    expect(seen).toHaveLength(2);
  });

  it("reports the change at the cue boundary even without a listener", () => {
    const dual = new DualSubtitleTimeline({ primary: primaryCues });

    dual.update(2);
    expect(dual.current.primary.cues.map((entry) => entry.text)).toEqual(["Hello"]);

    const state = dual.update(4);
    expect(state.changed).toBe(true);
    expect(state.primary.cues).toEqual([]);
    expect(dual.current.primary.cues).toEqual([]);
  });

  it("accepts an existing timeline and a delay for it", () => {
    const primary = new CueTimeline(primaryCues);
    const dual = new DualSubtitleTimeline({ primary, primaryDelay: 1000 });

    expect(dual.primary).toBe(primary);
    expect(dual.primary.delay).toBe(1000);
    // Queried at 2 s with a 1 s delay, the timeline looks up 1 s, where the
    // first cue opens; at 1 s it looks up 0 s and nothing is showing yet.
    expect(dual.at(2).primary.cues).toHaveLength(1);
    expect(dual.at(1).primary.cues).toEqual([]);
  });

  it("does not leak the cue's own markup into the resolved style", () => {
    const styled = createCue({
      start: 1,
      end: 3,
      rawText: "{\\c&H0000FF&}red",
      index: 0,
      idPrefix: "t",
    });

    const { style, cues } = new DualSubtitleTimeline({ primary: [styled] }).at(2).primary;

    expect(style.color).toBe("#ffffff");
    expect(cues[0]?.segments).toEqual([
      { type: "color", color: "#ff0000", children: [{ type: "text", value: "red" }] },
    ]);
  });

  it("supports per-layer documentStyle and refreshes active lines on setDelays", async () => {
    const dual = new DualSubtitleTimeline({
      primary: primaryCues,
      secondary: secondaryCues,
      primaryDocumentStyle: { color: "#ffee00" },
      secondaryDocumentStyle: { color: "#88ccff" },
    });

    const seen: number[] = [];
    dual.on("change", (state) => seen.push(state.primary.cues.length));

    dual.update(2);
    expect(dual.current.primary.style.color).toBe("#ffee00");
    expect(dual.current.secondary.style.color).toBe("#88ccff");
    expect(dual.current.primary.cues).toHaveLength(1);
    await flush();

    // Shift primary by +5s so cue [1..3] now shows at [6..8] and is inactive at t=2.
    dual.setDelays(5000, 0);
    expect(dual.current.primary.cues).toEqual([]);
    await flush();
    expect(seen).toEqual([1, 0]);
  });
});
