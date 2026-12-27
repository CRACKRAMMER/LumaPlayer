/**
 * Subtitle text sanitiser — the security boundary of this package.
 *
 * Subtitle files are untrusted input: they arrive from the open internet, from
 * a stranger's muxed MKV, or from a URL the user pasted. The project brief
 * forbids ever handing ASS or VTT markup to `innerHTML`, and that rule is kept
 * here *structurally* rather than by escaping: this module never produces
 * markup. It converts subtitle text into a tree of typed segments
 * (`SubtitleSegment`) which the React layer maps to elements. No return value
 * of this module can be assigned to `innerHTML`, and no function here re-parses
 * text that has already been tokenised — so a decoded entity can never become a
 * tag (`&lt;script&gt;` becomes a *text* segment containing those literal
 * characters, which React renders as text).
 *
 * Everything unrecognised fails closed: unknown tags, unknown attributes,
 * `javascript:` URLs, event handlers, and colour values outside a small
 * whitelist are dropped rather than passed along.
 *
 * Recognised markup, by dialect:
 *
 *  - `vtt`: `<b> <i> <u> <s> <c.class> <v Speaker> <lang xx> <ruby>/<rt>`,
 *    cue-internal timestamps `<00:01:02.500>`, and character references.
 *  - `srt`: the WebVTT set plus `<font color|face>`; `<em>`/`<strong>` are
 *    accepted as the italic/bold aliases they are in practice.
 *  - `ass`: `{...}` override blocks — `\b \i \u \s \c \1c \fs \fn \k \kf \ko
 *    \K \r \p \an \a \pos \fad \fade \move`. See the ASS parser for the exact
 *    supported subset.
 *  - `plain` / `lrc`: no markup at all; the text is taken literally.
 *
 * A brace group is only an override block when it starts with `\`, except in
 * the `ass` dialect where every `{...}` is stripped because that is what libass
 * does. This keeps SRT lyric lines such as `♪ {music} ♪` intact while still
 * handling the `{\an8}` blocks that conversion tools leave in SRT files.
 */

import { clamp } from "@luma/shared";

// --- Limits ----------------------------------------------------------------

/**
 * Hard caps on everything derived from untrusted text.
 *
 * These are declared in this module rather than in `cue.ts` because this is the
 * package's lowest-level module: the parsers, the cue model and this file all
 * need them, and putting them anywhere higher would create an import cycle.
 */
export interface SubtitleLimits {
  /** Characters of cue text (before markup removal) that are kept. */
  readonly maxCueTextLength: number;
  /** Deepest inline markup nesting; deeper levels are flattened, not dropped. */
  readonly maxNestingDepth: number;
  /** Segments produced per cue before the rest of the text is discarded. */
  readonly maxSegmentsPerCue: number;
  /** Cues a single file may contain; parsers stop reading beyond this. */
  readonly maxCues: number;
  /** Warnings attached to one document; the rest are summarised in one entry. */
  readonly maxWarnings: number;
}

export const DEFAULT_SUBTITLE_LIMITS: SubtitleLimits = {
  // Generous for real dialogue, small enough that a malicious file cannot make
  // the renderer do meaningful work.
  maxCueTextLength: 4096,
  maxNestingDepth: 8,
  maxSegmentsPerCue: 256,
  maxCues: 20_000,
  maxWarnings: 64,
};

function limitsWith(overrides: Partial<SubtitleLimits> | undefined): SubtitleLimits {
  if (!overrides) return DEFAULT_SUBTITLE_LIMITS;
  return {
    maxCueTextLength: overrides.maxCueTextLength ?? DEFAULT_SUBTITLE_LIMITS.maxCueTextLength,
    maxNestingDepth: overrides.maxNestingDepth ?? DEFAULT_SUBTITLE_LIMITS.maxNestingDepth,
    maxSegmentsPerCue: overrides.maxSegmentsPerCue ?? DEFAULT_SUBTITLE_LIMITS.maxSegmentsPerCue,
    maxCues: overrides.maxCues ?? DEFAULT_SUBTITLE_LIMITS.maxCues,
    maxWarnings: overrides.maxWarnings ?? DEFAULT_SUBTITLE_LIMITS.maxWarnings,
  };
}

// --- Segment model ---------------------------------------------------------

export interface SubtitleTextSegment {
  readonly type: "text";
  readonly value: string;
}

/** Every styled segment wraps its children rather than carrying a flat string. */
interface StyledSegmentBase {
  readonly children: readonly SubtitleSegment[];
}

export interface SubtitleBoldSegment extends StyledSegmentBase {
  readonly type: "bold";
}

export interface SubtitleItalicSegment extends StyledSegmentBase {
  readonly type: "italic";
}

export interface SubtitleUnderlineSegment extends StyledSegmentBase {
  readonly type: "underline";
}

export interface SubtitleStrikeSegment extends StyledSegmentBase {
  readonly type: "strike";
}

export interface SubtitleColorSegment extends StyledSegmentBase {
  readonly type: "color";
  /** A validated CSS colour (`#rrggbb`, `rgb(...)`, `hsl(...)` or a known name). */
  readonly color: string;
}

export interface SubtitleFontSegment extends StyledSegmentBase {
  readonly type: "font";
  readonly family?: string;
  /**
   * Size in the source format's own units: ASS PlayRes units for ASS, CSS-ish
   * units for `<font size>`. The ASS parser scales these against the play
   * resolution; nothing downstream should assume pixels.
   */
  readonly size?: number;
  /**
   * `<font color>`. It stays on the font segment rather than becoming a nested
   * colour segment because one source tag has to produce one segment — nesting
   * would turn SRT's most common tag into two levels of wrapper.
   */
  readonly color?: string;
}

/** WebVTT `<c.classname>`; `name` is undefined for a bare `<c>`. */
export interface SubtitleClassSegment extends StyledSegmentBase {
  readonly type: "class";
  readonly name?: string;
}

/** WebVTT `<v Speaker>`. */
export interface SubtitleVoiceSegment extends StyledSegmentBase {
  readonly type: "voice";
  readonly name: string;
}

/** WebVTT `<lang xx>`. */
export interface SubtitleLangSegment extends StyledSegmentBase {
  readonly type: "lang";
  readonly language: string;
}

/** WebVTT `<ruby>base<rt>annotation</rt></ruby>`. */
export interface SubtitleRubySegment {
  readonly type: "ruby";
  readonly children: readonly SubtitleSegment[];
  readonly annotation: readonly SubtitleSegment[];
}

export interface SubtitleLineBreakSegment {
  readonly type: "linebreak";
  /**
   * `hard` is an explicit format line break (`\N`, a newline in the file);
   * `soft` is ASS `\n`, which a renderer may collapse when the line fits.
   */
  readonly kind: "hard" | "soft";
}

/**
 * A karaoke marker. It is positional, not a wrapper: the timing applies to the
 * text that follows it, up to the next marker. Parsed and recorded, never
 * rendered — see `SanitizedSubtitleText.karaoke` for the syllable list.
 */
export interface SubtitleKaraokeSegment {
  readonly type: "karaoke";
  readonly durationMs: number;
  readonly kind: "k" | "kf" | "ko";
}

