import type { MediaError } from "@luma/media-core";
import type { Result } from "@luma/shared";
import { unwrap } from "@luma/shared";
import { describe, expect, it } from "vitest";

import * as index from "./index";
import type {
  BomInfo,
  Cue,
  CueTimelineChange,
  DualSubtitleStateWithChange,
  ParsedSubtitle,
  SanitizeWarning,
  SubtitleDocument,
  SubtitleLine,
  SubtitleParseWarning,
  SubtitleSegment,
  SubtitleStyle,
  SubtitleStylePatch,
  SubtitleWarning,
} from "./index";

/**
 * The barrel is a contract: every name below is documented as reachable from
 * `@luma/subtitles`, so a missing or renamed one is a breaking change rather
 * than an implementation detail.
 */
const FUNCTIONS = [
  // Model and queries.
  "createCue",
  "createDocument",
  "cueAtTime",
  "cueDuration",
  "cueIsActiveAt",
  "cueOverlapsRange",
  "cuesInRange",
  "documentDuration",
  "hasRenderableCues",
  "isBlankLine",
  "renderableCues",
  "splitSourceLines",
  "styleFor",
  // Sanitisation.
  "collectKaraoke",
  "decodeCharacterReferences",
  "isSafeColorValue",
  "parseAssColor",
  "sanitizeSubtitleText",
  "segmentsToPlainText",
  // Parsers.
  "parseSrt",
  "parseSrtTimestamp",
  "parseVtt",
  "parseVttTimestamp",
  "parseAss",
  "parseAssTimestamp",
  "splitAssFields",
  "parseLrc",
  "parseLrcTimestamp",
  "cueFromTextTrackCue",
  "documentFromTextTrackCues",
  "documentFromTextTrack",
  "isEmptyTextTrackCue",
  // Entry point.
  "decodeSubtitleBytes",
  "detectByteOrderMark",
  "detectSubtitleFormat",
  "formatFromFilename",
  "isSubtitleFilename",
  "parseSubtitle",
  "parseSubtitleBytes",
  // Styling.
  "alignmentFromAssNumpad",
  "alignmentFromSsa",
  "alignmentFromVttCue",
  "findSubtitleStylePreset",
  "mergeSubtitleStyle",
  "outlineTextShadow",
  "presetStyle",
  "resolveSubtitleStyle",
  "ssaAlignmentToNumpad",
  "stylePatchFromDefinition",
  "toCssVariables",
] as const;

const CONSTANTS = [
  "DEFAULT_SUBTITLE_LIMITS",
  "SEGMENT_TYPE_NAMES",
  "DEFAULT_PRIMARY_STYLE",
  "DEFAULT_SECONDARY_STYLE",
  "SUBTITLE_ALIGNMENTS",
  "SUBTITLE_CSS_VARIABLE_PREFIX",
  "SUBTITLE_STYLE_DEFAULTS",
  "SUBTITLE_STYLE_PRESETS",
  "SUBTITLE_STYLE_PRESET_IDS",
] as const;

const CLASSES = ["CueTimeline", "DualSubtitleTimeline"] as const;

const SRT_WITH_MARKUP = [
  "1",
  "00:00:01,000 --> 00:00:03,000",
  "<b>Hello</b> <script>alert(1)</script>world",
  "",
].join("\n");

function bytes(...values: readonly number[]): Uint8Array {
  return Uint8Array.from(values);
}

/** Every string in a segment tree, so a caller can assert on all of them. */
function stringsIn(segments: readonly SubtitleSegment[]): string[] {
  const found: string[] = [];
  for (const segment of segments) {
    if (segment.type === "text") found.push(segment.value);
    else if (segment.type === "ruby")
      found.push(...stringsIn(segment.children), ...stringsIn(segment.annotation));
    else if ("children" in segment) found.push(...stringsIn(segment.children));
  }
  return found;
}

