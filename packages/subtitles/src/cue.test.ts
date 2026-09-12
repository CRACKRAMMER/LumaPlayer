import { describe, expect, it } from "vitest";

import type { Cue, SubtitleDocument } from "./cue";
import {
  createCue,
  createDocument,
  cueAtTime,
  cueDuration,
  cueIsActiveAt,
  cueOverlapsRange,
  cuesInRange,
  documentDuration,
  hasRenderableCues,
  isBlankLine,
  renderableCues,
  splitSourceLines,
  styleFor,
} from "./cue";
import { parseAss } from "./parsers/ass";
import type { SubtitleStyleDefinition } from "./style";
import { sanitizeSubtitleText } from "./sanitize";

function cue(start: number, end: number, index = 0, rawText = `cue ${index}`): Cue {
  return createCue({ start, end, rawText, index, idPrefix: "t" });
}

function comment(start: number, end: number, index: number): Cue {
  return createCue({
    start,
    end,
    rawText: "a typesetter's note",
    index,
    idPrefix: "t",
    isComment: true,
    source: "comment",
  });
}

describe("createCue", () => {
  it("sanitises the text once, at the only place untrusted text enters", () => {
    const built = createCue({
      start: 1,
      end: 2,
      index: 3,
      idPrefix: "srt",
      rawText: "<b>bold</b> <script>alert(1)</script>plain",
    });

    expect(built.id).toBe("srt:3");
    expect(built.index).toBe(3);
    // The markup is kept verbatim for the debug inspector and for re-export,
    // and is never what the renderer reads.
    expect(built.rawText).toBe("<b>bold</b> <script>alert(1)</script>plain");
    expect(built.text).toBe("bold plain");
    expect(built.segments).toEqual([
      { type: "bold", children: [{ type: "text", value: "bold" }] },
      { type: "text", value: " " },
      { type: "text", value: "plain" },
    ]);
  });

  it("fills in the fields a cue does not have to state", () => {
    const built = cue(1, 2);

    expect(built.isComment).toBe(false);
    expect(built.source).toBe("dialogue");
    expect(built.identifier).toBeUndefined();
    expect(built.styleName).toBeUndefined();
    expect(built.layer).toBeUndefined();
    expect(built.position).toBeUndefined();
    expect(built.alignment).toBeUndefined();
    expect(built.style).toBeUndefined();
    // Absent rather than empty: the timeline and the renderer both branch on
    // whether a cue has syllables at all.
    expect("karaoke" in built).toBe(false);
    expect("isUnsynchronised" in built).toBe(false);
  });

  it("carries the parser's own fields through unchanged", () => {
    const built = createCue({
      start: 1,
      end: 2,
      index: 0,
      idPrefix: "ass",
      rawText: "text",
      identifier: "sign-1",
      styleName: "Sign",
      style: { fontSize: 5.5, position: { alignment: "top-left" } },
      layer: 4,
      position: { x: 320, y: 100 },
      alignment: "top-center",
      source: "dialogue",
    });

    expect(built.identifier).toBe("sign-1");
    expect(built.styleName).toBe("Sign");
    expect(built.style).toEqual({ fontSize: 5.5, position: { alignment: "top-left" } });
    expect(built.layer).toBe(4);
    expect(built.position).toEqual({ x: 320, y: 100 });
    expect(built.alignment).toBe("top-center");
  });

  it("reads the dialect the parser knows rather than sniffing every time", () => {
    const asSrt = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "s",
      rawText: "one\\Ntwo",
      dialect: "srt",
    });
    const asVtt = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "v",
      rawText: "one\\Ntwo",
      dialect: "vtt",
    });

    // SRT files in the wild carry the ASS line break, and `\N` is the only
    // spelling of it they use; WebVTT has no such escape, so the characters
    // stay text there rather than silently becoming a break.
    expect(asSrt.segments).toEqual([
      { type: "text", value: "one" },
      { type: "linebreak", kind: "hard" },
      { type: "text", value: "two" },
    ]);
    expect(asVtt.segments).toEqual([{ type: "text", value: "one\\Ntwo" }]);
  });

  it("scales a relative ASS font size against the baseline it was given", () => {
    const withBaseline = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "a",
      rawText: "{\\fs+10}bigger",
      dialect: "ass",
      baselineFontSize: 20,
    });
    const withoutBaseline = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "a",
      rawText: "{\\fs+10}bigger",
      dialect: "ass",
    });

    expect(withBaseline.segments).toEqual([
      { type: "font", size: 30, children: [{ type: "text", value: "bigger" }] },
    ]);
    // With nothing to measure against the override is dropped rather than
    // guessed at, so the cue keeps the style it inherited.
    expect(withoutBaseline.segments).toEqual([{ type: "text", value: "bigger" }]);
  });

  it("reuses a sanitisation the parser already performed", () => {
    const raw = "{\\b1}bold{\\b0} plain";
    const sanitized = sanitizeSubtitleText(raw, { dialect: "ass" });

    const built = createCue({ start: 0, end: 1, index: 0, idPrefix: "a", rawText: raw, sanitized });

    // Same objects, not an equal copy: the ASS parser needs `directives` before
    // the cue exists, and tokenising the same text twice would be wasted work.
    expect(built.segments).toBe(sanitized.segments);
    expect(built.text).toBe(sanitized.text);
  });

  it("prefers syllables the parser timed itself over the ones in the markup", () => {
    const raw = "{\\k50}la";
    const fromMarkup = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "l",
      rawText: raw,
      dialect: "ass",
    });
    const fromParser = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "l",
      rawText: raw,
      dialect: "ass",
      karaoke: [{ text: "la", durationMs: 900, kind: "kf" }],
    });

    expect(fromMarkup.karaoke).toEqual([{ text: "la", durationMs: 500, kind: "k" }]);
    // Enhanced LRC keeps its timing outside the text, so the parser's list is
    // the only one that describes the syllables it found.
    expect(fromParser.karaoke).toEqual([{ text: "la", durationMs: 900, kind: "kf" }]);
  });

  it("honours a cue's own limits", () => {
    const built = createCue({
      start: 0,
      end: 1,
      index: 0,
      idPrefix: "t",
      rawText: "a".repeat(100),
      limits: { maxCueTextLength: 10 },
    });

    expect(built.text).toBe("a".repeat(10));
    expect(built.rawText).toHaveLength(100);
  });
});

