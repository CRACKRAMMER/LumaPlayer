/**
 * The format-independent cue and document model.
 *
 * Every parser in this package produces this shape, and the timeline, the style
 * resolver and the React layer consume nothing else. The point of the shared
 * model is that a cue from a `.srt`, a `.ass`, a WebVTT `TextTrack` or an `.lrc`
 * is the same object to everything downstream: only the `format` field and the
 * amount of styling metadata differ.
 *
 * Times are floating-point seconds everywhere, matching `@luma/shared`'s time
 * helpers. Cues carry both `rawText` (exactly what the file said, for the debug
 * inspector and for re-export) and the sanitised `segments`/`text` pair that the
 * renderer uses. `rawText` is untrusted markup and must never be rendered.
 */

import type { SubtitleFormat } from "@luma/media-core/tracks";
import type { SubtitleAlignment, SubtitleStyleDefinition, SubtitleStylePatch } from "./style";
import type {
  KaraokeSyllable,
  SanitizeWarning,
  SubtitleDialect,
  SubtitleLimits,
  SubtitleSegment,
} from "./sanitize";
import { sanitizeSubtitleText } from "./sanitize";

export type {
  KaraokeSyllable,
  SanitizeWarning,
  SubtitleLimits,
  SubtitleSegment,
} from "./sanitize";
export { DEFAULT_SUBTITLE_LIMITS } from "./sanitize";

/** Where a cue came from, within its file. */
export type CueSource =
  /** A normal timed line (SRT/VTT cue, ASS `Dialogue:`). */
  | "dialogue"
  /** An ASS/SSA `Comment:` line or a `Marked=1` SSA line: recorded, not shown. */
  | "comment"
  /** A WebVTT `NOTE` block: recorded without timing. */
  | "note"
  /** A header metadata entry rather than a cue. */
  | "metadata"
  /** An LRC lyric line. */
  | "lyric";

export interface CuePosition {
  /** In the document's own coordinate space (ASS PlayRes units for ASS). */
  readonly x: number;
  readonly y: number;
}

export interface Cue {
  /** Stable within one parsed document: `${prefix}:${index}`. */
  readonly id: string;
  /** Position in the document, in display order. */
  readonly index: number;
  /**
   * The identifier the file itself supplied (an SRT cue number, a WebVTT cue
   * identifier). Kept for round-tripping, never used as a key: real files
   * repeat, skip and reorder them.
   */
  readonly identifier?: string;
  /** Seconds from the start of the media. */
  readonly start: number;
  /** Seconds; exclusive, so a cue is active over `[start, end)`. */
  readonly end: number;
  /** Exactly what the file contained, markup included. Never render this. */
  readonly rawText: string;
  /** Sanitised render tree. */
  readonly segments: readonly SubtitleSegment[];
  /** Plain-text projection of `segments`, useful for search and for captions. */
  readonly text: string;
  /** Name of the document style this cue inherits from (ASS). */
  readonly styleName?: string;
  /** Style established by the cue's own named style, already mapped to render terms. */
  readonly style?: SubtitleStylePatch;
  /** ASS layer / SSA `Marked` ordering; higher numbers render on top. */
  readonly layer?: number;
  /** Explicit position from `\pos`, in the document's coordinate space. */
  readonly position?: CuePosition;
  /** Effective alignment: the style's, overridden by `\an`/`\a`/cue settings. */
  readonly alignment?: SubtitleAlignment;
  /** True for comment lines, which are parsed and recorded but not displayed. */
  readonly isComment: boolean;
  readonly source: CueSource;
  /** Syllables from ASS `\k`-family tags or enhanced-LRC word timings. */
  readonly karaoke?: readonly KaraokeSyllable[];
  /**
   * True for LRC lyrics that carry no timestamps at all. Such cues have no
   * meaningful time, so the UI shows them statically rather than on a timeline.
   */
  readonly isUnsynchronised?: boolean;
}

/** The coordinate space cue positions and style measurements are expressed in. */
export interface SubtitleResolution {
  readonly width: number;
  readonly height: number;
}

export interface SubtitleNote {
  readonly text: string;
  /** 1-based line number in the source file. */
  readonly line: number;
}

/**
 * A WebVTT `REGION` block.
 *
 * Parsed and recorded because a file's regions carry the author's intent, and
 * because an unknown region id in a cue setting should be reportable. Laying
 * regions out on screen is out of scope: Luma positions cues with its own
 * alignment model, which is the only way a user's style overrides can apply
 * uniformly across four formats.
 */