describe("@luma/subtitles barrel", () => {
  it("exposes every function it documents", () => {
    for (const name of FUNCTIONS) {
      expect(typeof index[name], name).toBe("function");
    }
  });

  it("exposes the constants and classes it documents", () => {
    for (const name of CONSTANTS) expect(index[name], name).toBeDefined();
    for (const name of CLASSES) expect(typeof index[name], name).toBe("function");

    expect(index.DEFAULT_SUBTITLE_LIMITS.maxCues).toBe(20_000);
    expect(index.SUBTITLE_CSS_VARIABLE_PREFIX).toBe("--luma-subtitle-");
    expect([...index.SUBTITLE_ALIGNMENTS]).toHaveLength(9);
    expect(index.SEGMENT_TYPE_NAMES).toContain("voice");
    expect(index.DEFAULT_PRIMARY_STYLE.fontSize).toBeGreaterThan(
      index.DEFAULT_SECONDARY_STYLE.fontSize,
    );
  });

  it("re-exports the very same objects the subpath modules define", async () => {
    // A re-export that copied or wrapped anything would break identity checks in
    // the React layer's memoisation.
    const [cue, sanitize, format, style, timeline] = await Promise.all([
      import("./cue"),
      import("./sanitize"),
      import("./format"),
      import("./style"),
      import("./timeline"),
    ]);

    expect(index.createCue).toBe(cue.createCue);
    expect(index.sanitizeSubtitleText).toBe(sanitize.sanitizeSubtitleText);
    expect(index.parseSubtitle).toBe(format.parseSubtitle);
    expect(index.toCssVariables).toBe(style.toCssVariables);
    expect(index.CueTimeline).toBe(timeline.CueTimeline);
    expect(index.DEFAULT_PRIMARY_STYLE).toBe(style.DEFAULT_PRIMARY_STYLE);
    // Every parser module is re-exported wholesale, and their names are prefixed
    // by format so the four timestamp readers all survive the trip.
    const parsers = await Promise.all([
      import("./parsers/srt"),
      import("./parsers/vtt"),
      import("./parsers/ass"),
      import("./parsers/lrc"),
    ]);
    expect(index.parseSrt).toBe(parsers[0].parseSrt);
    expect(index.parseVtt).toBe(parsers[1].parseVtt);
    expect(index.parseAss).toBe(parsers[2].parseAss);
    expect(index.parseLrc).toBe(parsers[3].parseLrc);
  });

  it("keeps the four timestamp readers apart", () => {
    expect(index.parseSrtTimestamp("00:00:01,500")).toBe(1.5);
    expect(index.parseVttTimestamp("00:00:01.500")).toBe(1.5);
    expect(index.parseAssTimestamp("0:00:01.50")).toBe(1.5);
    expect(index.parseLrcTimestamp("01:30.50")).toBe(90.5);
  });

  it("declares the types a caller needs to name a document and its parts", () => {
    // A compile-time check: these annotations fail `tsc` if the barrel stops
    // exporting any of these names. The runtime assertions are incidental.
    const parsed: Result<ParsedSubtitle, MediaError> = index.parseSubtitle(SRT_WITH_MARKUP);
    const document: SubtitleDocument = unwrap(parsed).document;
    const cue: Cue | undefined = document.cues[0];
    const segments: readonly SubtitleSegment[] = cue?.segments ?? [];
    const patch: SubtitleStylePatch = { fontSize: 5 };
    const style: SubtitleStyle = index.resolveSubtitleStyle({ cue: patch });
    const line: SubtitleLine = new index.DualSubtitleTimeline({ primary: document.cues }).at(
      1,
    ).primary;
    const change: DualSubtitleStateWithChange | undefined = undefined;
    const cueChange: CueTimelineChange | undefined = undefined;
    const warning: SubtitleWarning | undefined = document.warnings[0];
    const parseWarning: SubtitleParseWarning | undefined = warning as
      SubtitleParseWarning | undefined;
    const sanitizeWarning: SanitizeWarning | undefined = warning as SanitizeWarning | undefined;
    const bom: BomInfo | undefined = index.detectByteOrderMark(bytes(0xef, 0xbb, 0xbf));

    expect(segments.length).toBeGreaterThan(0);
    expect(style.fontSize).toBe(5);
    expect(line.style).toBeDefined();
    expect(change).toBeUndefined();
    expect(cueChange).toBeUndefined();
    expect(parseWarning === undefined || "line" in parseWarning).toBe(true);
    expect(sanitizeWarning === undefined || "message" in sanitizeWarning).toBe(true);
    expect(bom?.encoding).toBe("utf-8-bom");
  });
});

