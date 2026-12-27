import { describe, expect, it } from "vitest";

import type { SubtitleSegment } from "./sanitize";
import {
  isSafeColorValue,
  parseAssColor,
  sanitizeSubtitleText,
  segmentsToPlainText,
} from "./sanitize";

/** Every string reachable from a segment tree, for "did this leak?" assertions. */
function allStrings(segments: readonly SubtitleSegment[]): string[] {
  const found: string[] = [];
  const walk = (list: readonly SubtitleSegment[]): void => {
    for (const segment of list) {
      if (segment.type === "text") {
        found.push(segment.value);
        continue;
      }
      if (segment.type === "ruby") {
        walk(segment.children);
        walk(segment.annotation);
        continue;
      }
      if (
        segment.type === "linebreak" ||
        segment.type === "karaoke" ||
        segment.type === "timestamp"
      ) {
        continue;
      }
      found.push(segment.type);
      walk(segment.children);
    }
  };
  walk(segments);
  return found;
}

describe("sanitizeSubtitleText — WebVTT and SRT markup", () => {
  it("builds nested segments instead of a string", () => {
    const result = sanitizeSubtitleText("<b>bold <i>and italic</i></b>", { dialect: "vtt" });

    expect(result.segments).toEqual([
      {
        type: "bold",
        children: [
          { type: "text", value: "bold " },
          { type: "italic", children: [{ type: "text", value: "and italic" }] },
        ],
      },
    ]);
    expect(result.text).toBe("bold and italic");
  });

  it("keeps the tags out of the plain-text projection", () => {
    const result = sanitizeSubtitleText("<b>hi</b> there", { dialect: "vtt" });

    expect(result.text).toBe("hi there");
  });

  it("maps <c.class>, <v Speaker> and <lang> onto their own segments", () => {
    const result = sanitizeSubtitleText("<v Bob><c.loud><lang en>Hi</lang></c></v>", {
      dialect: "vtt",
    });

    expect(result.segments).toEqual([
      {
        type: "voice",
        name: "Bob",
        children: [
          {
            type: "class",
            name: "loud",
            children: [{ type: "lang", language: "en", children: [{ type: "text", value: "Hi" }] }],
          },
        ],
      },
    ]);
  });

  it("puts ruby base text in children and the <rt> annotation in annotation", () => {
    const result = sanitizeSubtitleText("<ruby>漢字<rt>kanji</rt></ruby>", { dialect: "vtt" });

    expect(result.segments).toEqual([
      {
        type: "ruby",
        children: [{ type: "text", value: "漢字" }],
        annotation: [{ type: "text", value: "kanji" }],
      },
    ]);
    // The annotation is not part of the plain text: reading it aloud twice is
    // the classic ruby bug.
    expect(result.text).toBe("漢字");
  });

  it("reads SRT <font> attributes and keeps them off the text", () => {
    const result = sanitizeSubtitleText(
      '<font color="#00ff00" face="Comic Sans MS" size="3">green</font>',
      { dialect: "srt" },
    );

    expect(result.segments).toEqual([
      {
        type: "font",
        color: "#00ff00",
        family: "Comic Sans MS",
        size: 3,
        children: [{ type: "text", value: "green" }],
      },
    ]);
  });

  it("decodes character references after tag extraction, never before", () => {
    const result = sanitizeSubtitleText("&lt;b&gt;not bold&lt;/b&gt; &amp; &#65;", {
      dialect: "vtt",
    });

    // The decoded `<b>` is text, so it produces one text segment and no element.
    expect(result.segments).toEqual([{ type: "text", value: "<b>not bold</b> & A" }]);
  });

  it("leaves an unknown entity literal rather than dropping it", () => {
    const result = sanitizeSubtitleText("&nosuchentity; &larr;", { dialect: "vtt" });

    expect(result.text).toBe("&nosuchentity; ←");
  });

  it("turns a literal newline into a hard line break", () => {
    const result = sanitizeSubtitleText("first\nsecond", { dialect: "srt" });

    expect(result.segments).toEqual([
      { type: "text", value: "first" },
      { type: "linebreak", kind: "hard" },
      { type: "text", value: "second" },
    ]);
  });

  it("records a WebVTT cue timestamp without adding it to the text", () => {
    const result = sanitizeSubtitleText("<00:00:07.250>later", { dialect: "vtt" });

    expect(result.segments).toEqual([
      { type: "timestamp", time: 7.25 },
      { type: "text", value: "later" },
    ]);
    expect(result.text).toBe("later");
  });

  it("tolerates an unclosed and a mismatched tag", () => {
    expect(sanitizeSubtitleText("<b>dangling", { dialect: "vtt" }).segments).toEqual([
      { type: "bold", children: [{ type: "text", value: "dangling" }] },
    ]);
    expect(sanitizeSubtitleText("<b>ok</i>", { dialect: "vtt" }).segments).toEqual([
      { type: "bold", children: [{ type: "text", value: "ok" }] },
    ]);
  });

  it("leaves markup literal in lyric and plain dialects", () => {
    const result = sanitizeSubtitleText("a <b>bold</b> claim", { dialect: "lrc" });

    expect(result.segments).toEqual([{ type: "text", value: "a <b>bold</b> claim" }]);
  });
});