/** A WebVTT cue-internal timestamp, e.g. `<00:01:02.500>`. */
export interface SubtitleTimestampSegment {
  readonly type: "timestamp";
  readonly time: number;
}

export type SubtitleSegment =
  | SubtitleTextSegment
  | SubtitleBoldSegment
  | SubtitleItalicSegment
  | SubtitleUnderlineSegment
  | SubtitleStrikeSegment
  | SubtitleColorSegment
  | SubtitleFontSegment
  | SubtitleClassSegment
  | SubtitleVoiceSegment
  | SubtitleLangSegment
  | SubtitleRubySegment
  | SubtitleLineBreakSegment
  | SubtitleKaraokeSegment
  | SubtitleTimestampSegment;

export const SEGMENT_TYPE_NAMES = [
  "text",
  "bold",
  "italic",
  "underline",
  "strike",
  "color",
  "font",
  "class",
  "voice",
  "lang",
  "ruby",
  "linebreak",
  "karaoke",
  "timestamp",
] as const;

export type SegmentTypeName = (typeof SEGMENT_TYPE_NAMES)[number];

// --- Warnings --------------------------------------------------------------

export type SanitizeWarningCode =
  | "truncated-text"
  | "too-deep"
  | "too-many-segments"
  | "too-many-warnings"
  | "dropped-markup"
  | "unsupported-tag"
  | "invalid-value"
  | "malformed-markup";

export interface SanitizeWarning {
  readonly code: SanitizeWarningCode;
  readonly message: string;
  /** Offset into the cue text where the problem was found, when known. */
  readonly offset?: number;
  /** A short excerpt of the offending markup, already truncated. */
  readonly detail?: string;
}

// --- Directives ------------------------------------------------------------

/**
 * Block-level overrides lifted out of the inline text.
 *
 * These describe the whole cue rather than a run of characters, so they are
 * returned alongside the segment tree instead of becoming segments.
 *
 * `unsupported` carries only a validated tag name and a value preview matching
 * `[A-Za-z0-9&H.,+-]`, so even this diagnostic field cannot transport markup.
 * It is for logging and for the "some formatting was ignored" notice; it must
 * never be rendered.
 */
export type SubtitleDirective =
  | { readonly kind: "position"; readonly x: number; readonly y: number }
  | { readonly kind: "alignment"; readonly value: number; readonly scheme: "numpad" | "ssa" }
  | { readonly kind: "fade"; readonly fadeInMs: number; readonly fadeOutMs: number }
  | {
      readonly kind: "move";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly startMs?: number;
      readonly endMs?: number;
    }
  | { readonly kind: "reset"; readonly styleName?: string }
  | { readonly kind: "unsupported"; readonly name: string; readonly value?: string };

/** A timed syllable, from ASS `\k`/`\kf`/`\ko` or enhanced-LRC word timings. */
export interface KaraokeSyllable {
  readonly text: string;
  readonly durationMs: number;
  readonly kind: "k" | "kf" | "ko";
}

// --- Result ----------------------------------------------------------------

export interface SanitizedSubtitleText {
  /** The structured render tree. This is what the React layer consumes. */
  readonly segments: readonly SubtitleSegment[];
  /** Plain-text projection with all markup removed. Never HTML. */
  readonly text: string;
  readonly warnings: readonly SanitizeWarning[];
  readonly directives: readonly SubtitleDirective[];
  /** Syllables recorded from karaoke tags; empty when the cue has none. */
  readonly karaoke: readonly KaraokeSyllable[];
  /** Count of recognised-but-unapplied tags, for a single user-facing notice. */
  readonly ignoredTagCount: number;
}

export type SubtitleDialect = "auto" | "srt" | "vtt" | "ass" | "lrc" | "plain";

export interface SanitizeOptions {
  readonly dialect?: SubtitleDialect;
  readonly limits?: Partial<SubtitleLimits>;
  /**
   * Arithmetic base for relative ASS font sizes (`\fs+5`). The ASS parser seeds
   * this from the cue's named style; it deliberately does not become part of the
   * segment tree, so a cue whose size comes from its style gains no wrapper.
   */
  readonly baseline?: { readonly fontSize?: number };
  /**
   * Pre-computed sanitisation. Parsers that need `directives` before the cue is
   * built pass the result here so the text is tokenised only once.
   */
  readonly sanitized?: SanitizedSubtitleText;
}

// --- Text helpers ----------------------------------------------------------

/**
 * Named character references we decode. Deliberately a short whitelist rather
 * than the full HTML table: subtitle text needs the XML five plus a handful of
 * typographic characters, and an unknown entity is safer left literal (it stays
 * visible in the text) than mapped through a table nobody reviews.
 */
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00A0"],
  ["hellip", "…"],
  ["mdash", "—"],
  ["ndash", "–"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["deg", "°"],
  ["plusmn", "±"],
  ["middot", "·"],
  ["times", "×"],
  ["divide", "÷"],
  ["frac12", "½"],
  ["eacute", "é"],
  ["egrave", "è"],
  ["agrave", "à"],
  ["ccedil", "ç"],
  ["uuml", "ü"],
  ["ouml", "ö"],
  ["auml", "ä"],
  ["szlig", "ß"],
  ["ntilde", "ñ"],
  ["iexcl", "¡"],
  ["iquest", "¿"],
  ["larr", "←"],
  ["rarr", "→"],
  ["uarr", "↑"],
  ["darr", "↓"],
  ["bull", "•"],
]);

const ENTITY_PATTERN = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g;

function codePointToString(value: number): string {
  // Surrogates and out-of-range values would throw; a replacement character
  // keeps the text length sane and is what a decoder would produce anyway.
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return "�";
  if (value >= 0xd800 && value <= 0xdfff) return "�";
  return String.fromCodePoint(value);
}

/**
 * Decode character references in an already-tokenised text run.
 *
 * Runs are decoded *after* tag extraction and the result is never re-scanned,
 * so `&lt;b&gt;` yields a text segment holding the characters `<b>` — text that
 * React renders as text, not markup.
 */
export function decodeCharacterReferences(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(ENTITY_PATTERN, (match, decimal, hex, name) => {
    if (typeof decimal === "string") return codePointToString(Number(decimal));
    if (typeof hex === "string") return codePointToString(Number.parseInt(hex, 16));
    if (typeof name === "string") {
      const replacement = NAMED_ENTITIES.get(name.toLowerCase());
      // Unknown entity: leave it exactly as written rather than dropping text.
      return replacement ?? match;
    }
    return match;
  });
}

// --- Value validation ------------------------------------------------------

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
/**
 * Functional colours are matched by shape, not by parsing: the character class
 * admits no letters other than the function name, so `url(...)`,
 * `expression(...)` and anything else that could reach the network or the
 * legacy IE evaluator cannot be expressed.
 */
const FUNCTIONAL_COLOR_PATTERN = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/deg]+\)$/;

const CSS_COLOR_NAMES: ReadonlySet<string> = new Set([
  "aliceblue",
  "aqua",
  "black",
  "blue",
  "cyan",
  "fuchsia",
  "gold",
  "gray",
  "green",
  "grey",
  "lime",
  "magenta",
  "maroon",
  "navy",
  "olive",
  "orange",
  "pink",
  "purple",
  "red",
  "silver",
  "teal",
  "transparent",
  "white",
  "yellow",
]);