describe("@luma/subtitles end to end", () => {
  it("takes a tagged SRT from bytes to styled dual-subtitle lines", () => {
    const parsed = index.parseSubtitleBytes(
      bytes(0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SRT_WITH_MARKUP)),
      {
        filename: "episode.txt",
      },
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // The `.txt` name did not stop the content from being read as SRT, and the
    // BOM was consumed rather than becoming part of the cue number.
    expect(parsed.value.format).toBe("srt");
    expect(parsed.value.encoding).toBe("utf-8-bom");
    expect(parsed.value.document.cues[0]?.identifier).toBe("1");

    const dual = new index.DualSubtitleTimeline({
      primary: parsed.value.document.cues,
      secondary: [
        index.createCue({ start: 1, end: 3, rawText: "Bonjour", index: 0, idPrefix: "t" }),
      ],
      primaryStyle: { preset: "large" },
    });
    const state = dual.update(2);

    expect(state.changed).toBe(true);
    expect(state.primary.cues.map((entry) => entry.text)).toEqual(["Hello world"]);
    expect(state.secondary.cues.map((entry) => entry.text)).toEqual(["Bonjour"]);
    // The preset reaches the CSS the renderer spreads.
    expect(state.primary.cssVariables["--luma-subtitle-font-size"]).toBe("6cqh");
    expect(state.secondary.cssVariables["--luma-subtitle-font-size"]).toBe("3.4cqh");
    // Two structured lines, not one string with a newline in it.
    expect(state.primary.cssVariables).not.toBe(state.secondary.cssVariables);
  });

  it("never hands markup to the renderer, whatever the file contained", () => {
    const hostile = [
      "1",
      "00:00:01,000 --> 00:00:05,000",
      "<img src=x onerror=alert(1)><script>alert(2)</script>",
      "{\\an8}{\\c&H0000FF&}styled{\\r} text",
      '<a href="javascript:alert(3)">click</a>',
      "",
    ].join("\n");

    const parsed = index.parseSubtitle(hostile, { format: "srt" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const cue = parsed.value.document.cues[0];
    const chunks = stringsIn(cue?.segments ?? []);

    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk).not.toContain("<");
      expect(chunk).not.toContain(">");
      expect(chunk.toLowerCase()).not.toContain("javascript:");
      expect(chunk.toLowerCase()).not.toContain("onerror");
    }
    // The link text survives; only its tag and its URL are gone.
    expect(cue?.text).toContain("click");
    // The raw markup is still on the cue, for the inspector and for re-export,
    // and is documented as the one field that must never be rendered.
    expect(cue?.rawText).toContain("<script>");
  });

  it("applies a delay to whichever track the user is adjusting", () => {
    const cues = [index.createCue({ start: 1, end: 3, rawText: "line", index: 0, idPrefix: "t" })];
    const dual = new index.DualSubtitleTimeline({ primary: cues, secondary: cues });

    dual.setDelays(1000, -1000);

    // Positive delay shows the line later: the primary is empty at 1.5 s and
    // the secondary, pulled earlier, has already started at 0.5 s.
    expect(dual.at(1.5).primary.cues).toEqual([]);
    expect(dual.at(0.5).secondary.cues).toHaveLength(1);
    expect(dual.at(4).secondary.cues).toEqual([]);
  });

  it("survives a file that is subtitles in name only", () => {
    const parsed = index.parseSubtitleBytes(new TextEncoder().encode("not a subtitle file"), {
      filename: "README.md",
    });

    // A `Result`, not a throw: an unusable file is an expected outcome.
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.name).toBe("MediaError");
    expect(parsed.error.details["filename"]).toBe("README.md");
  });
});