describe("createDocument", () => {
  it("gives every collection a usable empty value", () => {
    const document = createDocument({ cues: [], format: "srt" });

    expect(document.styles.size).toBe(0);
    expect(document.metadata).toEqual({});
    expect(document.warnings).toEqual([]);
    expect(document.notes).toEqual([]);
    expect(document.regions).toEqual([]);
    expect(document.styleSheets).toEqual([]);
    expect(document.resolution).toBeUndefined();
    expect(document.language).toBeUndefined();
    expect(document.title).toBeUndefined();
  });

  it("keeps what the parser found", () => {
    const styles = new Map<string, SubtitleStyleDefinition>([
      ["default", { name: "Default", fields: {} }],
    ]);
    const document = createDocument({
      cues: [cue(0, 1)],
      format: "ass",
      language: "ja",
      title: "Episode 1",
      styles,
      metadata: { Title: "Episode 1" },
      resolution: { width: 1920, height: 1080 },
    });

    expect(document.format).toBe("ass");
    expect(document.language).toBe("ja");
    expect(document.styles).toBe(styles);
    expect(document.metadata).toEqual({ Title: "Episode 1" });
    expect(document.resolution).toEqual({ width: 1920, height: 1080 });
  });
});

describe("splitSourceLines", () => {
  it("handles the three line endings and strips the BOM", () => {
    expect(splitSourceLines("a\r\nb\nc\rd")).toEqual(["a", "b", "c", "d"]);
    expect(splitSourceLines("﻿1\r\n00:00:01,000 --> 00:00:02,000\r\nhi")).toEqual([
      "1",
      "00:00:01,000 --> 00:00:02,000",
      "hi",
    ]);
  });

  it("keeps empty lines, because block structure depends on them", () => {
    expect(splitSourceLines("a\n\nb\n")).toEqual(["a", "", "b", ""]);
    // A BOM that stands alone is a line, not a character: removing it must not
    // shift the line numbering the warnings report.
    expect(splitSourceLines("﻿")).toEqual([""]);
  });
});

describe("isBlankLine", () => {
  it("treats the end of the file as blank", () => {
    expect(isBlankLine(undefined)).toBe(true);
    expect(isBlankLine("")).toBe(true);
    expect(isBlankLine(" \t \r")).toBe(true);
    expect(isBlankLine(" x ")).toBe(false);
  });
});