export function isSafeColorValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  if (HEX_COLOR_PATTERN.test(trimmed)) return true;
  if (FUNCTIONAL_COLOR_PATTERN.test(trimmed)) return true;
  return CSS_COLOR_NAMES.has(trimmed.toLowerCase());
}

const CLASS_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const VOICE_NAME_PATTERN = /^[A-Za-z0-9 ._'&()#-]{1,64}$/;
const LANGUAGE_TAG_PATTERN = /^[A-Za-z0-9-]{1,35}$/;
const FONT_FAMILY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.,'+-]{0,63}$/;
const TAG_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;
const DIAGNOSTIC_VALUE_PATTERN = /^[A-Za-z0-9&H.,+%#()/ -]{0,32}$/;

/**
 * Convert an ASS colour (`&HAABBGGRR&`, or an SSA decimal) to a CSS colour.
 * ASS packs colours as `AABBGGRR`, so the byte order has to be reversed.
 */
export function parseAssColor(value: string): string | undefined {
  let body = value.trim();
  if (body === "") return undefined;

  if (body.startsWith("&H") || body.startsWith("&h")) {
    body = body.slice(2);
    if (body.endsWith("&")) body = body.slice(0, -1);
    if (!/^[0-9a-fA-F]{1,8}$/.test(body)) return undefined;
    const packed = Number.parseInt(body, 16);
    return assPackedToCss(packed);
  }

  // SSA files written by old tools use decimal colour values.
  if (/^-?\d{1,10}$/.test(body)) {
    const numeric = Number.parseInt(body, 10);
    // `-1` is how several tools spell "no colour"; treat it as white.
    return assPackedToCss(numeric < 0 ? 0x00ffffff : numeric);
  }

  return undefined;
}

function assPackedToCss(packed: number): string {
  const red = packed & 0xff;
  const green = (packed >> 8) & 0xff;
  const blue = (packed >> 16) & 0xff;
  const hex = (component: number): string => component.toString(16).padStart(2, "0");
  return `#${hex(red)}${hex(green)}${hex(blue)}`;
}

function parseNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseNumberList(value: string, expected: number): number[] | undefined {
  const parts = value.split(",");
  if (parts.length < expected) return undefined;
  const numbers: number[] = [];
  for (let i = 0; i < expected; i++) {
    const parsed = parseNumber(parts[i] ?? "");
    if (parsed === undefined) return undefined;
    numbers.push(parsed);
  }
  return numbers;
}

// --- Scanner ---------------------------------------------------------------

const MAX_TAG_LENGTH = 96;
const MAX_OVERRIDE_LENGTH = 512;

type TagName =
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "color"
  | "font"
  | "class"
  | "voice"
  | "lang"
  | "ruby"
  | "rt";

interface OpenTag {
  readonly tag: TagName;
  readonly color?: string;
  readonly family?: string;
  readonly size?: number;
  readonly name?: string;
  readonly language?: string;
}

type Token =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "open"; readonly tag: OpenTag }
  | { readonly kind: "close"; readonly tag: TagName }
  | { readonly kind: "linebreak"; readonly soft: boolean }
  | { readonly kind: "karaoke"; readonly durationMs: number; readonly karaoke: "k" | "kf" | "ko" }
  | { readonly kind: "timestamp"; readonly time: number };

interface ChainItem {
  readonly kind: "bold" | "italic" | "underline" | "strike" | "color" | "font";
  readonly color?: string;
  readonly family?: string;
  readonly size?: number;
}

interface InlineState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | undefined;
  family: string | undefined;
  size: number | undefined;
  /** `\p1` turns ASS text into vector drawing commands, which we cannot render. */
  drawing: boolean;
}

interface DialectFeatures {
  readonly markup: boolean;
  readonly entities: boolean;
  /** `{...}` is an override block; `braceRequiresBackslash` narrows it to `{\`. */
  readonly assOverrides: boolean;
  readonly braceRequiresBackslash: boolean;
  readonly assEscapes: boolean;
  readonly srtAssEscapes: boolean;
}

function featuresFor(dialect: SubtitleDialect): DialectFeatures {
  switch (dialect) {
    case "ass":
      return {
        markup: false,
        entities: false,
        assOverrides: true,
        braceRequiresBackslash: false,
        assEscapes: true,
        srtAssEscapes: false,
      };
    case "vtt":
      return {
        markup: true,
        entities: true,
        assOverrides: true,
        braceRequiresBackslash: true,
        assEscapes: false,
        srtAssEscapes: false,
      };
    case "srt":
      return {
        markup: true,
        entities: true,
        assOverrides: true,
        braceRequiresBackslash: true,
        assEscapes: false,
        srtAssEscapes: true,
      };
    case "lrc":
    case "plain":
      return {
        markup: false,
        entities: false,
        assOverrides: false,
        braceRequiresBackslash: false,
        assEscapes: false,
        srtAssEscapes: false,
      };
    case "auto":
    default:
      return {
        markup: true,
        entities: true,
        assOverrides: true,
        braceRequiresBackslash: true,
        assEscapes: false,
        srtAssEscapes: true,
      };
  }
}

interface ScanState {
  readonly input: string;
  readonly features: DialectFeatures;
  readonly limits: SubtitleLimits;
  readonly tokens: Token[];
  readonly warnings: SanitizeWarning[];
  readonly directives: SubtitleDirective[];
  readonly inline: InlineState;
  readonly baselineFontSize: number | undefined;
  chain: readonly ChainItem[];
  ignoredTagCount: number;
  warningCount: number;
  warningsTruncated: boolean;
  /** Set while the scanner is inside an element whose content is discarded. */
  skipElement: string | undefined;
  /** Suppresses repeated notices for one class of problem within a cue. */
  notedDroppedBrace: boolean;
  notedDrawing: boolean;
}

/**
 * Elements whose *content* is dropped, not just their tags.
 *
 * These never legitimately appear in subtitle text, and their content is
 * program text (or a foreign document) rather than dialogue, so showing it
 * would be both wrong and an invitation to confuse a reader into thinking the
 * player executed something.
 */
const CONTENT_DROPPING_ELEMENTS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "noscript",
  "title",
  "head",
  "applet",
  "frame",
  "frameset",
  "base",
  "link",
  "meta",
]);

function warn(state: ScanState, warning: SanitizeWarning): void {
  if (state.warningsTruncated) return;
  if (state.warningCount >= state.limits.maxWarnings) {
    state.warningsTruncated = true;
    state.warnings.push({
      code: "too-many-warnings",
      message: `More than ${state.limits.maxWarnings} warnings; the rest were discarded`,
    });
    return;
  }
  state.warningCount++;
  state.warnings.push(warning);
}

function textToken(state: ScanState, value: string): void {
  if (value === "") return;
  // While a drawing is active every character is a path command, not dialogue.
  if (state.inline.drawing) return;
  if (state.features.entities) {
    state.tokens.push({ kind: "text", value: decodeCharacterReferences(value) });
    return;
  }
  state.tokens.push({ kind: "text", value });
}

