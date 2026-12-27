/**
 * WebVTT (`.vtt`) parser.
 *
 * Follows the W3C WebVTT file structure: an optional `WEBVTT` header with header
 * text and metadata, then blocks separated by blank lines. A block is one of
 * `NOTE`, `STYLE`, `REGION` or a cue (optional identifier, timing line with
 * settings, payload).
 *
 * Two deliberate scoping decisions:
 *
 *  - `REGION` blocks are parsed and recorded on the document, but laying regions
 *    out on screen is out of scope. Luma positions cues with its own alignment
 *    model so that a user's style overrides apply identically across SRT, VTT,
 *    ASS and LRC; a region-based layout would bypass all of that. Region ids in
 *    cue settings are validated so a broken reference is not mistaken for a
 *    broken file.
 *  - `STYLE` blocks contain CSS, which is *not* stored verbatim. Only a
 *    whitelist of cue-affecting properties survives, `url()` and anything that
 *    could fetch or evaluate is dropped, and the result is a declaration map
 *    rather than text a caller could inject into a `<style>` element.
 */

import { parseClock } from "@luma/shared";

import type {
  Cue,
  SubtitleCueStyleSheet,
  SubtitleDocument,
  SubtitleNote,
  SubtitleParseOptions,
  SubtitleParseWarning,
  SubtitleRegion,
} from "../cue";
import { createCue, createDocument, splitSourceLines } from "../cue";
import { alignmentFromVttCue } from "../style";

export type VttParseOptions = SubtitleParseOptions;

/** `HH:MM:SS.mmm` or `MM:SS.mmm`; the spec allows a comma in practice. */
const TIMESTAMP = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/;
const PERCENTAGE = /^(\d{1,3}(?:\.\d+)?)%$/;
const REGION_ID = /^[^\s:]{1,255}$/;

function pushBoundedWarning(
  warnings: SubtitleParseWarning[],
  warning: SubtitleParseWarning,
  maxWarnings: number,
): void {
  if (warnings.length < maxWarnings) warnings.push(warning);
}

export function parseVttTimestamp(value: string): number | undefined {
  const trimmed = value.trim();
  const match = TIMESTAMP.exec(trimmed);
  if (!match) return undefined;

  const hours = match[1];
  const minutes = match[2];
  const seconds = match[3];
  const milliseconds = match[4];
  if (minutes === undefined || seconds === undefined || milliseconds === undefined) {
    return undefined;
  }

  const base = hours === undefined ? `${minutes}:${seconds}` : `${hours}:${minutes}:${seconds}`;
  return parseClock(`${base}.${milliseconds.padEnd(3, "0")}`) ?? undefined;
}

interface VttCueSettings {
  readonly align?: string;
  readonly linePercent?: number;
  readonly positionPercent?: number;
  readonly sizePercent?: number;
  readonly vertical?: "rl" | "lr";
  readonly regionId?: string;
}