export interface SubtitleRegion {
  readonly id: string;
  /** Percentage of the video box, or undefined when the file did not say. */
  readonly width?: number;
  readonly lines?: number;
  readonly regionAnchor?: { readonly x: number; readonly y: number };
  readonly viewportAnchor?: { readonly x: number; readonly y: number };
  readonly scroll?: "up" | "none";
}

/** A WebVTT `STYLE` block, reduced to declarations we are willing to apply. */
export interface SubtitleCueStyleSheet {
  /** Class name from `::cue(.name)`, or undefined for a bare `::cue`. */
  readonly className?: string;
  readonly declarations: Readonly<Record<string, string>>;
}

export interface SubtitleDocument {
  readonly cues: readonly Cue[];
  readonly format: SubtitleFormat;
  readonly language?: string;
  readonly title?: string;
  /** Keyed by lowercased name, so `Default` and `default` are one style. */
  readonly styles: ReadonlyMap<string, SubtitleStyleDefinition>;
  /** Header metadata, verbatim: ASS Script Info, LRC tags, WebVTT header keys. */
  readonly metadata: Readonly<Record<string, string>>;
  readonly warnings: readonly SubtitleWarning[];
  /** WebVTT `NOTE` blocks. */
  readonly notes: readonly SubtitleNote[];
  /** WebVTT `REGION` blocks. */
  readonly regions: readonly SubtitleRegion[];
  /** WebVTT `STYLE` blocks. */
  readonly styleSheets: readonly SubtitleCueStyleSheet[];
  /** ASS `PlayResX`/`PlayResY`, when the file declared them. */
  readonly resolution?: SubtitleResolution;
}

/** Parser-side problems. These do not share a code space with sanitizer warnings. */
export type SubtitleParseWarningCode =
  | "empty-file"
  | "no-cues"
  | "malformed-cue"
  | "malformed-block"
  | "malformed-header"
  | "invalid-timestamp"
  | "reversed-timestamps"
  | "zero-duration"
  | "missing-field"
  | "unknown-section"
  | "unsupported-feature"
  | "legacy-encoding"
  | "truncated-cues"
  | "unsynchronised-lyrics"
  | "unexpected-format"
  | "bitmap-format";

export interface SubtitleParseWarning {
  readonly code: SubtitleParseWarningCode;
  readonly message: string;
  /** 1-based line number in the source file, when known. */
  readonly line?: number;
  /** Index of the cue the problem relates to, when known. */
  readonly cueIndex?: number;
  readonly detail?: string;
}

/**
 * Everything that can appear in `SubtitleDocument.warnings`. The two halves keep
 * distinct code spaces, so a consumer can switch on `code` and cover both.
 */
export type SubtitleWarning = SanitizeWarning | SubtitleParseWarning;

// --- Construction ----------------------------------------------------------

export interface CueInit {
  readonly start: number;
  readonly end: number;
  readonly rawText: string;
  readonly index: number;
  /** Prefix for the generated id, normally the format ("srt", "ass", …). */
  readonly idPrefix: string;
  readonly identifier?: string;
  readonly dialect?: SubtitleDialect;
  readonly limits?: Partial<SubtitleLimits>;
  /** Arithmetic base for relative ASS `\fs+5` overrides. */
  readonly baselineFontSize?: number;
  readonly styleName?: string;
  readonly style?: SubtitleStylePatch;
  readonly layer?: number;
  readonly position?: CuePosition;
  readonly alignment?: SubtitleAlignment;
  readonly isComment?: boolean;
  readonly source?: CueSource;
  readonly isUnsynchronised?: boolean;
  /**
   * Syllables the parser computed itself, used by formats whose timing lives
   * outside the cue text (enhanced LRC). When absent, the syllables the
   * sanitiser collected from karaoke tags are used.
   */
  readonly karaoke?: readonly KaraokeSyllable[];
  /**
   * A sanitisation the caller already performed. Parsers that must read
   * `directives` (ASS `\pos`/`\an`) before the cue exists pass their result here
   * so the text is tokenised once.
   */
  readonly sanitized?: ReturnType<typeof sanitizeSubtitleText>;
}

/**
 * Build a cue, sanitising its text.
 *
 * This is the single place where untrusted cue text enters the model, which is
 * what makes "no markup reaches the renderer" a property of the type rather
 * than a rule each parser has to remember.
 */