function emitOpen(state: ScanState, item: ChainItem): void {
  state.tokens.push({
    kind: "open",
    tag: {
      tag: item.kind,
      color: item.color,
      family: item.family,
      size: item.size,
    },
  });
}

function emitClose(state: ScanState, tag: TagName): void {
  state.tokens.push({ kind: "close", tag });
}

function chainFromState(state: InlineState): ChainItem[] {
  const chain: ChainItem[] = [];
  if (state.bold) chain.push({ kind: "bold" });
  if (state.italic) chain.push({ kind: "italic" });
  if (state.underline) chain.push({ kind: "underline" });
  if (state.strike) chain.push({ kind: "strike" });
  if (state.color !== undefined) chain.push({ kind: "color", color: state.color });
  if (state.family !== undefined || state.size !== undefined) {
    chain.push({ kind: "font", family: state.family, size: state.size });
  }
  return chain;
}

function chainItemsEqual(a: ChainItem | undefined, b: ChainItem | undefined): boolean {
  if (!a || !b) return false;
  return a.kind === b.kind && a.color === b.color && a.family === b.family && a.size === b.size;
}

/**
 * Turn the ASS toggling override state into explicit open/close tokens.
 *
 * ASS overrides are switches, not paired tags, so building a tree from them
 * means diffing the previous styling chain against the new one: emit the closes
 * (innermost first) that the change requires, then the opens it requires. The
 * cost is a redundant reopen when a lower item on the chain changes, which is
 * invisible to the renderer and far cheaper than a smarter tree.
 */
function syncChain(state: ScanState): void {
  const next = chainFromState(state.inline);
  const previous = state.chain;

  let common = 0;
  while (common < previous.length && common < next.length) {
    if (!chainItemsEqual(previous[common], next[common])) break;
    common++;
  }

  for (let i = previous.length - 1; i >= common; i--) {
    const item = previous[i];
    if (item) emitClose(state, item.kind);
  }
  for (let i = common; i < next.length; i++) {
    const item = next[i];
    if (item) emitOpen(state, item);
  }

  state.chain = next;
}

function resetInlineState(state: ScanState): void {
  state.inline.bold = false;
  state.inline.italic = false;
  state.inline.underline = false;
  state.inline.strike = false;
  state.inline.color = undefined;
  state.inline.family = undefined;
  state.inline.size = undefined;
  state.inline.drawing = false;
}

function applyBooleanTag(state: ScanState, value: string, apply: (on: boolean) => void): void {
  if (value === "") {
    // `\b` with no argument is bold-on in libass; treat every boolean tag alike.
    apply(true);
    return;
  }
  const parsed = parseNumber(value);
  if (parsed === undefined) {
    warn(state, {
      code: "invalid-value",
      message: "Ignored a boolean override with a non-numeric argument",
      detail: value.slice(0, 32),
    });
    return;
  }
  apply(parsed !== 0);
}

const ASS_BOOLEAN_TAGS: ReadonlyMap<string, keyof InlineState> = new Map([
  ["b", "bold"],
  ["i", "italic"],
  ["u", "underline"],
  ["s", "strike"],
]);

/** Tags that are parsed and deliberately not applied, listed so the subset is explicit. */
const ASS_KNOWN_UNAPPLIED: ReadonlySet<string> = new Set([
  "2c",
  "3c",
  "4c",
  "alpha",
  "1a",
  "2a",
  "3a",
  "4a",
  "bord",
  "xbord",
  "ybord",
  "shad",
  "xshad",
  "yshad",
  "blur",
  "be",
  "fscx",
  "fscy",
  "fsp",
  "fr",
  "frz",
  "fry",
  "frx",
  "fax",
  "fay",
  "org",
  "q",
  "pbo",
  "clip",
  "iclip",
  "t",
  "kt",
  "kf",
  "ko",
  "1img",
  "2img",
  "3img",
  "4img",
]);

