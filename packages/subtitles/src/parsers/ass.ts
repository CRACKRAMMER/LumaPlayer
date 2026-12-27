/**
 * ASS / SSA parser.
 *
 * ## Supported subset
 *
 * Sections: `[Script Info]`, `[V4+ Styles]`, `[V4 Styles]`, `[Events]`.
 * `[Fonts]` and `[Graphics]` are recognised and skipped (embedded attachments
 * belong to the extractor, not to a text parser). Unknown sections are reported
 * in `warnings` and skipped.
 *
 * Script Info keys are all kept in `document.metadata`; `PlayResX`/`PlayResY`
 * additionally become `document.resolution`, which is what makes ASS font sizes
 * and margins convertible at all — a 20-unit font means nothing without it.
 *
 * Styles: the `Format:` line is read first and every `Style:` line is mapped
 * *positionally* through it. No field order is assumed anywhere; files reorder
 * these fields constantly, and assuming the documented order is the single most
 * common source of wrong-colour, wrong-align bugs in ASS parsers.
 *
 * Events: `Format:` is read the same way, and the `Text` field absorbs any
 * extra commas (it is the only field that may contain them), so
 * `Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello, world` keeps its
 * comma. Both `Dialogue:` and `Comment:` lines are parsed; comments are marked
 * `isComment` and are excluded from rendering by the timeline. In `[V4 Styles]`
 * the SSA `Marked` field takes the place of `Layer`, and `Marked=1` marks a
 * comment.
 *
 * Inline overrides, all applied:
 *
 *   `\b \i \u \s`   bold / italic / underline / strikeout (0 or 1)
 *   `\c \1c`        primary colour, `&HBBGGRR&` or an SSA decimal
 *   `\fs`           font size, absolute or relative (`\fs+5`, against the style)
 *   `\fn`           font name
 *   `\N \n \h`      hard break, soft break, non-breaking space
 *   `\an \a`        alignment (numpad and the older SSA scheme)
 *   `\pos`          position, exposed as `cue.position` in PlayRes units
 *   `\fad \fade`    fade in/out durations, exposed as a directive
 *   `\move`         movement, exposed as a directive
 *   `\k \kf \ko \K` karaoke timing: parsed and recorded per syllable in
 *                   `cue.karaoke`, and deliberately **not rendered**
 *   `\r`            reset: closes every open inline override
 *   `\p`            drawing mode: the vector path text is discarded rather than
 *                   rendered as literal coordinates
 *
 * Parsed and deliberately not applied (they need per-run state Luma's render
 * model does not carry, or are typesetting effects with no CSS equivalent):
 * `\2c \3c \4c \1a-\4a \alpha \bord \xbord \ybord \shad \xshad \yshad \blur \be
 * \fscx \fscy \fsp \fr \frz \fry \frx \fax \fay \org \q \pbo \clip \iclip \t
 * \kt \1img-\4img`, and the four-argument corner case of `\fade`.
 *
 * Anything else is reported through `directives` as `unsupported`, which is
 * also where the "N override tags were ignored" notice comes from.
 *
 * ## Style inheritance
 *
 * A cue inherits from its named style (`cue.style`, resolved through
 * `document.styles`) and then applies its own inline overrides, which is what
 * ASS itself does. The inline overrides become nested segments rather than a
 * cue-level property, so an override applies to exactly the run it covers
 * rather than to the whole line. Alignment, position and fades are line-level in
 * ASS, so those are lifted onto the cue, where they override the style's.
 */

import type { SubtitleFormat } from "@luma/media-core/tracks";

import type {
  Cue,
  CuePosition,
  SubtitleDocument,
  SubtitleParseOptions,
  SubtitleParseWarning,
  SubtitleResolution,
} from "../cue";
import { createCue, createDocument, splitSourceLines } from "../cue";
import type { SubtitleDirective } from "../sanitize";
import { parseAssColor, sanitizeSubtitleText } from "../sanitize";
import type { SubtitleAlignment, SubtitleStyleDefinition } from "../style";
import { alignmentFromAssNumpad, alignmentFromSsa, stylePatchFromDefinition } from "../style";

export type AssParseOptions = SubtitleParseOptions;

/** `H:MM:SS.cc`; one digit before the first colon is the common case. */
const TIMESTAMP = /^(\d{1,3}):([0-5]?\d):([0-5]?\d)(?:[.:](\d{1,2}))?$/;
const SECTION = /^\[([^\]]+)\]\s*$/;
const KEY_VALUE = /^([^:]+):\s*(.*)$/;