describe("sanitizeSubtitleText — ASS overrides", () => {
  it("applies \\b, \\i, \\u and \\s as nested segments", () => {
    const result = sanitizeSubtitleText(
      "{\\b1}bold{\\b0} {\\i1}it{\\i0} {\\u1}u{\\u0} {\\s1}s{\\s0}",
      {
        dialect: "ass",
      },
    );

    expect(result.text).toBe("bold it u s");
    expect(result.segments.map((segment) => segment.type)).toEqual([
      "bold",
      "text",
      "italic",
      "text",
      "underline",
      "text",
      "strike",
    ]);
  });

  it("reverses the byte order of an ASS colour", () => {
    // &HBBGGRR: blue 00, green 00, red FF is pure red.
    const result = sanitizeSubtitleText("{\\c&H0000FF&}red", { dialect: "ass" });

    expect(result.segments).toEqual([
      { type: "color", color: "#ff0000", children: [{ type: "text", value: "red" }] },
    ]);
  });

  it("carries the font name and the size relative to the style's own size", () => {
    const result = sanitizeSubtitleText("{\\fnVerdana\\fs+10}big", {
      dialect: "ass",
      baseline: { fontSize: 40 },
    });

    expect(result.segments).toEqual([
      {
        type: "font",
        family: "Verdana",
        size: 50,
        children: [{ type: "text", value: "big" }],
      },
    ]);
  });

  it("lifts \\pos, \\an, \\a and \\fad into directives rather than segments", () => {
    const result = sanitizeSubtitleText("{\\an8\\pos(320,100)\\fad(200,300)}sign", {
      dialect: "ass",
    });

    expect(result.segments).toEqual([{ type: "text", value: "sign" }]);
    expect(result.directives).toEqual([
      { kind: "alignment", value: 8, scheme: "numpad" },
      { kind: "position", x: 320, y: 100 },
      { kind: "fade", fadeInMs: 200, fadeOutMs: 300 },
    ]);
  });

  it("reads the SSA alignment scheme through \\a", () => {
    const result = sanitizeSubtitleText("{\\a9}middle", { dialect: "ass" });

    expect(result.directives).toEqual([{ kind: "alignment", value: 9, scheme: "ssa" }]);
  });

  it("closes every open override on \\r", () => {
    const result = sanitizeSubtitleText("{\\b1\\i1}styled{\\r}plain", { dialect: "ass" });

    expect(result.text).toBe("styledplain");
    expect(result.segments).toEqual([
      {
        type: "bold",
        children: [{ type: "italic", children: [{ type: "text", value: "styled" }] }],
      },
      { type: "text", value: "plain" },
    ]);
    expect(result.directives).toContainEqual({ kind: "reset" });
  });

  it("converts \\N, \\n and \\h to the right break characters", () => {
    const result = sanitizeSubtitleText("a\\Nb\\nc\\hd", { dialect: "ass" });

    expect(result.segments).toEqual([
      { type: "text", value: "a" },
      { type: "linebreak", kind: "hard" },
      { type: "text", value: "b" },
      { type: "linebreak", kind: "soft" },
      { type: "text", value: "c" },
      { type: "text", value: " " },
      { type: "text", value: "d" },
    ]);
    expect(result.text.codePointAt(0)).toBe(0x61);
    // A non-breaking space really is U+00A0, not a space: that is the whole
    // point of \h and it is invisible in a diff.
    expect(result.text.includes(" ")).toBe(true);
  });

  it("records karaoke syllables and does not claim to render them", () => {
    const result = sanitizeSubtitleText("{\\k50}la{\\kf30}la{\\ko20}la", { dialect: "ass" });

    expect(result.karaoke).toEqual([
      { text: "la", durationMs: 500, kind: "k" },
      { text: "la", durationMs: 300, kind: "kf" },
      { text: "la", durationMs: 200, kind: "ko" },
    ]);
    expect(result.text).toBe("lalala");
  });

  it("drops vector drawing commands and says so", () => {
    const result = sanitizeSubtitleText("{\\p1}m 0 0 l 100 0 100 100{\\p0}", { dialect: "ass" });

    expect(result.segments).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).toContain("unsupported-tag");
  });

  it("counts tags it parses but does not apply", () => {
    const result = sanitizeSubtitleText("{\\blur2\\fscx120}text", { dialect: "ass" });

    expect(result.text).toBe("text");
    expect(result.ignoredTagCount).toBe(2);
    expect(result.warnings).toEqual([]);
  });

  it("accepts {\\...} overrides in an SRT file and leaves other braces alone", () => {
    // Release groups put ASS alignment overrides in SRT files, but a literal
    // brace in dialogue (song lyrics) must survive.
    expect(sanitizeSubtitleText("{\\an8}sign", { dialect: "srt" }).directives).toEqual([
      { kind: "alignment", value: 8, scheme: "numpad" },
    ]);
    expect(sanitizeSubtitleText("♪ {music} ♪", { dialect: "srt" }).text).toBe("♪ {music} ♪");
  });

  it("treats an unterminated override block as text", () => {
    const result = sanitizeSubtitleText("{\\b1 never closed", { dialect: "ass" });

    expect(result.text).toBe("{\\b1 never closed");
    expect(result.segments).toEqual([{ type: "text", value: "{\\b1 never closed" }]);
  });
});