function applyOverrideTag(state: ScanState, name: string, value: string): void {
  const booleanKey = ASS_BOOLEAN_TAGS.get(name);
  if (booleanKey !== undefined) {
    applyBooleanTag(state, value, (on) => {
      if (booleanKey === "bold") state.inline.bold = on;
      else if (booleanKey === "italic") state.inline.italic = on;
      else if (booleanKey === "underline") state.inline.underline = on;
      else state.inline.strike = on;
    });
    syncChain(state);
    return;
  }

  switch (name) {
    case "c":
    case "1c": {
      const colour = parseAssColor(value);
      if (colour === undefined) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored an ASS colour override that could not be parsed",
          detail: value.slice(0, 32),
        });
        return;
      }
      state.inline.color = colour;
      syncChain(state);
      return;
    }

    case "fs": {
      const isPlus = value.startsWith("+");
      const isMinus = value.startsWith("-");
      const relative = isPlus || isMinus;
      const parsed = parseNumber(relative ? value.slice(1) : value);
      if (parsed === undefined) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored an ASS font-size override that could not be parsed",
          detail: value.slice(0, 32),
        });
        return;
      }
      let size = parsed;
      if (relative) {
        const base = state.inline.size ?? state.baselineFontSize;
        if (base === undefined) {
          state.directives.push({ kind: "unsupported", name: "fs", value: value.slice(0, 16) });
          state.ignoredTagCount++;
          return;
        }
        size = isMinus ? base - parsed : base + parsed;
      }
      state.inline.size = clamp(size, 1, 10_000);
      syncChain(state);
      return;
    }

    case "fn": {
      if (!FONT_FAMILY_PATTERN.test(value)) {
        if (value !== "") {
          warn(state, {
            code: "invalid-value",
            message: "Ignored an ASS font name containing unsupported characters",
            detail: value.slice(0, 32),
          });
        } else {
          state.inline.family = undefined;
          syncChain(state);
        }
        return;
      }
      state.inline.family = value;
      syncChain(state);
      return;
    }

    case "pos": {
      const numbers = parseNumberList(value, 2);
      if (!numbers || numbers[0] === undefined || numbers[1] === undefined) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored a \\pos override with malformed coordinates",
          detail: value.slice(0, 32),
        });
        return;
      }
      state.directives.push({
        kind: "position",
        x: clamp(numbers[0], -100_000, 100_000),
        y: clamp(numbers[1], -100_000, 100_000),
      });
      return;
    }

    case "an": {
      const parsed = parseNumber(value);
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1 || parsed > 9) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored an \\an override outside the 1-9 numpad range",
          detail: value.slice(0, 32),
        });
        return;
      }
      state.directives.push({ kind: "alignment", value: parsed, scheme: "numpad" });
      return;
    }

    case "a": {
      const parsed = parseNumber(value);
      // The SSA scheme is 1-3 bottom, 5-7 top, 9-11 middle; 4, 8 and 12 are unused.
      if (parsed === undefined || ![1, 2, 3, 5, 6, 7, 9, 10, 11].includes(parsed)) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored an \\a override outside the SSA alignment range",
          detail: value.slice(0, 32),
        });
        return;
      }
      state.directives.push({ kind: "alignment", value: parsed, scheme: "ssa" });
      return;
    }

    case "fad": {
      const numbers = parseNumberList(value, 2);
      if (!numbers || numbers[0] === undefined || numbers[1] === undefined) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored a \\fad override with malformed timings",
          detail: value.slice(0, 32),
        });
        return;
      }
      state.directives.push({
        kind: "fade",
        fadeInMs: clamp(numbers[0], 0, 3_600_000),
        fadeOutMs: clamp(numbers[1], 0, 3_600_000),
      });
      return;
    }

    case "fade": {
      const seven = parseNumberList(value, 7);
      if (
        seven &&
        seven[3] !== undefined &&
        seven[4] !== undefined &&
        seven[5] !== undefined &&
        seven[6] !== undefined
      ) {
        state.directives.push({
          kind: "fade",
          fadeInMs: clamp(seven[4] - seven[3], 0, 3_600_000),
          fadeOutMs: clamp(seven[6] - seven[5], 0, 3_600_000),
        });
        return;
      }
      state.directives.push({ kind: "unsupported", name: "fade", value: value.slice(0, 16) });
      state.ignoredTagCount++;
      return;
    }

    case "move": {
      const numbers = parseNumberList(value, 4);
      if (!numbers) {
        warn(state, {
          code: "invalid-value",
          message: "Ignored a \\move override with malformed coordinates",
          detail: value.slice(0, 32),
        });
        return;
      }
      const [x1, y1, x2, y2] = numbers;
      if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return;
      const timings = parseNumberList(value, 6);
      const directive: SubtitleDirective = {
        kind: "move",
        x1: clamp(x1, -100_000, 100_000),
        y1: clamp(y1, -100_000, 100_000),
        x2: clamp(x2, -100_000, 100_000),
        y2: clamp(y2, -100_000, 100_000),
        ...(timings && timings[4] !== undefined && timings[5] !== undefined
          ? {
              startMs: clamp(timings[4], 0, 3_600_000),
              endMs: clamp(timings[5], 0, 3_600_000),
            }
          : {}),
      };
      state.directives.push(directive);
      return;
    }

    case "k": {
      emitKaraoke(state, value, "k");
      return;
    }

    case "K": {
      emitKaraoke(state, value, "kf");
      return;
    }

    case "kf": {
      emitKaraoke(state, value, "kf");
      return;
    }

    case "ko": {
      emitKaraoke(state, value, "ko");
      return;
    }

    case "r": {
      // A style reset closes every open override. The named style's own
      // attributes are *not* re-applied mid-cue: resolving them needs the
      // document's style table, which this module deliberately does not see.
      state.directives.push(
        value === "" ? { kind: "reset" } : { kind: "reset", styleName: value.slice(0, 64) },
      );
      resetInlineState(state);
      syncChain(state);
      return;
    }

    case "p": {
      const parsed = parseNumber(value);
      const drawing = parsed !== undefined && parsed > 0;
      if (drawing && !state.notedDrawing) {
        state.notedDrawing = true;
        warn(state, {
          code: "unsupported-tag",
          message: "Vector drawing commands are not rendered; the drawing text was discarded",
        });
      }
      state.inline.drawing = drawing;
      return;
    }

    default: {
      if (ASS_KNOWN_UNAPPLIED.has(name)) {
        state.ignoredTagCount++;
        return;
      }
      // Unknown tag: recorded for diagnostics with every character that could
      // carry markup stripped, and never rendered.
      state.directives.push({
        kind: "unsupported",
        name: TAG_NAME_PATTERN.test(name) ? name : "?",
        ...(DIAGNOSTIC_VALUE_PATTERN.test(value) && value !== ""
          ? { value: value.slice(0, 32) }
          : {}),
      });
      state.ignoredTagCount++;
    }
  }
}

function emitKaraoke(state: ScanState, value: string, kind: "k" | "kf" | "ko"): void {
  const centiseconds = parseNumber(value);
  if (centiseconds === undefined || centiseconds < 0) {
    warn(state, {
      code: "invalid-value",
      message: "Ignored a karaoke override with a malformed duration",
      detail: value.slice(0, 32),
    });
    return;
  }
  state.tokens.push({
    kind: "karaoke",
    durationMs: Math.round(clamp(centiseconds, 0, 360_000) * 10),
    karaoke: kind,
  });
}

/**
 * The override tags this module knows, so that a tag name can be told apart
 * from the argument glued to it.
 *
 * `\fnVerdana` writes the font name directly after the tag with nothing to
 * separate them, and a run-of-letters rule would read the whole thing as one
 * tag called `fnverdana` — which silently loses the font on the single most
 * common ASS override there is. Matching the longest known name instead also
 * settles the other direction: `\fscx120` is `fscx`, never `fs` followed by
 * `cx`.
 */
const ASS_TAG_NAMES: ReadonlySet<string> = new Set([
  "1img",
  "2img",
  "3img",
  "4img",
  "alpha",
  "xbord",
  "ybord",
  "xshad",
  "yshad",
  "fscx",
  "fscy",
  "iclip",
  "1a",
  "2a",
  "3a",
  "4a",
  "1c",
  "2c",
  "3c",
  "4c",
  "bord",
  "shad",
  "blur",
  "clip",
  "fade",
  "fad",
  "pos",
  "org",
  "move",
  "pbo",
  "fs",
  "fn",
  "fr",
  "frz",
  "fry",
  "frx",
  "fax",
  "fay",
  "fsp",
  "be",
  "an",
  "kt",
  "kf",
  "ko",
  "b",
  "i",
  "u",
  "s",
  "c",
  "p",
  "a",
  "t",
  "k",
  "q",
  "r",
  "fe",
]);

const ASS_TAG_PATTERN = /\\([1-4]?[A-Za-z]+)(?:\(([^)]*)\)|([^\\]*))/g;

/**
 * Separate a tag name from the argument that ran into it.
 *
 * The regex can only see a run of letters, which for `\fnVerdana` is the tag and
 * its argument together; this splits them, preferring the longest known name so
 * that `fscx` is not read as `fs`. A name nothing matches is left whole and
 * reported as an unknown tag, which is the behaviour a typo deserves.
 */
function splitTagName(
  rawName: string,
  rest: string,
): { readonly name: string; readonly argument: string } {
  if (rawName === "K") return { name: "K", argument: rest.trim() };
  const lowered = rawName.toLowerCase();
  if (ASS_TAG_NAMES.has(lowered)) return { name: lowered, argument: rest.trim() };

  let longest = "";
  for (const candidate of ASS_TAG_NAMES) {
    if (candidate.length <= longest.length || candidate.length >= lowered.length) continue;
    if (lowered.startsWith(candidate)) longest = candidate;
  }
  if (longest === "") return { name: lowered, argument: rest.trim() };
  return { name: longest, argument: `${rawName.slice(longest.length)}${rest}`.trim() };
}

function consumeOverrideGroup(state: ScanState, content: string, offset: number): void {
  ASS_TAG_PATTERN.lastIndex = 0;
  let found = false;
  let match = ASS_TAG_PATTERN.exec(content);
  while (match !== null) {
    found = true;
    const { name, argument } = splitTagName(match[1] ?? "", match[2] ?? match[3] ?? "");
    applyOverrideTag(state, name, argument);
    match = ASS_TAG_PATTERN.exec(content);
  }

  if (found) {
    syncChain(state);
    return;
  }

  // No override tag at all. In ASS every renderer strips such a group, but the
  // text it held may have been meaningful to a human, so say so once per cue.
  if (content.trim() !== "" && !state.notedDroppedBrace) {
    state.notedDroppedBrace = true;
    warn(state, {
      code: "dropped-markup",
      message: "Discarded a brace group that contained no override tags",
      offset,
    });
  }
}