/** Used when an `[Events]` block has no `Format:` line of its own. */
const DEFAULT_EVENT_FORMAT = [
  "layer",
  "start",
  "end",
  "style",
  "name",
  "marginl",
  "marginr",
  "marginv",
  "effect",
  "text",
] as const;

const DEFAULT_STYLE_FORMAT = [
  "name",
  "fontname",
  "fontsize",
  "primarycolour",
  "secondarycolour",
  "outlinecolour",
  "backcolour",
  "bold",
  "italic",
  "underline",
  "strikeout",
  "scalex",
  "scaley",
  "spacing",
  "angle",
  "borderstyle",
  "outline",
  "shadow",
  "alignment",
  "marginl",
  "marginr",
  "marginv",
  "encoding",
] as const;

/**
 * Parse an ASS timecode into seconds.
 *
 * The fraction is centiseconds, not milliseconds: `0:00:01.5` is one and a half
 * seconds, not one second and five milliseconds.
 */
export function parseAssTimestamp(value: string): number | undefined {
  const match = TIMESTAMP.exec(value.trim());
  if (!match) return undefined;

  const hours = Number(match[1] ?? "0");
  const minutes = Number(match[2] ?? "0");
  const seconds = Number(match[3] ?? "0");
  const fraction = match[4];
  const centiseconds = fraction === undefined ? 0 : Number(fraction.padEnd(2, "0"));

  const total = hours * 3600 + minutes * 60 + seconds + centiseconds / 100;
  return Number.isFinite(total) ? total : undefined;
}

interface RawEvent {
  readonly verb: string;
  value: string;
  readonly line: number;
}