export function parseVtt(content: string, options: VttParseOptions = {}): SubtitleDocument {
  const warnings: SubtitleParseWarning[] = [];
  const lines = splitSourceLines(content);
  const maxCues = options.limits?.maxCues ?? 20_000;
  const maxWarnings = options.limits?.maxWarnings ?? 200;

  const cues: Cue[] = [];
  const regionReferences: Array<{ readonly id: string; readonly line: number }> = [];
  const notes: SubtitleNote[] = [];
  const regions: SubtitleRegion[] = [];
  const styleSheets: SubtitleCueStyleSheet[] = [];
  const metadata: Record<string, string> = {};

  let title = options.title;
  let language = options.language;
  let sawHeader = false;
  let truncated = false;

  const blocks = splitIntoBlocks(lines);

  for (const block of blocks) {
    const first = block.lines[0]?.trim() ?? "";
    const lineNumber = block.startLine + 1;

    if (first.startsWith("WEBVTT")) {
      sawHeader = true;
      if (block.lines.length > 1) {
        for (const headerLine of block.lines.slice(1)) {
          const entry = splitHeaderEntry(headerLine);
          if (!entry) continue;
          const lowerKey = entry.key.toLowerCase();
          if (lowerKey === "__proto__" || lowerKey === "constructor" || lowerKey === "prototype") {
            continue;
          }
          metadata[entry.key] = entry.value;
          if (lowerKey === "title" && title === undefined) title = entry.value;
          if (lowerKey === "language" && language === undefined) {
            language = entry.value;
          }
        }
      }
      const headerText = parseHeaderText(first);
      if (headerText !== undefined && title === undefined) title = headerText;
      continue;
    }

    if (first === "NOTE" || first.startsWith("NOTE ") || first.startsWith("NOTE\t")) {
      notes.push({
        text: block.lines
          .slice(first === "NOTE" ? 1 : 0)
          .join("\n")
          .replace(/^NOTE[ \t]?/, "")
          .trim(),
        line: lineNumber,
      });
      continue;
    }

    if (first === "STYLE") {
      const sheets = parseStyleBlock(block.lines.slice(1).join("\n"));
      if (sheets.length > 0) styleSheets.push(...sheets);
      else {
        pushBoundedWarning(
          warnings,
          {
            code: "malformed-block",
            message: "Ignored a STYLE block with no usable cue declarations",
            line: lineNumber,
          },
          maxWarnings,
        );
      }
      continue;
    }

    if (first === "REGION") {
      const region = parseRegionBlock(block.lines.slice(1));
      if (region) regions.push(region);
      else {
        pushBoundedWarning(
          warnings,
          {
            code: "malformed-block",
            message: "Ignored a REGION block with no id",
            line: lineNumber,
          },
          maxWarnings,
        );
      }
      continue;
    }

    if (cues.length >= maxCues) {
      truncated = true;
      break;
    }

    const cue = parseCueBlock(block, cues.length, options, warnings, regionReferences, maxWarnings);
    if (cue) cues.push(cue);
  }

  const declaredRegions = new Set(regions.map((region) => region.id));
  for (const reference of regionReferences) {
    if (declaredRegions.has(reference.id)) continue;
    pushBoundedWarning(
      warnings,
      {
        code: "unsupported-feature",
        message: `Cue references the undeclared region "${reference.id}"`,
        line: reference.line,
      },
      maxWarnings,
    );
  }

  if (!sawHeader) {
    warnings.push({
      code: "malformed-header",
      message: "File does not begin with a WEBVTT header; it was parsed as WebVTT anyway",
    });
  }
  if (truncated) {
    warnings.push({
      code: "truncated-cues",
      message: `File contains more than ${maxCues} cues; the rest were ignored`,
    });
  }
  if (cues.length === 0 && !truncated) {
    warnings.push({
      code: "no-cues",
      message: content.trim() === "" ? "The file is empty" : "No cues could be read from this file",
    });
  }

  return createDocument({
    cues,
    format: "vtt",
    language,
    title,
    metadata,
    warnings,
    notes,
    regions,
    styleSheets,
  });
}

interface Block {
  readonly lines: readonly string[];
  /** 0-based index of the block's first line in the source. */
  readonly startLine: number;
}

function splitIntoBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let current: string[] = [];
  let start = 0;

  const flush = (): void => {
    if (current.length > 0) blocks.push({ lines: current, startLine: start });
    current = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (current.length === 0) start = i;
    current.push(line);
  }
  flush();

  return blocks;
}

/**
 * `WEBVTT` alone, `WEBVTT - Some title`, or `WEBVTT Some header text`.
 * The leading dash is a convention rather than part of the format, so it is
 * stripped before the text is used as a title.
 */
function parseHeaderText(firstLine: string): string | undefined {
  const rest = firstLine.slice("WEBVTT".length).trim();
  if (rest === "") return undefined;
  const withoutDash = rest.startsWith("-") ? rest.slice(1).trim() : rest;
  return withoutDash === "" ? undefined : withoutDash;
}

function splitHeaderEntry(line: string): { key: string; value: string } | undefined {
  const separator = line.indexOf(":");
  if (separator <= 0) return undefined;
  const key = line.slice(0, separator).trim();
  const value = line.slice(separator + 1).trim();
  if (key === "") return undefined;
  return { key, value };
}