interface ParsedTag {
  readonly closing: boolean;
  readonly name: string;
  readonly annotation: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly timestamp: number | undefined;
}

const ATTRIBUTE_PATTERN = /([A-Za-z][A-Za-z0-9-]{0,31})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function parseTagContent(content: string): ParsedTag | undefined {
  if (content === "") return undefined;
  if (content.includes("<") || content.includes("\n") || content.includes("\r")) return undefined;

  const closing = content.startsWith("/");
  const body = closing ? content.slice(1) : content;

  const timecode = parseVttInternalTimestamp(body);
  if (timecode !== undefined) {
    return {
      closing: false,
      name: "timestamp",
      annotation: "",
      attributes: new Map(),
      timestamp: timecode,
    };
  }

  const separator = body.search(/[.\s]/);
  const name = separator === -1 ? body : body.slice(0, separator);
  if (!TAG_NAME_PATTERN.test(name)) return undefined;

  const annotation = separator === -1 ? "" : body.slice(separator);
  const attributes = readAttributes(annotation);

  return { closing, name: name.toLowerCase(), annotation, attributes, timestamp: undefined };
}

function readAttributes(annotation: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>();
  if (annotation === "") return attributes;
  ATTRIBUTE_PATTERN.lastIndex = 0;
  let match = ATTRIBUTE_PATTERN.exec(annotation);
  while (match !== null) {
    const key = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!attributes.has(key)) attributes.set(key, value);
    match = ATTRIBUTE_PATTERN.exec(annotation);
  }
  return attributes;
}

const VTT_INTERNAL_TIMESTAMP = /^(?:\d{1,2}:)?\d{1,2}:\d{2}\.\d{3}$/;

function parseVttInternalTimestamp(value: string): number | undefined {
  if (!VTT_INTERNAL_TIMESTAMP.test(value)) return undefined;
  const parts = value.split(":");
  let seconds = 0;
  for (const part of parts) {
    const parsed = Number(part);
    if (!Number.isFinite(parsed)) return undefined;
    seconds = seconds * 60 + parsed;
  }
  return seconds;
}

/** Tag names we accept, mapped to the segment they open. */
function tagForElement(
  name: string,
  annotation: string,
  attributes: ReadonlyMap<string, string>,
): OpenTag | undefined {
  switch (name) {
    case "b":
    case "strong":
      return { tag: "bold" };
    case "i":
    case "em":
      return { tag: "italic" };
    case "u":
      return { tag: "underline" };
    case "s":
    case "strike":
    case "del":
      return { tag: "strike" };
    case "ruby":
      return { tag: "ruby" };
    case "rt":
      return { tag: "rt" };
    case "v": {
      const speaker = (annotation.trim() || (attributes.get("voice") ?? "")).trim();
      if (!VOICE_NAME_PATTERN.test(speaker)) return undefined;
      return { tag: "voice", name: speaker };
    }
    case "lang": {
      const language = annotation.trim();
      if (!LANGUAGE_TAG_PATTERN.test(language)) return undefined;
      return { tag: "lang", language };
    }
    case "c": {
      const className = annotation.trim().replace(/^\./, "");
      if (className === "") return { tag: "class" };
      if (!CLASS_NAME_PATTERN.test(className)) return undefined;
      return { tag: "class", name: className };
    }
    case "font": {
      const color = attributes.get("color");
      const family = attributes.get("face");
      const size = parseNumber(attributes.get("size") ?? "");
      const tag: OpenTag = {
        tag: "font",
        ...(color !== undefined && isSafeColorValue(color) ? { color: color.trim() } : {}),
        ...(family !== undefined && FONT_FAMILY_PATTERN.test(family) ? { family } : {}),
        ...(size !== undefined ? { size: clamp(size, 1, 10_000) } : {}),
      };
      return tag;
    }
    default:
      return undefined;
  }
}

// --- Tree building ---------------------------------------------------------

interface BuildFrame {
  readonly tag: TagName;
  readonly attributes: OpenTag;
  readonly children: SubtitleSegment[];
  readonly annotation: SubtitleSegment[];
  /** Over-limit frames keep their content but contribute no element. */
  readonly transparent: boolean;
  inAnnotation: boolean;
}

function targetFor(frames: readonly BuildFrame[]): SubtitleSegment[] | undefined {
  const top = frames[frames.length - 1];
  if (!top) return undefined;
  if (top.tag === "ruby" && top.inAnnotation) return top.annotation;
  return top.children;
}

function buildElement(frame: BuildFrame): SubtitleSegment | undefined {
  switch (frame.tag) {
    case "bold":
      return { type: "bold", children: frame.children };
    case "italic":
      return { type: "italic", children: frame.children };
    case "underline":
      return { type: "underline", children: frame.children };
    case "strike":
      return { type: "strike", children: frame.children };
    case "color":
      return {
        type: "color",
        color: frame.attributes.color ?? "#ffffff",
        children: frame.children,
      };
    case "font":
      return {
        type: "font",
        ...(frame.attributes.family === undefined ? {} : { family: frame.attributes.family }),
        ...(frame.attributes.size === undefined ? {} : { size: frame.attributes.size }),
        ...(frame.attributes.color === undefined ? {} : { color: frame.attributes.color }),
        children: frame.children,
      };
    case "class":
      return { type: "class", name: frame.attributes.name, children: frame.children };
    case "voice":
      return { type: "voice", name: frame.attributes.name ?? "", children: frame.children };
    case "lang":
      return { type: "lang", language: frame.attributes.language ?? "", children: frame.children };
    case "ruby":
      return { type: "ruby", children: frame.children, annotation: frame.annotation };
    case "rt":
      // `rt` mutates its ruby rather than producing an element of its own.
      return undefined;
  }
}

// --- Public API ------------------------------------------------------------

/**
 * Convert subtitle text into structured segments.
 *
 * This is the only entry point that ever sees raw, untrusted cue text. It is
 * pure and total: malformed input produces warnings, never a throw.
 */
export function sanitizeSubtitleText(
  raw: string,
  options: SanitizeOptions = {},
): SanitizedSubtitleText {
  if (options.sanitized) return options.sanitized;

  const limits = limitsWith(options.limits);
  const features = featuresFor(options.dialect ?? "auto");

  let input = raw;
  const state: ScanState = {
    input,
    features,
    limits,
    tokens: [],
    warnings: [],
    directives: [],
    inline: {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: undefined,
      family: undefined,
      size: undefined,
      drawing: false,
    },
    baselineFontSize: options.baseline?.fontSize,
    chain: [],
    ignoredTagCount: 0,
    warningCount: 0,
    warningsTruncated: false,
    skipElement: undefined,
    notedDroppedBrace: false,
    notedDrawing: false,
  };

  if (input.length > limits.maxCueTextLength) {
    warn(state, {
      code: "truncated-text",
      message: `Cue text longer than ${limits.maxCueTextLength} characters was truncated`,
    });
    input = input.slice(0, limits.maxCueTextLength);
  }

  scan(state, input);
  syncChainToEmpty(state);

  const frames: BuildFrame[] = [];
  const root: SubtitleSegment[] = [];
  buildTree(state, frames, root);

  const segments = pruneEmpty(root);
  const karaoke = collectKaraoke(segments);

  return {
    segments,
    text: segmentsToPlainText(segments),
    warnings: state.warnings,
    directives: state.directives,
    karaoke,
    ignoredTagCount: state.ignoredTagCount,
  };
}