describe("sanitizeSubtitleText — hostile input", () => {
  it("drops element content, not just tags, for script-like elements", () => {
    for (const payload of [
      "<script>alert(1)</script>visible",
      "<script><b>alert(1)</b></script>visible",
      "<style>body{display:none}</style>visible",
      "<iframe src='https://evil.example'></iframe>visible",
      "<svg><script>alert(1)</script></svg>visible",
      "<noscript>alert(1)</noscript>visible",
    ]) {
      const result = sanitizeSubtitleText(payload, { dialect: "vtt" });

      expect(result.text).toBe("visible");
      expect(allStrings(result.segments).join("|")).not.toContain("alert");
      expect(allStrings(result.segments).join("|")).not.toContain("evil.example");
    }
  });

  it("drops the rest of the cue after an unclosed script element", () => {
    // Fail closed: a `<script>` with no closing tag swallows the remainder
    // rather than letting its body out as text.
    const result = sanitizeSubtitleText("before<script>alert(1)after", { dialect: "vtt" });

    expect(result.text).toBe("before");
  });

  it("discards tags it has no model for, keeping their text", () => {
    const result = sanitizeSubtitleText(
      '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a>',
      {
        dialect: "vtt",
      },
    );

    expect(result.text).toBe("x");
    expect(result.warnings.map((warning) => warning.code)).toEqual([
      "dropped-markup",
      "dropped-markup",
    ]);
    expect(allStrings(result.segments).join("|")).not.toContain("alert");
  });

  it("cannot be made to emit a handler attribute through an allowed tag", () => {
    const result = sanitizeSubtitleText('<b onclick="alert(1)" style="background:url(x)">x</b>', {
      dialect: "vtt",
    });

    expect(result.segments).toEqual([{ type: "bold", children: [{ type: "text", value: "x" }] }]);
    // The whole point: a segment cannot carry an attribute it has no field for.
    expect(JSON.stringify(result.segments)).not.toContain("onclick");
  });

  it("rejects unsafe values in every attribute it does model", () => {
    const payloads = [
      '<font color="javascript:alert(1)">x</font>',
      '<font color="url(https://evil.example/a.png)">x</font>',
      '<font color="expression(alert(1))">x</font>',
      '<font color="red;background:url(x)">x</font>',
      '<font face="Arial;background:url(x)">x</font>',
    ];

    for (const payload of payloads) {
      const result = sanitizeSubtitleText(payload, { dialect: "srt" });
      const font = result.segments[0];

      expect(font?.type).toBe("font");
      expect(JSON.stringify(result.segments)).not.toContain("url(");
      expect(JSON.stringify(result.segments)).not.toContain("expression(");
      expect(JSON.stringify(result.segments)).not.toContain("javascript:");
      expect(JSON.stringify(result.segments)).not.toContain(";");
    }
  });

  it("rejects a class or voice name carrying punctuation it cannot hold", () => {
    const result = sanitizeSubtitleText("<v javascript:alert(1)>x</v><c.></c>", { dialect: "vtt" });

    expect(result.text).toBe("x");
    expect(JSON.stringify(result.segments)).not.toContain("javascript");
  });

  it("never produces a segment whose text contains angle brackets from markup", () => {
    const payload = "<b><i><u><c><v A><lang en><ruby>a<rt>b</rt></ruby>";

    for (const dialect of ["vtt", "srt", "auto"] as const) {
      for (const value of allStrings(sanitizeSubtitleText(payload, { dialect }).segments)) {
        expect(value).not.toContain("<");
        expect(value).not.toContain(">");
      }
    }
  });

  it("bounds nesting depth and keeps the text", () => {
    const result = sanitizeSubtitleText("<b>".repeat(100) + "deep" + "</b>".repeat(100), {
      dialect: "vtt",
    });

    expect(result.text).toBe("deep");
    expect(result.warnings.filter((warning) => warning.code === "too-deep").length).toBeGreaterThan(
      0,
    );

    let depth = 0;
    let current: SubtitleSegment | undefined = result.segments[0];
    while (current !== undefined && "children" in current && current.children.length > 0) {
      depth++;
      current = current.children[0];
    }
    expect(depth).toBe(8);
  });

  it("truncates oversized cue text instead of allocating for it", () => {
    const result = sanitizeSubtitleText("x".repeat(200_000), { dialect: "srt" });

    expect(result.text).toHaveLength(4096);
    expect(result.warnings.map((warning) => warning.code)).toEqual(["truncated-text"]);
  });

  it("reads no tag the truncation point cut in half", () => {
    // The tag's `>` falls past the limit, so the opening `<b` stays text: the
    // truncation is applied to the raw characters, before any markup reading.
    const result = sanitizeSubtitleText("a".repeat(4090) + "<b" + "x".repeat(50) + ">", {
      dialect: "vtt",
    });

    expect(result.text).toHaveLength(4096);
    expect(result.segments.every((segment) => segment.type === "text")).toBe(true);
  });

  it("bounds the number of segments one cue can produce", () => {
    const result = sanitizeSubtitleText("<b>a</b>".repeat(500), {
      dialect: "vtt",
      limits: { maxSegmentsPerCue: 10 },
    });

    expect(result.text.length).toBeLessThan(500);
    expect(result.warnings.map((warning) => warning.code)).toContain("too-many-segments");
  });

  it("caps the warning list", () => {
    const result = sanitizeSubtitleText("<b>".repeat(50) + "x", {
      dialect: "vtt",
      limits: { maxWarnings: 3 },
    });

    expect(result.warnings).toHaveLength(4);
    expect(result.warnings[3]?.code).toBe("too-many-warnings");
  });

  it("leaves an unterminated override block alone however many there are", () => {
    // In the ASS dialect every brace group is stripped, so a missing `}` must
    // not let the scanner fall into a state where the text disappears.
    const repeated = "{\\b1".repeat(1000);
    const result = sanitizeSubtitleText(repeated + "end", { dialect: "ass" });

    expect(result.text).toBe(repeated + "end");
    expect(result.segments).toEqual([{ type: "text", value: repeated + "end" }]);
  });

  it("splits a tag name from the argument that runs into it", () => {
    // `\fnVerdana` has no separator between name and argument, while `\fscx120`
    // must not be read as `fs`. Both directions are checked because a
    // run-of-letters rule gets one of them wrong.
    expect(sanitizeSubtitleText("{\\fnVerdana}x", { dialect: "ass" }).segments).toEqual([
      { type: "font", family: "Verdana", children: [{ type: "text", value: "x" }] },
    ]);
    expect(sanitizeSubtitleText("{\\fnNoto Sans}x", { dialect: "ass" }).segments).toEqual([
      { type: "font", family: "Noto Sans", children: [{ type: "text", value: "x" }] },
    ]);
    expect(sanitizeSubtitleText("{\\fs-5}x", { dialect: "ass" }).segments).toEqual([
      { type: "text", value: "x" },
    ]);
    expect(sanitizeSubtitleText("<v Speaker>hi</v> after", { dialect: "vtt" }).segments).toEqual([
      { type: "voice", name: "Speaker", children: [{ type: "text", value: "hi" }] },
      { type: "text", value: " after" },
    ]);
    expect(sanitizeSubtitleText("{\\fscx150}x", { dialect: "ass" }).ignoredTagCount).toBe(1);
    expect(sanitizeSubtitleText("{\\nonsense}x", { dialect: "ass" }).directives).toEqual([
      { kind: "unsupported", name: "nonsense" },
    ]);
  });
});