describe("cue queries", () => {
  it("measures a duration that is never negative", () => {
    expect(cueDuration(cue(1, 3.5))).toBe(2.5);
    expect(cueDuration(cue(3, 3))).toBe(0);
    expect(cueDuration(cue(4, 1))).toBe(0);
  });

  it("treats a cue's end as exclusive", () => {
    const single = cue(1, 3);

    expect(cueIsActiveAt(single, 1)).toBe(true);
    expect(cueIsActiveAt(single, 2.999)).toBe(true);
    expect(cueIsActiveAt(single, 3)).toBe(false);
    expect(cueIsActiveAt(single, 0.999)).toBe(false);
  });

  it("overlaps a range on either side", () => {
    const single = cue(2, 4);

    expect(cueOverlapsRange(single, 3, 3.5)).toBe(true);
    expect(cueOverlapsRange(single, 0, 3)).toBe(true);
    expect(cueOverlapsRange(single, 3, 9)).toBe(true);
    // Touching is not overlapping, at either end.
    expect(cueOverlapsRange(single, 0, 2)).toBe(false);
    expect(cueOverlapsRange(single, 4, 5)).toBe(false);
  });

  it("finds the cue at a time in any cue order", () => {
    const unsorted = [cue(5, 7, 2), cue(1, 3, 0), cue(3, 5, 1)];

    expect(cueAtTime(unsorted, 2)?.index).toBe(0);
    expect(cueAtTime(unsorted, 6)?.index).toBe(2);
    expect(cueAtTime(unsorted, 0.5)).toBeUndefined();
    expect(cueAtTime([], 1)).toBeUndefined();
  });

  it("collects a range in document order", () => {
    const cues = [cue(0, 2, 0), cue(5, 7, 1), cue(6, 8, 2)];

    expect(cuesInRange(cues, 1, 6).map((entry) => entry.index)).toEqual([0, 1]);
    expect(cuesInRange(cues, 6, 7).map((entry) => entry.index)).toEqual([1, 2]);
    expect(cuesInRange(cues, 9, 10)).toEqual([]);
    // An inverted range overlaps nothing rather than everything.
    expect(cuesInRange(cues, 7, 1)).toEqual([]);
  });

  it("leaves comment lines out unless they were asked for", () => {
    const cues = [cue(0, 3, 0), comment(0, 3, 1)];

    expect(renderableCues(cues).map((entry) => entry.index)).toEqual([0]);
    expect(renderableCues(cues, true).map((entry) => entry.index)).toEqual([0, 1]);
    // A copy, so a caller cannot mutate the document's own array.
    expect(renderableCues(cues, true)).not.toBe(cues);
  });

  it("reports the end of the last cue, not the last cue in the array", () => {
    expect(documentDuration(createDocument({ cues: [], format: "srt" }))).toBe(0);
    expect(
      documentDuration(createDocument({ cues: [cue(0, 4), cue(5, 6), cue(7, 8)], format: "srt" })),
    ).toBe(8);
    // Out-of-order cues still describe the same extent.
    expect(documentDuration(createDocument({ cues: [cue(7, 9), cue(0, 2)], format: "srt" }))).toBe(
      9,
    );
  });

  it("tells whether a document has anything worth showing", () => {
    expect(hasRenderableCues(createDocument({ cues: [], format: "srt" }))).toBe(false);
    expect(hasRenderableCues(createDocument({ cues: [comment(0, 1, 0)], format: "ass" }))).toBe(
      false,
    );
    expect(
      hasRenderableCues(createDocument({ cues: [comment(0, 1, 0), cue(0, 1, 1)], format: "ass" })),
    ).toBe(true);
  });

  it("looks up a document style the way ASS does, case-insensitively", () => {
    const document: SubtitleDocument = parseAss(
      [
        "[Script Info]",
        "ScriptType: v4.00+",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Alignment, MarginV, Bold, Outline, Shadow, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, BackColour, MarginL, MarginR, Encoding",
        "Style: Sign,Arial,48,&H0000FFFF,&H00000000,7,20,-1,2,1,0,0,0,100,100,0,0,1,&H80000000,10,10,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Text",
        "Dialogue: 0,0:00:01.00,0:00:02.00,Sign,text",
      ].join("\n"),
    );

    expect(styleFor(document, "Sign")?.fontFamily).toBe("Arial");
    expect(styleFor(document, "SIGN")?.name).toBe("Sign");
    expect(styleFor(document, "sIgN")?.alignment).toBe("top-left");
    expect(styleFor(document, "Missing")).toBeUndefined();
    // No style name at all is an absent style, not a lookup of the empty key.
    expect(styleFor(document, undefined)).toBeUndefined();
  });
});
