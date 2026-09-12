import { describe, expect, it } from "vitest";

import type { SubtitleParseWarning } from "../cue";
import { parseSrt, parseSrtTimestamp } from "./srt";

describe("parseSrtTimestamp", () => {
  it("reads both millisecond separators and a missing one", () => {
    expect(parseSrtTimestamp("00:00:01,500")).toBe(1.5);
    expect(parseSrtTimestamp("00:00:01.500")).toBe(1.5);
    expect(parseSrtTimestamp("00:00:05")).toBe(5);
    expect(parseSrtTimestamp("01:02:03,004")).toBe(3723.004);
  });

  it("reads a two-component timecode as MM:SS, not as a malformed HH:MM", () => {
    expect(parseSrtTimestamp("01:02,500")).toBe(62.5);
    expect(parseSrtTimestamp("00:01.250")).toBe(1.25);
  });

  it("reads a bare MM:SS as the start of the track, not as a broken HH:MM", () => {
    expect(parseSrtTimestamp("00:00")).toBe(0);
    expect(parseSrtTimestamp("02:30")).toBe(150);
  });

  it("rejects what is not a timecode", () => {
    expect(parseSrtTimestamp("")).toBeUndefined();
    expect(parseSrtTimestamp("00:")).toBeUndefined();
    expect(parseSrtTimestamp("aa:bb,ccc")).toBeUndefined();
    expect(parseSrtTimestamp("00:99,000")).toBeUndefined();
    expect(parseSrtTimestamp("00:00:01,000 --> 2")).toBeUndefined();
  });
});