export function parseAss(content: string, options: AssParseOptions = {}): SubtitleDocument {
  const warnings: SubtitleParseWarning[] = [];
  const lines = splitSourceLines(content);
  const maxCues = options.limits?.maxCues ?? 20_000;

  const metadata: Record<string, string> = {};
  const styles = new Map<string, SubtitleStyleDefinition>();
  const events: RawEvent[] = [];

  let section = "";
  /** The section name as the file spelled it, for messages a user reads. */
  let sectionLabel = "";
  /** Line of the current section's header, which is what a report should cite. */
  let sectionLine = 0;
  let styleFormat: readonly string[] | undefined;
  let eventFormat: readonly string[] | undefined;
  let scriptType = "";
  let resolution: SubtitleResolution | undefined;
  let truncated = false;
  let sawEventsSection = false;
  const reportedSections = new Set<string>();

  const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const maxWarnings = options.limits?.maxWarnings ?? 200;
  linesLoop: for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") continue;

    const sectionMatch = SECTION.exec(trimmed);
    if (sectionMatch) {
      sectionLabel = (sectionMatch[1] ?? "").trim();
      sectionLine = index + 1;
      section = normaliseSectionName(sectionLabel);
      if (section === "events") sawEventsSection = true;
      continue;
    }

    switch (section) {
      case "scriptinfo": {
        if (trimmed.startsWith(";")) continue;
        const entry = KEY_VALUE.exec(line);
        if (!entry) continue;
        const key = (entry[1] ?? "").trim();
        const value = (entry[2] ?? "").trim();
        if (key === "" || DANGEROUS_KEYS.has(key)) continue;
        metadata[key] = value;

        const lowered = key.toLowerCase();
        if (lowered === "scripttype") scriptType = value.toLowerCase();
        if (lowered === "playresx" || lowered === "playresy") {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            resolution = {
              width: lowered === "playresx" ? parsed : (resolution?.width ?? 0),
              height: lowered === "playresy" ? parsed : (resolution?.height ?? 0),
            };
          }
        }
        continue;
      }

      case "v4styles":
      case "v4+styles": {
        const entry = KEY_VALUE.exec(line);
        if (!entry) continue;
        const keyword = (entry[1] ?? "").trim().toLowerCase();
        const value = entry[2] ?? "";

        if (keyword === "format") {
          styleFormat = readFormat(value);
          if (styleFormat.length === 0) styleFormat = undefined;
          continue;
        }
        if (keyword !== "style") continue;

        if (!styleFormat) {
          if (warnings.length < maxWarnings) {
            warnings.push({
              code: "malformed-header",
              message:
                "Style line appeared before a Format line; the documented field order was assumed",
              line: index + 1,
            });
          }
          styleFormat = DEFAULT_STYLE_FORMAT;
        }

        // `[V4 Styles]` means the SSA field set (`Marked`, `TertiaryColour`)
        // regardless of what the rest of the file claims to be.
        const definition = readStyle(value, styleFormat, section === "v4styles");
        if (definition) styles.set(definition.name.toLowerCase(), definition);
        continue;
      }

      case "events": {
        const entry = KEY_VALUE.exec(line);
        const keyword = (entry?.[1] ?? "").trim().toLowerCase();
        const value = entry?.[2] ?? "";

        if (keyword === "format") {
          eventFormat = readFormat(value);
          if (eventFormat.length === 0) eventFormat = undefined;
          continue;
        }
        if (keyword === "dialogue" || keyword === "comment") {
          if (events.length >= maxCues) {
            truncated = true;
            break linesLoop;
          }
          events.push({ verb: keyword, value, line: index + 1 });
          continue;
        }
        if (
          keyword === "picture" ||
          keyword === "sound" ||
          keyword === "movie" ||
          keyword === "command"
        ) {
          // Legacy SSA event types that carry no text a viewer reads.
          continue;
        }

        // Not an event keyword: some generators hard-wrap long dialogue lines.
        // Cap accumulated length to prevent O(N^2) string copying / memory exhaustion.
        const previous = events[events.length - 1];
        if (previous && trimmed !== "") {
          if (previous.value.length + trimmed.length + 1 <= 8192) {
            previous.value = `${previous.value} ${trimmed}`;
          }
          if (warnings.length < (options.limits?.maxWarnings ?? 200)) {
            warnings.push({
              code: "malformed-cue",
              message:
                "Joined a line that did not start with a known event keyword to the cue above it",
              line: index + 1,
            });
          }
        }
        continue;
      }

      case "fonts":
      case "graphics":
        // Embedded attachments: recognised so they are not mistaken for events.
        continue;

      default:
        if (section !== "" && !reportedSections.has(section)) {
          // Once per section: a file with an unknown `[Aegisub Project Garbage]`
          // block would otherwise produce one warning per line in it.
          reportedSections.add(section);
          warnings.push({
            code: "unknown-section",
            message: `Ignored the unrecognised [${sectionLabel}] section`,
            line: sectionLine,
          });
        }
        continue;
    }
  }

  if (!sawEventsSection && events.length === 0) {
    warnings.push({
      code: "malformed-header",
      message: "No [Events] section was found",
    });
  }

  const effectiveEventFormat = eventFormat ?? DEFAULT_EVENT_FORMAT;
  const cues = buildCues(events, effectiveEventFormat, styles, resolution, options, warnings);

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

  const format: SubtitleFormat = isSsaDocument(content, scriptType) ? "ssa" : "ass";

  return createDocument({
    cues,
    format,
    language: options.language,
    title: options.title ?? metadata["Title"],
    styles,
    metadata,
    warnings,
    ...(resolution ? { resolution } : {}),
  });
}

/**
 * Section names are matched without whitespace, because files write both
 * `[V4+ Styles]` and `[V4 + Styles]` — but the `+` is kept, since it is the only
 * thing distinguishing the ASS field set from the SSA one.
 */
function normaliseSectionName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

/** SSA reports itself as `v4.00`, ASS as `v4.00+`. */
function isSsaDocument(content: string, scriptType: string): boolean {
  if (scriptType !== "") return !scriptType.includes("+");
  if (/\[V4\+ Styles\]/i.test(content)) return false;
  return /\[V4 Styles\]/i.test(content);
}

function readFormat(value: string): string[] {
  return value
    .split(",")
    .map((field) => field.trim().toLowerCase())
    .filter((field) => field !== "");
}

/**
 * Split an event/style line by its format.
 *
 * The `Text` field (or, when a format has no text field, the last field) absorbs
 * every extra comma: it is the only field that legitimately contains one, so a
 * blind `split(",")` truncates dialogue at the first comma in a sentence.
 */
export function splitAssFields(value: string, format: readonly string[]): string[] {
  if (format.length === 0) return [value];

  const parts = value.split(",");
  const textIndex = format.indexOf("text");
  const absorbIndex = textIndex === -1 ? format.length - 1 : textIndex;

  if (parts.length <= format.length) {
    const padded = parts.slice();
    while (padded.length < format.length) padded.push("");
    return padded;
  }

  const excess = parts.length - format.length;
  const result: string[] = [];
  for (let i = 0; i < format.length; i++) {
    if (i === absorbIndex) {
      result.push(parts.slice(i, i + excess + 1).join(","));
      continue;
    }
    result.push(parts[i + (i > absorbIndex ? excess : 0)] ?? "");
  }
  return result;
}

