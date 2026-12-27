import { describe, expect, it } from "vitest";

import type { SubtitleParseWarning } from "../cue";
import { parseVtt, parseVttTimestamp } from "./vtt";

describe("parseVttTimestamp", () => {
  it("reads both the long and the short form", () => {
    expect(parseVttTimestamp("00:00:01.500")).toBe(1.5);
    expect(parseVttTimestamp("01:02.250")).toBe(62.25);
    expect(parseVttTimestamp("01:02:03.004")).toBe(3723.004);
  });

  it("rejects anything else", () => {
    expect(parseVttTimestamp("")).toBeUndefined();
    expect(parseVttTimestamp("1.5")).toBeUndefined();
    expect(parseVttTimestamp("00:00:01")).toBeUndefined();
  });
});

describe("parseVtt", () => {
  const file = [
    "WEBVTT - My title",
    "Kind: captions",
    "Language: en",
    "",
    "NOTE This is a note",
    "spanning two lines",
    "",
    "STYLE",
    "::cue(.loud) {",
    "  color: yellow;",
    "  background-image: url(https://evil.example/x.png);",
    "}",
    "",
    "REGION",
    "id:speaker",
    "width:40%",
    "lines:3",
    "regionanchor:0%,100%",
    "viewportanchor:10%,90%",
    "scroll:up",
    "",
    "intro",
    "00:00:01.000 --> 00:00:03.000 align:start line:10%",
    "<v Bob><b>Hello</b> there</v>",
    "",
    "00:01:00.000 --> 00:01:02.000",
    "<00:01:00.500>timed",
    "",
  ].join("\n");

  it("reads the header, the notes, the stylesheet and the regions", () => {
    const document = parseVtt(file);

    expect(document.format).toBe("vtt");
    expect(document.title).toBe("My title");
    expect(document.language).toBe("en");
    expect(document.metadata["Kind"]).toBe("captions");
    expect(document.warnings).toEqual([]);

    expect(document.notes).toEqual([{ text: "This is a note\nspanning two lines", line: 5 }]);
    // `url()` is the usual way a stylesheet would make the viewer's machine
    // fetch something, so it must not survive into the declaration map.
    expect(document.styleSheets).toEqual([
      { className: "loud", declarations: { color: "yellow" } },
    ]);
    expect(document.regions).toEqual([
      {
        id: "speaker",
        width: 40,
        lines: 3,
        regionAnchor: { x: 0, y: 100 },
        viewportAnchor: { x: 10, y: 90 },
        scroll: "up",
      },
    ]);
  });

  it("parses the cues and their settings", () => {
    const document = parseVtt(file);

    expect(document.cues).toHaveLength(2);
    expect(document.cues[0]?.identifier).toBe("intro");
    expect(document.cues[0]?.start).toBe(1);
    expect(document.cues[0]?.end).toBe(3);
    // `align:start` with `line:10%` is the top-left corner.
    expect(document.cues[0]?.alignment).toBe("top-left");
    expect(document.cues[0]?.text).toBe("Hello there");
    expect(document.cues[0]?.segments).toEqual([
      {
        type: "voice",
        name: "Bob",
        children: [
          { type: "bold", children: [{ type: "text", value: "Hello" }] },
          { type: "text", value: " there" },
        ],
      },
    ]);
    expect(document.cues[1]?.start).toBe(60);
    expect(document.cues[1]?.segments).toEqual([
      { type: "timestamp", time: 60.5 },
      { type: "text", value: "timed" },
    ]);
  });

  it("accepts a bare header and no title", () => {
    const document = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n");

    expect(document.title).toBeUndefined();
    expect(document.warnings).toEqual([]);
    expect(document.cues).toHaveLength(1);
  });

  it("reads a region whose settings are on one line", () => {
    const document = parseVtt(
      [
        "WEBVTT",
        "",
        "REGION",
        "id:r1 width:50% lines:2",
        "",
        "00:00:01.000 --> 00:00:02.000 region:r1",
        "x",
      ].join("\n"),
    );

    expect(document.regions).toEqual([{ id: "r1", width: 50, lines: 2 }]);
    expect(document.warnings).toEqual([]);
  });

  it("reports a cue that references a region the file never declared", () => {
    const document = parseVtt(
      ["WEBVTT", "", "00:00:01.000 --> 00:00:02.000 region:missing", "x"].join("\n"),
    );

    const warning = document.warnings.find((entry) => entry.code === "unsupported-feature");
    expect(warning?.message).toContain("missing");
    expect(document.regions).toEqual([]);
  });

  it("swaps reversed cue timestamps", () => {
    const document = parseVtt("WEBVTT\n\n00:00:05.000 --> 00:00:02.000\nbackwards\n");

    expect(document.cues[0]?.start).toBe(2);
    expect(document.cues[0]?.end).toBe(5);
    expect(document.warnings.map((warning) => warning.code)).toContain("reversed-timestamps");
  });

  it("skips a block that is neither a cue nor a recognised block", () => {
    const document = parseVtt(
      [
        "WEBVTT",
        "",
        "junk without a timing line",
        "",
        "00:00:01.000 --> 00:00:02.000",
        "real",
      ].join("\n"),
    );

    expect(document.cues.map((cue) => cue.text)).toEqual(["real"]);
    const warning = document.warnings.find(
      (entry): entry is SubtitleParseWarning => entry.code === "malformed-cue",
    );
    expect(warning?.line).toBe(3);
    expect(warning?.detail).toBe("junk without a timing line");
  });

  it("warns when the file has no header at all", () => {
    const document = parseVtt("00:00:01.000 --> 00:00:02.000\nno header\n");

    expect(document.cues).toHaveLength(1);
    expect(document.warnings.map((warning) => warning.code)).toEqual(["malformed-header"]);
  });

  it("warns when a STYLE block declares nothing usable", () => {
    const document = parseVtt("WEBVTT\n\nSTYLE\n::cue { background-image: url(x.png) }\n");

    expect(document.styleSheets).toEqual([]);
    expect(document.warnings.map((warning) => warning.code)).toEqual([
      "malformed-block",
      "no-cues",
    ]);
  });

  it("never lets markup in a cue reach the plain text", () => {
    const document = parseVtt(
      [
        "WEBVTT",
        "",
        "00:00:01.000 --> 00:00:02.000",
        "<b>bold</b><script>alert(1)</script>ok",
      ].join("\n"),
    );

    expect(document.cues[0]?.text).toBe("boldok");
    expect(document.cues[0]?.rawText).toBe("<b>bold</b><script>alert(1)</script>ok");
  });

  it("drops CSS background shorthand and image-set/var/attr functions from STYLE blocks", () => {
    const document = parseVtt(
      [
        "WEBVTT",
        "",
        "STYLE",
        "::cue { background: image-set(url(https://evil.example/a) 1x); color: var(--x); background-color: #112233 }",
        "::cue(.hi) { color: #ffee00 }",
        "",
        "00:00:01.000 --> 00:00:02.000",
        "styled",
      ].join("\n"),
    );

    expect(document.styleSheets).toEqual([
      { declarations: { "background-color": "#112233" } },
      { className: "hi", declarations: { color: "#ffee00" } },
    ]);
  });

  it("bounds warnings and handles malformed timing lines linearly", () => {
    const junk = Array.from({ length: 300 }, (_, i) => `junk-${i}`).join("\n\n");
    const document = parseVtt(`WEBVTT\n\n${junk}\n\n${" ".repeat(5000)}--> 00:00:02.000\nok\n`);
    expect(document.warnings.length).toBeLessThanOrEqual(202);
  });
});