describe("parseSrt", () => {
  it("parses a file with a BOM and CRLF line endings", () => {
    const content =
      "\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nHello there\r\n\r\n" +
      "2\r\n00:00:04,000 --> 00:00:06,000\r\nSecond line\r\n\r\n" +
      "3\r\n00:00:07,000 --> 00:00:09,000\r\nThird\r\n";

    const document = parseSrt(content);

    expect(document.format).toBe("srt");
    expect(document.cues).toHaveLength(3);
    expect(document.cues.map((cue) => [cue.start, cue.end])).toEqual([
      [1, 3.5],
      [4, 6],
      [7, 9],
    ]);
    // The BOM must not survive into the first cue's identifier: a leading byte
    // order mark would make the cue number unmatchable and unreportable.
    expect(document.cues[0]?.identifier).toBe("1");
    expect(document.cues[2]?.text).toBe("Third");
    expect(document.warnings).toEqual([]);
  });

  it("accepts files whose cue numbers skip, repeat or are missing", () => {
    const content = [
      "42",
      "00:00:01,000 --> 00:00:02,000",
      "first",
      "",
      "7",
      "00:00:03,000 --> 00:00:04,000",
      "second",
      "",
      "00:00:05,000 --> 00:00:06,000",
      "no number",
    ].join("\n");

    const document = parseSrt(content);

    expect(document.cues.map((cue) => cue.identifier)).toEqual(["42", "7", undefined]);
    // `index` and `id` are assigned by the parser, so they stay dense even when
    // the file's own numbering does not.
    expect(document.cues.map((cue) => cue.id)).toEqual(["srt:0", "srt:1", "srt:2"]);
  });

  it("keeps a blank line that is inside a cue", () => {
    const content = [
      "1",
      "00:00:01,000 --> 00:00:04,000",
      "first paragraph",
      "",
      "second paragraph",
      "",
      "2",
      "00:00:05,000 --> 00:00:06,000",
      "next cue",
    ].join("\n");

    const document = parseSrt(content);

    // The whole cue is kept — that is the point of the lookahead — and the
    // paragraph break is preserved as the file wrote it.
    expect(document.cues).toHaveLength(2);
    expect(document.cues[0]?.text).toBe("first paragraph\n\nsecond paragraph");
    expect(document.cues[1]?.text).toBe("next cue");
  });

  it("keeps the line structure of a multi-line cue", () => {
    const content = "1\n00:00:01,000 --> 00:00:02,000\nline one\nline two\n";

    const document = parseSrt(content);

    expect(document.cues[0]?.segments).toEqual([
      { type: "text", value: "line one" },
      { type: "linebreak", kind: "hard" },
      { type: "text", value: "line two" },
    ]);
  });

  it("ignores legacy X1/Y1/X2/Y2 coordinates after the arrow", () => {
    const content =
      "1\n00:00:01,000 --> 00:00:02,000  X1:100 X2:200 Y1:300 Y2:400\npositioned\n";

    const document = parseSrt(content);

    expect(document.cues).toHaveLength(1);
    expect(document.cues[0]?.start).toBe(1);
    expect(document.cues[0]?.text).toBe("positioned");
    expect(document.warnings).toEqual([]);
  });

  it("swaps reversed timestamps and says so", () => {
    const content = "1\n00:00:05,000 --> 00:00:02,000\nbackwards\n";

    const document = parseSrt(content);

    expect(document.cues[0]?.start).toBe(2);
    expect(document.cues[0]?.end).toBe(5);
    expect(document.warnings.map((warning) => warning.code)).toContain("reversed-timestamps");
  });

  it("skips a malformed cue without losing the rest of the file", () => {
    const content = [
      "1",
      "00:00:01,000 --> 00:00:02,000",
      "good",
      "",
      "2",
      "00:00:xx,000 --> 00:00:04,000",
      "unreachable",
      "",
      "3",
      "00:00:03,000 --> 00:00:04,000",
      "also good",
    ].join("\n");

    const document = parseSrt(content);

    expect(document.cues.map((cue) => cue.text)).toEqual(["good", "also good"]);
    const malformed = document.warnings.find(
      (warning): warning is SubtitleParseWarning => warning.code === "malformed-cue",
    );
    expect(malformed?.line).toBe(5);
    expect(malformed?.detail).toBe("00:00:xx,000 --> 00:00:04,000");
  });

  it("absorbs a block that only looks like a cue into the one above it", () => {
    // Without a timecode of any kind there is nothing to tell the parser that
    // this is a new cue, and swallowing the line would lose dialogue.
    const content = ["1", "00:00:01,000 --> 00:00:02,000", "good", "", "stray line"].join("\n");

    const document = parseSrt(content);

    expect(document.cues).toHaveLength(1);
    expect(document.cues[0]?.text).toBe("good\n\nstray line");
  });

  it("reports a cue that can never be displayed", () => {
    const document = parseSrt("1\n00:00:02,000 --> 00:00:02,000\ninstant\n");

    expect(document.warnings.map((warning) => warning.code)).toContain("zero-duration");
  });

  it("says which way an empty file failed", () => {
    const empty = parseSrt("");
    const blank = parseSrt("\n\n   \n");

    expect(empty.cues).toEqual([]);
    expect(empty.warnings.map((warning) => warning.code)).toEqual(["no-cues"]);
    expect(blank.warnings[0]?.message).toBe("The file is empty");
  });

  it("stops at the cue limit instead of reading the whole file", () => {
    const block = (index: number): string =>
      `${index}\n00:00:0${index},000 --> 00:00:0${index},500\ncue ${index}\n\n`;
    const content = Array.from({ length: 20 }, (_unused, index) => block(index % 9)).join("");

    const document = parseSrt(content, { limits: { maxCues: 5 } });

    expect(document.cues).toHaveLength(5);
    expect(document.warnings.map((warning) => warning.code)).toContain("truncated-cues");
  });

  it("sanitises cue text and keeps the raw markup for round-tripping", () => {
    const content =
      '1\n00:00:01,000 --> 00:00:02,000\n<font color="#00ff00">green</font>\n<script>alert(1)</script>ok\n';

    const document = parseSrt(content);
    const cue = document.cues[0];

    expect(cue?.rawText).toContain("<font color=");
    expect(cue?.rawText).toContain("<script>");
    expect(cue?.text).toBe("green\nok");
    expect(cue?.segments[0]).toEqual({
      type: "font",
      color: "#00ff00",
      children: [{ type: "text", value: "green" }],
    });
  });
});