function fieldOf(fields: readonly string[], format: readonly string[], name: string): string {
  return fieldOfRaw(fields, format, name).trim();
}

/** As `fieldOf`, but without trimming: dialogue text is whitespace-significant. */
function fieldOfRaw(fields: readonly string[], format: readonly string[], name: string): string {
  const index = format.indexOf(name);
  if (index === -1) return "";
  return fields[index] ?? "";
}

function readStyle(
  value: string,
  format: readonly string[],
  ssa: boolean,
): SubtitleStyleDefinition | undefined {
  const fields = splitAssFields(value, format);
  const name = fieldOf(fields, format, "name");
  if (name === "") return undefined;

  const raw: Record<string, string> = {};
  for (let i = 0; i < format.length; i++) {
    const key = format[i];
    if (
      key !== undefined &&
      key !== "__proto__" &&
      key !== "constructor" &&
      key !== "prototype"
    ) {
      raw[key] = fields[i] ?? "";
    }
  }

  const fontSize = readNumber(fieldOf(fields, format, "fontsize"));
  const alignmentRaw = readNumber(fieldOf(fields, format, "alignment"));
  const alignment =
    alignmentRaw === undefined
      ? undefined
      : ssa
        ? alignmentFromSsa(alignmentRaw)
        : alignmentFromAssNumpad(alignmentRaw);
  const bold = readBoolean(fieldOf(fields, format, "bold"));

  // SSA calls the outline colour TertiaryColour; ASS renamed it OutlineColour.
  const outlineColour =
    fieldOf(fields, format, "outlinecolour") || fieldOf(fields, format, "tertiarycolour");

  const rawFont = fieldOf(fields, format, "fontname");
  const safeFont =
    rawFont !== "" && /^[a-zA-Z0-9 _.,'()-]{1,120}$/.test(rawFont) ? rawFont : undefined;

  return {
    name,
    fontFamily: safeFont,
    ...(fontSize === undefined ? {} : { fontSize }),
    fontWeight: bold === undefined ? undefined : bold ? 700 : 400,
    italic: readBoolean(fieldOf(fields, format, "italic")),
    underline: readBoolean(fieldOf(fields, format, "underline")),
    strikeout: readBoolean(fieldOf(fields, format, "strikeout")),
    primaryColor: parseAssColor(fieldOf(fields, format, "primarycolour")),
    secondaryColor: parseAssColor(fieldOf(fields, format, "secondarycolour")),
    outlineColor: parseAssColor(outlineColour),
    backColor: parseAssColor(fieldOf(fields, format, "backcolour")),
    outlineWidth: readNumber(fieldOf(fields, format, "outline")),
    shadowDepth: readNumber(fieldOf(fields, format, "shadow")),
    ...(alignment === undefined ? {} : { alignment }),
    marginLeft: readNumber(fieldOf(fields, format, "marginl")),
    marginRight: readNumber(fieldOf(fields, format, "marginr")),
    marginVertical: readNumber(fieldOf(fields, format, "marginv")),
    scaleX: readNumber(fieldOf(fields, format, "scalex")),
    scaleY: readNumber(fieldOf(fields, format, "scaley")),
    spacing: readNumber(fieldOf(fields, format, "spacing")),
    angle: readNumber(fieldOf(fields, format, "angle")),
    borderStyle: readNumber(fieldOf(fields, format, "borderstyle")),
    fields: raw,
  };
}

function readNumber(value: string): number | undefined {
  if (value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Read a numeric event field that SSA writes as an assignment.
 *
 * SSA spells the field out in full — `Marked=0` — keyword included, so reading
 * it as a number yields nothing and typesetters' `Comment:` lines end up on
 * screen. The keyword is noise; the value after it is the datum.
 */
function readEventNumber(value: string): number | undefined {
  const assignment = value.indexOf("=");
  return readNumber(assignment === -1 ? value : value.slice(assignment + 1));
}

/** ASS spells "true" as `-1`; SSA and hand-edited files use `1`. */
function readBoolean(value: string): boolean | undefined {
  if (value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed !== 0;
}

function buildCues(
  events: readonly RawEvent[],
  format: readonly string[],
  styles: ReadonlyMap<string, SubtitleStyleDefinition>,
  resolution: SubtitleResolution | undefined,
  options: AssParseOptions,
  warnings: SubtitleParseWarning[],
): Cue[] {
  const cues: Cue[] = [];

  for (const event of events) {
    const fields = splitAssFields(event.value, format);

    const start = parseAssTimestamp(fieldOf(fields, format, "start"));
    const end = parseAssTimestamp(fieldOf(fields, format, "end"));
    if (start === undefined || end === undefined) {
      warnings.push({
        code: "invalid-timestamp",
        message: "Skipped an event whose timecodes could not be parsed",
        line: event.line,
        detail: event.value.slice(0, 80),
      });
      continue;
    }

    const rawText = fieldOfRaw(fields, format, "text");
    const styleName = fieldOf(fields, format, "style");
    const definition = styleName === "" ? undefined : styles.get(styleName.toLowerCase());
    const layer = readEventNumber(fieldOf(fields, format, "layer"));
    // SSA spells a comment `Marked=1` in the field ASS renamed to `Layer`.
    const marked = readEventNumber(fieldOf(fields, format, "marked"));
    const isComment = event.verb === "comment" || marked === 1;

    const sanitized = sanitizeSubtitleText(rawText, {
      dialect: "ass",
      limits: options.limits,
      ...(definition?.fontSize === undefined
        ? {}
        : { baseline: { fontSize: definition.fontSize } }),
    });

    const inline = readDirectives(sanitized.directives);
    const aligned = inline.alignment ?? definition?.alignment;

    if (end < start) {
      warnings.push({
        code: "reversed-timestamps",
        message: "Cue ends before it starts; the timestamps were swapped",
        line: event.line,
      });
    }
    if (end === start) {
      warnings.push({
        code: "zero-duration",
        message: "Cue has no duration and will never be displayed",
        line: event.line,
      });
    }

    // Both halves describe `position`, so the vertical margin has to be merged
    // field by field: spreading one over the other silently drops the
    // alignment, and the cue then renders at the default corner.
    const basePatch =
      definition === undefined ? undefined : stylePatchFromDefinition(definition, resolution);
    const margin = definition === undefined ? undefined : marginPatch(definition, resolution);
    const stylePatch =
      basePatch === undefined || margin?.position === undefined
        ? basePatch
        : { ...basePatch, position: { ...basePatch.position, ...margin.position } };

    cues.push(
      createCue({
        start: Math.min(start, end),
        end: Math.max(start, end),
        rawText,
        index: cues.length,
        idPrefix: "ass",
        dialect: "ass",
        limits: options.limits,
        ...(styleName === "" ? {} : { styleName }),
        ...(stylePatch === undefined ? {} : { style: stylePatch }),
        ...(layer === undefined ? {} : { layer }),
        ...(inline.position === undefined ? {} : { position: inline.position }),
        ...(aligned === undefined ? {} : { alignment: aligned }),
        isComment,
        source: isComment ? "comment" : "dialogue",
        sanitized,
      }),
    );
  }

  return cues;
}

/**
 * The vertical margin is a PlayRes measurement like everything else, so it only
 * becomes a usable offset once the play resolution is known.
 */
function marginPatch(
  definition: SubtitleStyleDefinition,
  resolution: SubtitleResolution | undefined,
): { position?: { verticalOffset: number } } {
  if (definition.marginVertical === undefined || !resolution || resolution.height <= 0) return {};
  const percent = (definition.marginVertical / resolution.height) * 100;
  return { position: { verticalOffset: Math.round(percent * 1000) / 1000 } };
}

interface InlineDirectives {
  readonly position: CuePosition | undefined;
  readonly alignment: SubtitleAlignment | undefined;
}

/**
 * Reduce the inline directive list to the two things that are line-level.
 *
 * Last one wins, which is what libass does: an `\an` in the middle of a line
 * applies to the whole line, and a later one replaces it.
 */
function readDirectives(directives: readonly SubtitleDirective[]): InlineDirectives {
  let position: CuePosition | undefined;
  let alignment: SubtitleAlignment | undefined;

  for (const directive of directives) {
    switch (directive.kind) {
      case "position":
        position = { x: directive.x, y: directive.y };
        break;
      case "alignment":
        alignment =
          directive.scheme === "numpad"
            ? alignmentFromAssNumpad(directive.value)
            : alignmentFromSsa(directive.value);
        break;
      default:
        break;
    }
  }

  return { position, alignment };
}