describe("colour and entity helpers", () => {
  it("converts ASS packed colours and SSA decimals", () => {
    expect(parseAssColor("&H00FFFFFF")).toBe("#ffffff");
    expect(parseAssColor("&H000000FF&")).toBe("#ff0000");
    expect(parseAssColor("&HFF0000&")).toBe("#0000ff");
    // SSA wrote colours as decimals; -1 means "no colour" and renders white.
    expect(parseAssColor("16777215")).toBe("#ffffff");
    expect(parseAssColor("-1")).toBe("#ffffff");
    expect(parseAssColor("not a colour")).toBeUndefined();
    expect(parseAssColor("&HGGGGGG&")).toBeUndefined();
  });

  it("accepts only colour syntaxes that cannot reference anything", () => {
    for (const safe of [
      "#fff",
      "#ffff",
      "#ffffff",
      "#ffffffff",
      "red",
      "RED",
      "rgb(1, 2, 3)",
      "hsl(1, 2%, 3%)",
    ]) {
      expect(isSafeColorValue(safe)).toBe(true);
    }
    for (const unsafe of [
      "",
      "url(#x)",
      "expression(alert(1))",
      "javascript:alert(1)",
      "red;}",
      "var(--x)",
      "rgb(1,2,3);}",
      "attr(data-x)",
    ]) {
      expect(isSafeColorValue(unsafe)).toBe(false);
    }
  });

  it("projects segments to plain text without doubling ruby annotations", () => {
    const segments: SubtitleSegment[] = [
      { type: "bold", children: [{ type: "text", value: "a" }] },
      { type: "linebreak", kind: "hard" },
      {
        type: "ruby",
        children: [{ type: "text", value: "b" }],
        annotation: [{ type: "text", value: "c" }],
      },
    ];

    expect(segmentsToPlainText(segments)).toBe("a\nb");
  });
});
