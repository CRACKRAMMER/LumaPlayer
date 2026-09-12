import { describe, expect, it } from "vitest";

import type { SubtitleParseWarning } from "../cue";
import { parseAss, parseAssTimestamp, splitAssFields } from "./ass";

describe("parseAssTimestamp", () => {
  it("reads the fraction as centiseconds", () => {
    expect(parseAssTimestamp("0:00:01.50")).toBe(1.5);
    expect(parseAssTimestamp("0:00:01.5")).toBe(1.5);
    expect(parseAssTimestamp("0:00:01")).toBe(1);
    expect(parseAssTimestamp("1:02:03.04")).toBe(3723.04);
    expect(parseAssTimestamp("0:00:01:50")).toBe(1.5);
  });

  it("rejects anything else", () => {
    expect(parseAssTimestamp("")).toBeUndefined();
    expect(parseAssTimestamp("1.50")).toBeUndefined();
    expect(parseAssTimestamp("0:00")).toBeUndefined();
  });
});

describe("splitAssFields", () => {
  it("gives the Text field every comma the line contains", () => {
    const format = ["layer", "start", "end", "style", "text"];

    expect(splitAssFields("0,0:00:01.00,0:00:02.00,Default,Hello, world, again", format)).toEqual([
      "0",
      "0:00:01.00",
      "0:00:02.00",
      "Default",
      "Hello, world, again",
    ]);
  });

  it("pads a line that has fewer fields than the format", () => {
    expect(splitAssFields("0,0:00:01.00", ["layer", "start", "end", "text"])).toEqual([
      "0",
      "0:00:01.00",
      "",
      "",
    ]);
  });

  it("lets the last field absorb the commas when the format has no Text field", () => {
    expect(splitAssFields("a,b,c,d", ["one", "two"])).toEqual(["a", "b,c,d"]);
  });
});