function parseCueBlock(
  block: Block,
  index: number,
  options: VttParseOptions,
  warnings: SubtitleParseWarning[],
  regionReferences: Array<{ readonly id: string; readonly line: number }>,
  maxWarnings: number,
): Cue | undefined {
  const lineNumber = block.startLine + 1;
  const first = block.lines[0] ?? "";

  let identifier: string | undefined;
  let timingLine = first;
  let payloadFrom = 1;

  if (!first.includes("-->")) {
    // The identifier line cannot contain "-->" per the spec, so this is the
    // only other possibility for a cue block.
    const second = block.lines[1];
    if (second === undefined || !second.includes("-->")) {
      pushBoundedWarning(
        warnings,
        {
          code: "malformed-cue",
          message: "Skipped a block that is not a cue",
          line: lineNumber,
          detail: first.slice(0, 80),
        },
        maxWarnings,
      );
      return undefined;
    }
    identifier = first;
    timingLine = second;
    payloadFrom = 2;
  }

  const timing = parseTimingLine(timingLine);
  if (!timing) {
    pushBoundedWarning(
      warnings,
      {
        code: "invalid-timestamp",
        message: "Skipped a cue whose timing line could not be parsed",
        line: lineNumber,
        detail: timingLine.slice(0, 80),
      },
      maxWarnings,
    );
    return undefined;
  }

  if (timing.reversed) {
    pushBoundedWarning(
      warnings,
      {
        code: "reversed-timestamps",
        message: "Cue ends before it starts; the timestamps were swapped",
        line: lineNumber + (payloadFrom === 2 ? 1 : 0),
      },
      maxWarnings,
    );
  }

  const rawText = block.lines
    .slice(payloadFrom)
    .join("\n")
    .replace(/^\n+|\n+$/g, "");

  if (timing.settings.regionId !== undefined) {
    regionReferences.push({ id: timing.settings.regionId, line: lineNumber });
  }

  return createCue({
    start: timing.start,
    end: timing.end,
    rawText,
    index,
    idPrefix: "vtt",
    dialect: "vtt",
    limits: options.limits,
    ...(identifier === undefined ? {} : { identifier }),
    alignment: alignmentFromVttCue(timing.settings.align, timing.settings.linePercent),
    source: "dialogue",
  });
}

interface VttTiming {
  readonly start: number;
  readonly end: number;
  readonly reversed: boolean;
  readonly settings: VttCueSettings;
}

function parseTimingLine(line: string): VttTiming | undefined {
  const trimmed = line.trim();
  let arrowIndex = trimmed.indexOf("--->");
  let arrowLength = 4;
  if (arrowIndex === -1) {
    arrowIndex = trimmed.indexOf("-->");
    arrowLength = 3;
  }
  if (arrowIndex === -1) return undefined;

  const left = trimmed.slice(0, arrowIndex).trim();
  const right = trimmed.slice(arrowIndex + arrowLength).trim();
  if (right === "") return undefined;

  const firstSpace = right.search(/\s/);
  const endToken = firstSpace === -1 ? right : right.slice(0, firstSpace);
  const settingsRaw = firstSpace === -1 ? "" : right.slice(firstSpace + 1).trim();

  const start = parseVttTimestamp(left);
  const end = parseVttTimestamp(endToken);
  if (start === undefined || end === undefined) return undefined;

  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
    reversed: end < start,
    settings: parseCueSettings(settingsRaw),
  };
}

/**
 * Cue settings are `key:value` pairs separated by whitespace.
 *
 * Values beyond alignment are validated but not applied; see the module note on
 * regions. Invalid values are ignored rather than rejecting the cue: a cue with
 * a typo in `align:` is still perfectly watchable.
 */
function parseCueSettings(source: string): VttCueSettings {
  let align: string | undefined;
  let linePercent: number | undefined;
  let positionPercent: number | undefined;
  let sizePercent: number | undefined;
  let vertical: "rl" | "lr" | undefined;
  let regionId: string | undefined;

  for (const token of source.trim().split(/\s+/)) {
    const separator = token.indexOf(":");
    if (separator <= 0) continue;
    const key = token.slice(0, separator).toLowerCase();
    const value = token.slice(separator + 1);
    if (value === "") continue;

    switch (key) {
      case "align": {
        const candidate = value.toLowerCase();
        if (["start", "center", "end", "left", "right"].includes(candidate)) align = candidate;
        break;
      }
      case "line": {
        const [position] = value.split(",");
        linePercent = readPercentage(position);
        break;
      }
      case "position": {
        const [position] = value.split(",");
        positionPercent = readPercentage(position);
        break;
      }
      case "size":
        sizePercent = readPercentage(value);
        break;
      case "vertical": {
        const candidate = value.toLowerCase();
        if (candidate === "rl" || candidate === "lr") vertical = candidate;
        break;
      }
      case "region":
        if (REGION_ID.test(value)) regionId = value;
        break;
      default:
        break;
    }
  }

  return {
    ...(align === undefined ? {} : { align }),
    ...(linePercent === undefined ? {} : { linePercent }),
    ...(positionPercent === undefined ? {} : { positionPercent }),
    ...(sizePercent === undefined ? {} : { sizePercent }),
    ...(vertical === undefined ? {} : { vertical }),
    ...(regionId === undefined ? {} : { regionId }),
  };
}