function syncChainToEmpty(state: ScanState): void {
  for (let i = state.chain.length - 1; i >= 0; i--) {
    const item = state.chain[i];
    if (item) emitClose(state, item.kind);
  }
  state.chain = [];
}

function scan(state: ScanState, input: string): void {
  let index = 0;
  let textStart = 0;

  const flush = (until: number): void => {
    if (until > textStart) textToken(state, input.slice(textStart, until));
  };

  while (index < input.length) {
    if (state.skipElement !== undefined) {
      const closing = findClosingTag(input, index, state.skipElement);
      if (closing === -1) {
        index = input.length;
        textStart = index;
        break;
      }
      index = closing;
      textStart = index;
      state.skipElement = undefined;
      continue;
    }

    const character = input.charAt(index);

    // A literal newline is a hard line break in every format that has them:
    // a multi-line SRT or WebVTT cue keeps its line structure, and LRC and
    // plain-text lyrics are nothing but lines.
    if (character === "\n" || character === "\r") {
      flush(index);
      state.tokens.push({ kind: "linebreak", soft: false });
      index++;
      if (character === "\r" && input.charAt(index) === "\n") index++;
      textStart = index;
      continue;
    }

    if (character === "<" && state.features.markup) {
      const tag = readTag(input, index);
      if (tag) {
        // The text run before the tag is flushed first: a tag's own token must
        // follow the text it applies to, or the tree comes out inverted.
        flush(index);
        applyTag(state, tag, index);
        index = tag.end;
        textStart = index;
        continue;
      }
      index++;
      continue;
    }

    if (character === "{" && state.features.assOverrides) {
      const isOverride = !state.features.braceRequiresBackslash || input.charAt(index + 1) === "\\";
      if (isOverride) {
        const close = input.indexOf("}", index + 1);
        if (close !== -1 && close - index <= MAX_OVERRIDE_LENGTH) {
          flush(index);
          consumeOverrideGroup(state, input.slice(index + 1, close), index);
          index = close + 1;
          textStart = index;
          continue;
        }
      }
      index++;
      continue;
    }

    if (character === "\\") {
      const next = input.charAt(index + 1);
      const isAssBreak = state.features.assEscapes && (next === "N" || next === "n");
      const isSrtBreak = state.features.srtAssEscapes && next === "N";
      if (isAssBreak || isSrtBreak) {
        flush(index);
        state.tokens.push({ kind: "linebreak", soft: next === "n" });
        index += 2;
        textStart = index;
        continue;
      }
      if (state.features.assEscapes && next === "h") {
        flush(index);
        textToken(state, "\u00A0");
        index += 2;
        textStart = index;
        continue;
      }
    }

    index++;
  }

  flush(input.length);
}

interface TagScan {
  /** Index just past the tag. */
  readonly end: number;
  readonly token?: Token;
  /** Container whose content must be skipped from here (`<script>` and friends). */
  readonly skip?: string;
  /** Name of a tag that was recognised as markup and discarded. */
  readonly dropped?: string;
}

/**
 * Read one `<...>` construct.
 *
 * Pure: it reports what the tag is and the caller decides what to do with it.
 * That split exists because of token *order*. A tag's own token has to be
 * emitted after the text run that precedes it — otherwise `<b>hi</b>` produces
 * `open, close, text` and the bold wrapper comes out empty while the text lands
 * outside it, which is exactly the bug this shape prevents.
 */
function readTag(input: string, start: number): TagScan | undefined {
  const limit = Math.min(input.length, start + MAX_TAG_LENGTH);
  const close = input.indexOf(">", start + 1);
  if (close === -1) return undefined;
  if (close > limit) {
    // Oversized opening tags for content-dropping elements (e.g.
    // `<script data-pad="...">alert(1)</script>`) must still drop their
    // element and body rather than bypassing the sanitizer.
    const head = input.slice(start + 1, Math.min(close, start + 32));
    const headMatch = /^([a-zA-Z][a-zA-Z0-9-]*)(?:[\s/>]|$)/.exec(head);
    const lowered = headMatch?.[1]?.toLowerCase();
    if (lowered !== undefined && CONTENT_DROPPING_ELEMENTS.has(lowered)) {
      const isContainer = !isVoidElement(lowered) && input.charCodeAt(close - 1) !== 47;
      return isContainer ? { end: close + 1, skip: lowered } : { end: close + 1 };
    }
    return undefined;
  }

  const content = input.slice(start + 1, close);
  const parsed = parseTagContent(content);
  if (!parsed) return undefined;

  if (parsed.name === "timestamp") {
    return parsed.timestamp === undefined
      ? { end: close + 1 }
      : { end: close + 1, token: { kind: "timestamp", time: parsed.timestamp } };
  }

  if (parsed.closing) {
    const closingTag = closingTagForElement(parsed.name);
    return closingTag === undefined
      ? { end: close + 1 }
      : { end: close + 1, token: { kind: "close", tag: closingTag } };
  }

  if (CONTENT_DROPPING_ELEMENTS.has(parsed.name)) {
    // A void element such as `<link>` has no closing tag to wait for, so only
    // start the skip when the construct is actually a container.
    const isContainer = !isVoidElement(parsed.name) && !content.endsWith("/");
    return isContainer ? { end: close + 1, skip: parsed.name } : { end: close + 1 };
  }

  const element = tagForElement(parsed.name, parsed.annotation, parsed.attributes);
  if (element !== undefined) {
    return { end: close + 1, token: { kind: "open", tag: element } };
  }

  return { end: close + 1, dropped: parsed.name };
}

function applyTag(state: ScanState, tag: TagScan, offset: number): void {
  if (tag.token !== undefined) state.tokens.push(tag.token);
  if (tag.skip !== undefined) state.skipElement = tag.skip;
  if (tag.dropped !== undefined) {
    warn(state, {
      code: "dropped-markup",
      message: `Discarded unsupported markup tag <${tag.dropped}>`,
      offset,
    });
  }
}

/** `rt` opens the annotation of the innermost ruby; it is not a frame itself. */
const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "base",
  "link",
  "meta",
  "img",
  "input",
  "br",
  "hr",
  "source",
  "track",
  "area",
  "col",
  "wbr",
]);

function isVoidElement(name: string): boolean {
  return VOID_ELEMENTS.has(name);
}

function closingTagForElement(name: string): TagName | undefined {
  switch (name) {
    case "b":
    case "strong":
      return "bold";
    case "i":
    case "em":
      return "italic";
    case "u":
      return "underline";
    case "s":
    case "strike":
    case "del":
      return "strike";
    case "ruby":
      return "ruby";
    case "rt":
      return "rt";
    case "v":
      return "voice";
    case "lang":
      return "lang";
    case "c":
      return "class";
    case "font":
      return "font";
    default:
      return undefined;
  }
}