export function createCue(init: CueInit): Cue {
  const dialect = init.dialect ?? "auto";
  const sanitized =
    init.sanitized ??
    sanitizeSubtitleText(init.rawText, {
      dialect,
      limits: init.limits,
      ...(init.baselineFontSize === undefined
        ? {}
        : { baseline: { fontSize: init.baselineFontSize } }),
    });
  const karaoke = init.karaoke ?? sanitized.karaoke;

  return {
    id: `${init.idPrefix}:${init.index}`,
    index: init.index,
    identifier: init.identifier,
    start: init.start,
    end: init.end,
    rawText: init.rawText,
    segments: sanitized.segments,
    text: sanitized.text,
    styleName: init.styleName,
    style: init.style,
    layer: init.layer,
    position: init.position,
    alignment: init.alignment,
    isComment: init.isComment ?? false,
    source: init.source ?? "dialogue",
    ...(karaoke.length > 0 ? { karaoke } : {}),
    ...(init.isUnsynchronised === undefined ? {} : { isUnsynchronised: init.isUnsynchronised }),
  };
}

export function createDocument(init: {
  readonly cues: readonly Cue[];
  readonly format: SubtitleFormat;
  readonly language?: string;
  readonly title?: string;
  readonly styles?: ReadonlyMap<string, SubtitleStyleDefinition>;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly warnings?: readonly SubtitleWarning[];
  readonly notes?: readonly SubtitleNote[];
  readonly regions?: readonly SubtitleRegion[];
  readonly styleSheets?: readonly SubtitleCueStyleSheet[];
  readonly resolution?: SubtitleResolution;
}): SubtitleDocument {
  return {
    cues: init.cues,
    format: init.format,
    language: init.language,
    title: init.title,
    styles: init.styles ?? new Map(),
    metadata: init.metadata ?? {},
    warnings: init.warnings ?? [],
    notes: init.notes ?? [],
    regions: init.regions ?? [],
    styleSheets: init.styleSheets ?? [],
    resolution: init.resolution,
  };
}

// --- Source text -----------------------------------------------------------

export interface SubtitleParseOptions {
  readonly language?: string;
  readonly title?: string;
  readonly limits?: Partial<SubtitleLimits>;
}

/**
 * Split a subtitle file into lines.
 *
 * Every parser uses this so that BOM handling and the three line endings found
 * in the wild (CRLF on files from Windows tools, LF on everything modern, and a
 * bare CR on files that came through a Classic Mac toolchain) are solved once
 * rather than five times differently.
 */
export function splitSourceLines(content: string): string[] {
  const withoutBom = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  return withoutBom.split(/\r\n|\n|\r/);
}

/** True for an empty line, or one holding only whitespace. */
export function isBlankLine(line: string | undefined): boolean {
  return line === undefined || line.trim() === "";
}

// --- Queries ---------------------------------------------------------------

/** Duration of a cue in seconds; never negative. */
export function cueDuration(cue: Cue): number {
  return Math.max(0, cue.end - cue.start);
}

/**
 * Whether a cue is active at `time`.
 *
 * Half-open at the end: a cue that ends at 3.0 is gone at 3.0, so consecutive
 * cues never both show for one frame.
 */
export function cueIsActiveAt(cue: Cue, time: number): boolean {
  return time >= cue.start && time < cue.end;
}

/** Whether a cue overlaps the half-open range `[from, to)`. */
export function cueOverlapsRange(cue: Cue, from: number, to: number): boolean {
  return cue.start < to && cue.end > from;
}

/**
 * Linear scan for the cue at `time`.
 *
 * Correct for any cue order, which is what the query API promises. The player
 * uses `CueTimeline.at` instead: it binary-searches and is what runs per frame.
 */
export function cueAtTime(cues: readonly Cue[], time: number): Cue | undefined {
  return cues.find((cue) => cueIsActiveAt(cue, time));
}

/** Every cue overlapping `[from, to)`, in document order. */
export function cuesInRange(cues: readonly Cue[], from: number, to: number): Cue[] {
  return cues.filter((cue) => cueOverlapsRange(cue, from, to));
}

/**
 * The cues a renderer should consider.
 *
 * Comment lines are excluded by default: they are kept in the document because
 * they are part of what the file said, but showing an ASS typesetter's
 * `Comment:` lines on screen would be wrong.
 */
export function renderableCues(cues: readonly Cue[], includeComments = false): Cue[] {
  return includeComments ? [...cues] : cues.filter((cue) => !cue.isComment);
}

/** End of the last cue, or 0 when the document has none. */
export function documentDuration(document: SubtitleDocument): number {
  let last = 0;
  for (const cue of document.cues) {
    if (cue.end > last) last = cue.end;
  }
  return last;
}

/** Look up a document style by name, case-insensitively as ASS itself does. */
export function styleFor(
  document: SubtitleDocument,
  name: string | undefined,
): SubtitleStyleDefinition | undefined {
  if (!name) return undefined;
  return document.styles.get(name.toLowerCase());
}

/** True when a document has cues that can actually be displayed. */
export function hasRenderableCues(document: SubtitleDocument): boolean {
  return document.cues.some((cue) => !cue.isComment);
}