function readPercentage(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = PERCENTAGE.exec(value);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : undefined;
}

function parseRegionBlock(lines: readonly string[]): SubtitleRegion | undefined {
  let id: string | undefined;
  let width: number | undefined;
  let lineCount: number | undefined;
  let regionAnchor: { x: number; y: number } | undefined;
  let viewportAnchor: { x: number; y: number } | undefined;
  let scroll: "up" | "none" | undefined;

  // Settings may be separated by newlines or by spaces: both spellings are in
  // the wild, and the specification's parser splits the whole block on
  // whitespace rather than treating each line as one setting.
  for (const token of lines.join(" ").split(/[ \t]+/)) {
    const separator = token.indexOf(":");
    if (separator <= 0) continue;
    const key = token.slice(0, separator).trim().toLowerCase();
    const value = token.slice(separator + 1).trim();

    switch (key) {
      case "id":
        id = REGION_ID.test(value) ? value : undefined;
        break;
      case "width":
        width = readPercentage(value);
        break;
      case "lines": {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 100) lineCount = parsed;
        break;
      }
      case "regionanchor":
        regionAnchor = readAnchor(value);
        break;
      case "viewportanchor":
        viewportAnchor = readAnchor(value);
        break;
      case "scroll":
        if (value === "up" || value === "none") scroll = value;
        break;
      default:
        break;
    }
  }

  if (id === undefined) return undefined;
  return {
    id,
    ...(width === undefined ? {} : { width }),
    ...(lineCount === undefined ? {} : { lines: lineCount }),
    ...(regionAnchor === undefined ? {} : { regionAnchor }),
    ...(viewportAnchor === undefined ? {} : { viewportAnchor }),
    ...(scroll === undefined ? {} : { scroll }),
  };
}

function readAnchor(value: string): { x: number; y: number } | undefined {
  const [rawX, rawY] = value.split(",");
  const x = readPercentage(rawX);
  const y = readPercentage(rawY);
  if (x === undefined || y === undefined) return undefined;
  return { x, y };
}

/**
 * Properties a `::cue` block may set, and which this package can honour.
 *
 * Anything outside this set is dropped, including `background-image`, which is
 * the usual way a stylesheet would make a viewer's machine fetch a remote URL.
 */
const ALLOWED_CUE_PROPERTIES: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-shadow",
  "text-decoration",
  "text-transform",
  "opacity",
  "white-space",
  "direction",
  "unicode-bidi",
  "padding",
  "border-radius",
  "border",
  "outline",
  "-webkit-text-stroke",
  "-webkit-text-stroke-width",
  "-webkit-text-stroke-color",
  "ruby-position",
]);

const FORBIDDEN_VALUE =
  /url\s*\(|(?:-webkit-)?image-set\s*\(|image\s*\(|cross-fade\s*\(|src\s*\(|var\s*\(|attr\s*\(|expression\s*\(|@import|javascript:|\/\*|<|>|\\/i;

function parseStyleBlock(css: string): SubtitleCueStyleSheet[] {
  const sheets: SubtitleCueStyleSheet[] = [];
  const pattern = /::cue(?:\(\.([A-Za-z0-9_-]{1,64})\))?\s*\{([^}]*)\}/g;
  let selectorMatch = pattern.exec(css);

  while (selectorMatch !== null) {
    const className = selectorMatch[1];
    const body = selectorMatch[2] ?? "";
    const declarations: Record<string, string> = {};

    for (const declaration of body.split(";")) {
      const separator = declaration.indexOf(":");
      if (separator <= 0) continue;
      const property = declaration.slice(0, separator).trim().toLowerCase();
      const value = declaration
        .slice(separator + 1)
        .replace(/!important\s*$/i, "")
        .trim();
      if (!ALLOWED_CUE_PROPERTIES.has(property)) continue;
      if (value === "" || value.length > 128) continue;
      if (FORBIDDEN_VALUE.test(value)) continue;
      declarations[property] = value;
    }

    if (Object.keys(declarations).length > 0) {
      sheets.push({
        ...(className === undefined ? {} : { className }),
        declarations,
      });
    }
    selectorMatch = pattern.exec(css);
  }

  return sheets;
}