/** Index just past `</name ...>`, or -1 when the element is never closed. */
function findClosingTag(input: string, from: number, name: string): number {
  const target = `</${name.toLowerCase()}`;
  const targetLen = target.length;
  for (let i = from; i <= input.length - targetLen; i++) {
    if (input.charCodeAt(i) !== 60 || input.charCodeAt(i + 1) !== 47) continue;
    let matched = true;
    for (let j = 2; j < targetLen; j++) {
      let code = input.charCodeAt(i + j);
      if (code >= 65 && code <= 90) code += 32;
      if (code !== target.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    // Require a tag-name delimiter after `</name` so `</scripture>` cannot
    // prematurely end skipping a `<script>` block.
    const delim = input.charCodeAt(i + targetLen);
    if (
      delim !== 62 /* > */ &&
      delim !== 47 /* / */ &&
      delim !== 32 &&
      delim !== 9 &&
      delim !== 10 &&
      delim !== 12 &&
      delim !== 13
    ) {
      continue;
    }
    const after = input.indexOf(">", i + targetLen);
    return after === -1 ? -1 : after + 1;
  }
  return -1;
}

function buildTree(state: ScanState, frames: BuildFrame[], root: SubtitleSegment[]): void {
  let segmentCount = 0;
  let overLimit = false;

  const pushRaw = (segment: SubtitleSegment): void => {
    const target = targetFor(frames);
    if (target) target.push(segment);
    else root.push(segment);
  };

  const append = (segment: SubtitleSegment): void => {
    if (segmentCount >= state.limits.maxSegmentsPerCue) {
      if (!overLimit) {
        overLimit = true;
        warn(state, {
          code: "too-many-segments",
          message: `Cue markup produced more than ${state.limits.maxSegmentsPerCue} segments; the rest was discarded`,
        });
      }
      return;
    }
    segmentCount++;
    pushRaw(segment);
  };

  const closeFrame = (frame: BuildFrame): void => {
    const element = buildElement(frame);
    if (!element) return;
    if (frame.transparent) {
      // Children were already counted when appended into this frame; move them
      // without re-counting.
      for (const child of frame.children) pushRaw(child);
      for (const child of frame.annotation) pushRaw(child);
      return;
    }
    append(element);
  };

  for (const token of state.tokens) {
    switch (token.kind) {
      case "text":
        append({ type: "text", value: token.value });
        break;

      case "linebreak":
        append({ type: "linebreak", kind: token.soft ? "soft" : "hard" });
        break;

      case "karaoke":
        append({ type: "karaoke", durationMs: token.durationMs, kind: token.karaoke });
        break;

      case "timestamp":
        append({ type: "timestamp", time: token.time });
        break;

      case "open": {
        if (token.tag.tag === "rt") {
          const ruby = findOpenRuby(frames);
          if (ruby) ruby.inAnnotation = true;
          break;
        }
        const depth = frames.length;
        frames.push({
          tag: token.tag.tag,
          attributes: token.tag,
          children: [],
          annotation: [],
          transparent: depth >= state.limits.maxNestingDepth,
          inAnnotation: false,
        });
        if (depth >= state.limits.maxNestingDepth) {
          warn(state, {
            code: "too-deep",
            message: `Markup nested deeper than ${state.limits.maxNestingDepth} levels was flattened`,
          });
        }
        break;
      }

      case "close": {
        if (token.tag === "rt") {
          const ruby = findOpenRuby(frames);
          if (ruby) ruby.inAnnotation = false;
          break;
        }
        let index = -1;
        for (let i = frames.length - 1; i >= 0; i--) {
          if (frames[i]?.tag === token.tag) {
            index = i;
            break;
          }
        }
        // A close tag with no matching open is ignored, which is what a browser
        // does with stray `</b>` and what these files are full of.
        if (index === -1) break;
        while (frames.length > index) {
          const frame = frames.pop();
          if (frame) closeFrame(frame);
        }
        break;
      }
    }
  }

  while (frames.length > 0) {
    const frame = frames.pop();
    if (frame) closeFrame(frame);
  }
}

function findOpenRuby(frames: readonly BuildFrame[]): BuildFrame | undefined {
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame?.tag === "ruby") return frame;
  }
  return undefined;
}

/** Drop elements that carry no content, so the renderer emits no empty wrappers. */
function pruneEmpty(segments: readonly SubtitleSegment[]): SubtitleSegment[] {
  const result: SubtitleSegment[] = [];
  for (const segment of segments) {
    switch (segment.type) {
      case "text":
        if (segment.value !== "") result.push(segment);
        break;
      case "linebreak":
      case "karaoke":
      case "timestamp":
        result.push(segment);
        break;
      case "ruby": {
        const children = pruneEmpty(segment.children);
        const annotation = pruneEmpty(segment.annotation);
        if (children.length === 0 && annotation.length === 0) break;
        result.push({ type: "ruby", children, annotation });
        break;
      }
      default: {
        const children = pruneEmpty(segment.children);
        if (children.length === 0) break;
        result.push({ ...segment, children } as SubtitleSegment);
        break;
      }
    }
  }
  return result;
}

/** Plain-text projection. Ruby annotations are dropped so text is not doubled. */
export function segmentsToPlainText(segments: readonly SubtitleSegment[]): string {
  let out = "";
  for (const segment of segments) {
    switch (segment.type) {
      case "text":
        out += segment.value;
        break;
      case "linebreak":
        out += "\n";
        break;
      case "karaoke":
      case "timestamp":
        break;
      case "ruby":
        out += segmentsToPlainText(segment.children);
        break;
      default:
        out += segmentsToPlainText(segment.children);
        break;
    }
  }
  return out;
}

/**
 * Collect syllable timings in document order.
 *
 * A karaoke marker applies to the text that follows it, so this walk tracks the
 * text accumulated since the previous marker. Walking the tree rather than the
 * token list is what makes `{\k50}{\b1}A` attribute "A" correctly.
 */
export function collectKaraoke(segments: readonly SubtitleSegment[]): KaraokeSyllable[] {
  const syllables: KaraokeSyllable[] = [];
  let pending: { text: string; durationMs: number; kind: "k" | "kf" | "ko" } | undefined;

  const flush = (): void => {
    if (!pending) return;
    syllables.push({ text: pending.text, durationMs: pending.durationMs, kind: pending.kind });
    pending = undefined;
  };

  const walk = (nodes: readonly SubtitleSegment[]): void => {
    for (const segment of nodes) {
      switch (segment.type) {
        case "karaoke":
          flush();
          pending = { text: "", durationMs: segment.durationMs, kind: segment.kind };
          break;
        case "text":
          if (pending) pending.text += segment.value;
          break;
        case "linebreak":
          if (pending) pending.text += "\n";
          break;
        case "timestamp":
          break;
        case "ruby":
          walk(segment.children);
          break;
        default:
          walk(segment.children);
          break;
      }
    }
  };

  walk(segments);
  flush();
  return syllables;
}