describe("parseAss", () => {
  it("maps a reordered Format line instead of assuming the documented order", () => {
    const content = [
      "[Script Info]",
      "Title: Reordered",
      "ScriptType: v4.00+",
      "PlayResX: 1280",
      "PlayResY: 720",
      "",
      "[V4+ Styles]",
      "Format: Fontname, Name, Fontsize, PrimaryColour, OutlineColour, Alignment, MarginV, Bold, Outline, Shadow, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, BackColour, MarginL, MarginR, Encoding",
      "Style: Arial, Sign, 48, &H0000FFFF, &H00000000, 7, 20, -1, 2, 1, 0, 0, 0, 100, 100, 0, 0, 1, &H80000000, 10, 10, 1",
      "",
      "[Events]",
      "Format: Start, End, Text, Style, Layer, Name, MarginL, MarginR, MarginV, Effect",
      "Dialogue: 0:00:01.00,0:00:03.50,{\\an8}Hello, world,Sign,3,Bob,0,0,0,",
    ].join("\n");

    const document = parseAss(content);

    expect(document.format).toBe("ass");
    expect(document.resolution).toEqual({ width: 1280, height: 720 });
    expect(document.title).toBe("Reordered");

    const style = document.styles.get("sign");
    expect(style?.name).toBe("Sign");
    // The name is field two and the font is field one: reading them in the
    // documented order would swap them.
    expect(style?.fontFamily).toBe("Arial");
    expect(style?.fontSize).toBe(48);
    expect(style?.primaryColor).toBe("#ffff00");
    expect(style?.outlineColor).toBe("#000000");
    expect(style?.alignment).toBe("top-left");
    expect(style?.marginVertical).toBe(20);
    expect(style?.fontWeight).toBe(700);
    expect(style?.outlineWidth).toBe(2);

    const cue = document.cues[0];
    expect(cue?.start).toBe(1);
    expect(cue?.end).toBe(3.5);
    expect(cue?.styleName).toBe("Sign");
    expect(cue?.layer).toBe(3);
    expect(cue?.isComment).toBe(false);
    // The comma in the dialogue survives because Text absorbs the extras.
    expect(cue?.text).toBe("Hello, world");
    // `\an8` is the top centre of the numpad, and it overrides the style's 7.
    expect(cue?.alignment).toBe("top-center");
    // The style's own measurements, converted against PlayResY.
    expect(cue?.style?.fontSize).toBe(6.667);
    expect(cue?.style?.outline?.width).toBe(0.042);
    expect(cue?.style?.position).toEqual({ alignment: "top-left", verticalOffset: 2.778 });
  });

  it("reads the SSA field set in a [V4 Styles] section", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00",
      "PlayResX: 384",
      "PlayResY: 288",
      "",
      "[V4 Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding",
      "Style: Default,Arial,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H00000000,-1,0,1,2,3,2,10,10,10,0,1",
      "",
      "[Events]",
      "Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: Marked=0,0:00:01.00,0:00:02.00,Default,,0000,0000,0000,,Visible",
      "Dialogue: Marked=1,0:00:03.00,0:00:04.00,Default,,0000,0000,0000,,A typesetter's note",
    ].join("\n");

    const document = parseAss(content);

    expect(document.format).toBe("ssa");
    expect(document.styles.get("default")?.outlineColor).toBe("#000000");
    // The SSA Alignment scheme, where 2 is bottom-centre rather than numpad 2.
    expect(document.styles.get("default")?.alignment).toBe("bottom-center");

    // `Marked=1` is how SSA spells a comment.
    expect(document.cues.map((cue) => cue.isComment)).toEqual([false, true]);
    expect(document.cues[1]?.source).toBe("comment");
    expect(document.cues[1]?.text).toBe("A typesetter's note");
    expect(document.cues.map((cue) => cue.layer)).toEqual([undefined, undefined]);
  });

  it("keeps Comment: lines but marks them as not for display", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,Shown",
      "Comment: 0,0:00:03.00,0:00:04.00,Default,Hidden",
    ].join("\n");

    const document = parseAss(content);

    expect(document.cues).toHaveLength(2);
    expect(document.cues.map((cue) => cue.isComment)).toEqual([false, true]);
    expect(document.cues.map((cue) => cue.source)).toEqual(["dialogue", "comment"]);
  });

  it("applies inline overrides to the run they cover", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,{\\i1}italic{\\i0} and {\\b1}bold{\\b0}",
    ].join("\n");

    const cue = parseAss(content).cues[0];

    expect(cue?.text).toBe("italic and bold");
    expect(cue?.segments.map((segment) => segment.type)).toEqual([
      "italic",
      "text",
      "bold",
    ]);
  });

  it("records karaoke timing without claiming to render it", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "PlayResY: 720",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:03.00,Default,{\\k50}la{\\kf30}la{\\ko20}la",
    ].join("\n");

    const cue = parseAss(content).cues[0];

    expect(cue?.text).toBe("lalala");
    expect(cue?.karaoke).toEqual([
      { text: "la", durationMs: 500, kind: "k" },
      { text: "la", durationMs: 300, kind: "kf" },
      { text: "la", durationMs: 200, kind: "ko" },
    ]);
    // The tree keeps a positional marker per syllable, and the markers hold no
    // text: a renderer that ignores them shows "lalala" in plain type.
    expect(cue?.segments).toEqual([
      { type: "karaoke", durationMs: 500, kind: "k" },
      { type: "text", value: "la" },
      { type: "karaoke", durationMs: 300, kind: "kf" },
      { type: "text", value: "la" },
      { type: "karaoke", durationMs: 200, kind: "ko" },
      { type: "text", value: "la" },
    ]);
  });

  it("turns \\N, \\n and \\h into the right characters", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,one\\Ntwo\\nthree\\hfour",
    ].join("\n");

    const cue = parseAss(content).cues[0];

    expect(cue?.text).toBe("one\ntwo\nthree\u00a0four");
    expect(cue?.segments).toEqual([
      { type: "text", value: "one" },
      { type: "linebreak", kind: "hard" },
      { type: "text", value: "two" },
      { type: "linebreak", kind: "soft" },
      { type: "text", value: "three" },
      { type: "text", value: "\u00a0" },
      { type: "text", value: "four" },
    ]);
  });

  it("lifts \\pos and fades onto the cue and discards drawings", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,{\\pos(320,100)\\fad(200,300)}sign",
      "Dialogue: 0,0:00:03.00,0:00:04.00,Default,{\\p1}m 0 0 l 100 0 100 100{\\p0}",
    ].join("\n");

    const document = parseAss(content);

    expect(document.cues[0]?.position).toEqual({ x: 320, y: 100 });
    expect(document.cues[0]?.text).toBe("sign");
    expect(document.cues[1]?.segments).toEqual([]);
    expect(document.cues[1]?.text).toBe("");
  });

  it("does not let a relative font size leak in from a style that is missing", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,NoSuchStyle,{\\fs+10}bigger",
    ].join("\n");

    // With no style to measure against, the override is reported as unsupported
    // rather than guessed at; the text still renders.
    const cue = parseAss(content).cues[0];

    expect(cue?.text).toBe("bigger");
    expect(cue?.style).toBeUndefined();
  });

  it("skips an event whose timecodes are unreadable and keeps the others", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,not-a-time,0:00:02.00,Default,Broken",
      "Dialogue: 0,0:00:03.00,0:00:04.00,Default,Fine",
    ].join("\n");

    const document = parseAss(content);

    expect(document.cues.map((cue) => cue.text)).toEqual(["Fine"]);
    const invalid = document.warnings.find(
      (warning): warning is SubtitleParseWarning => warning.code === "invalid-timestamp",
    );
    expect(invalid?.line).toBe(6);
  });

  it("joins a hard-wrapped dialogue line to the event above it", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,first",
      "second half",
    ].join("\n");

    const document = parseAss(content);

    expect(document.cues).toHaveLength(1);
    expect(document.cues[0]?.text).toBe("first second half");
    expect(document.warnings.map((warning) => warning.code)).toContain("malformed-cue");
  });

  it("ignores an unknown section once, and embedded attachments silently", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Aegisub Project Garbage]",
      "Audio File: song.mp3",
      "Video File: clip.mkv",
      "",
      "[Fonts]",
      "fontname: Arial",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,text",
    ].join("\n");

    const document = parseAss(content);

    const unknown = document.warnings.filter(
      (warning): warning is SubtitleParseWarning => warning.code === "unknown-section",
    );
    expect(unknown).toHaveLength(1);
    // Reported with the file's own spelling, not the normalised lookup key.
    expect(unknown[0]?.message).toContain("[Aegisub Project Garbage]");
    expect(unknown[0]?.line).toBe(4);
    expect(document.cues).toHaveLength(1);
  });

  it("assumes the documented field order when a Style line comes first", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[V4+ Styles]",
      "Style: Default,Arial,20,&H00FFFFFF,&H0000FFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,text",
    ].join("\n");

    const document = parseAss(content);

    expect(document.styles.get("default")?.fontFamily).toBe("Arial");
    expect(document.warnings.map((warning) => warning.code)).toContain("malformed-header");
  });

  it("reports a file with no [Events] section", () => {
    const document = parseAss("[Script Info]\nTitle: Nothing here\n");

    expect(document.cues).toEqual([]);
    expect(document.warnings.map((warning) => warning.code)).toEqual(["malformed-header", "no-cues"]);
  });

  it("treats angle brackets in dialogue as literal text, because ASS has no tags", () => {
    const content = [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,<script>alert(1)</script>safe {\\b1}bold{\\b0}",
    ].join("\n");

    const cue = parseAss(content).cues[0];

    // The angle-bracket text survives as a text segment, which the renderer
    // emits as text; the ASS override beside it is still applied, so the two
    // markup systems are never confused for one another.
    expect(cue?.segments).toEqual([
      { type: "text", value: "<script>alert(1)</script>safe " },
      { type: "bold", children: [{ type: "text", value: "bold" }] },
    ]);
    expect(cue?.rawText).toContain("<script>");
  });
});
