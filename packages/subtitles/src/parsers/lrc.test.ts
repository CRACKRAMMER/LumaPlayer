import { describe, expect, it } from "vitest";

import { parseLrc, parseLrcTimestamp } from "./lrc";

describe("parseLrcTimestamp", () => {
  it("reads centiseconds and milliseconds alike", () => {
    expect(parseLrcTimestamp("00:12")).toBe(12);
    expect(parseLrcTimestamp("00:12.5")).toBe(12.5);
    expect(parseLrcTimestamp("00:12.50")).toBe(12.5);
    expect(parseLrcTimestamp("00:12.500")).toBe(12.5);
    expect(parseLrcTimestamp("03:04.25")).toBe(184.25);
  });

  it("rejects what is not a timestamp", () => {
    expect(parseLrcTimestamp("")).toBeUndefined();
    expect(parseLrcTimestamp("ti:Song")).toBeUndefined();
    expect(parseLrcTimestamp("12")).toBeUndefined();
  });
});

describe("parseLrc", () => {
  it("reads metadata and the lyrics it synchronises", () => {
    const content = [
      "[ti:My Song]",
      "[ar:Some Artist]",
      "[al:The Album]",
      "[by:The Uploader]",
      "",
      "[00:12.00]First line",
      "[00:15.50]Second line",
    ].join("\n");

    const document = parseLrc(content);

    expect(document.format).toBe("lrc");
    expect(document.title).toBe("My Song");
    expect(document.metadata).toMatchObject({
      title: "My Song",
      artist: "Some Artist",
      album: "The Album",
      by: "The Uploader",
    });
    expect(document.cues.map((cue) => cue.text)).toEqual(["First line", "Second line"]);
    expect(document.cues[0]?.start).toBe(12);
    expect(document.cues[0]?.end).toBe(15.5);
    expect(document.cues[0]?.source).toBe("lyric");
    // The last line has no following timestamp to end it, so it gets a tail
    // rather than vanishing the instant it appears.
    expect(document.cues[1]?.end).toBe(19.5);
  });

  it("makes one cue per timestamp when a line carries several", () => {
    const content = ["[00:10.00][01:20.00]Chorus line", "[00:30.00]Verse"].join("\n");

    const document = parseLrc(content);

    // File order is not time order, and the cue model promises document order.
    expect(document.cues.map((cue) => [cue.start, cue.text])).toEqual([
      [10, "Chorus line"],
      [30, "Verse"],
      [80, "Chorus line"],
    ]);
    expect(document.cues.map((cue) => cue.index)).toEqual([0, 1, 2]);
  });

  it("applies a positive offset to every timestamp", () => {
    const content = ["[offset:+500]", "[00:01.00]shifted", "[00:02.00]later"].join("\n");

    const document = parseLrc(content);

    expect(document.metadata["offset"]).toBe("+500");
    expect(document.cues.map((cue) => cue.start)).toEqual([1.5, 2.5]);
  });

  it("never lets an offset push a lyric before the start of the track", () => {
    const document = parseLrc("[offset:-3000]\n[00:01.00]early");

    expect(document.cues[0]?.start).toBe(0);
  });

  it("reads enhanced-LRC word timings as karaoke syllables", () => {
    const content = "[00:10.00]<00:10.00>Word <00:11.00>timed <00:12.50>line";

    const document = parseLrc(content);
    const cue = document.cues[0];

    // The timing marks themselves must not survive as text.
    expect(cue?.text).toBe("Word timed line");
    expect(cue?.karaoke).toEqual([
      { text: "Word ", durationMs: 1000, kind: "k" },
      { text: "timed ", durationMs: 1500, kind: "k" },
      // Nothing follows the final word, so it ends when the cue does.
      { text: "line", durationMs: 0, kind: "k" },
    ]);
  });

  it("keeps plain lyrics as unsynchronised cues and explains why", () => {
    const document = parseLrc("Just some words\nand some more\n");

    expect(document.cues).toHaveLength(2);
    expect(document.cues[0]?.isUnsynchronised).toBe(true);
    expect(document.cues[0]?.start).toBe(0);
    expect(document.metadata["unsynchronised"]).toBe("true");
    expect(document.warnings.map((warning) => warning.code)).toEqual(["unsynchronised-lyrics"]);
  });

  it("ignores tag-only lines and comment lines", () => {
    const content = ["[ti:Song]", "// a note from the editor", "[00:05.00]real line"].join("\n");

    const document = parseLrc(content);

    expect(document.cues.map((cue) => cue.text)).toEqual(["real line"]);
    expect(document.warnings).toEqual([]);
  });

  it("reports a file with nothing in it", () => {
    expect(parseLrc("").warnings.map((warning) => warning.code)).toEqual(["no-cues"]);
  });

  it("leaves markup in a lyric literal, because LRC has none", () => {
    const document = parseLrc("[00:01.00]a <b>bold</b> claim");

    expect(document.cues[0]?.text).toBe("a <b>bold</b> claim");
  });
});
