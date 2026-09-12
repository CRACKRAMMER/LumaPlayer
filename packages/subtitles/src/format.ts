/**
 * Format detection, byte decoding and the single parse entry point.
 *
 * ## Why content wins over the filename
 *
 * The extension is a hint, not a fact. Subtitle files are renamed constantly:
 * players write `.txt` for SRT because a forum would not accept the upload
 * otherwise, a `.srt` from a release group is really ASS because someone pasted
 * a styled script into a template, and a download named `.vtt` is often SRT.
 * So the bytes are inspected first and the extension is only consulted when they
 * say nothing, which also keeps `.sup`/`.idx` binary files out of the text
 * parsers.
 *
 * ## Character encodings
 *
 * Only the Unicode encodings are detected, and only through a byte-order mark.
 * Full charset detection (chardet-style statistical guessing) is deliberately
 * not implemented: it is a large amount of code, it is wrong often enough to
 * need a user-visible override anyway, and the failure mode when it guesses
 * wrong — mojibake that the user then has to work around — is worse than the
 * honest fallback below.
 *
 * **Known limitation.** Non-UTF-8 legacy encodings are decoded as windows-1252
 * (the encoding the web calls "latin1") on a best-effort basis. Western
 * European accented text comes out right, because windows-1252 is a superset of
 * ISO-8859-1. Text in GBK, Big5, Shift-JIS, EUC-KR and the Cyrillic legacy
 * code pages does **not**: it decodes to plausible-looking garbage rather than
 * to replacement characters, so it cannot be detected after the fact either. A
 * user with such a file needs a manual encoding override, which is a UI feature
 * this module is designed to accept later (see `DecodeOptions.encoding`).
 */

import { MediaError, isBitmapSubtitleFormat } from "@luma/media-core";
import type { SubtitleFormat } from "@luma/media-core";
import { err, extensionOf, ok } from "@luma/shared";
import type { Result } from "@luma/shared";

import type { SubtitleDocument, SubtitleParseOptions, SubtitleParseWarning } from "./cue";
import { parseAss } from "./parsers/ass";
import { parseLrc } from "./parsers/lrc";
import { parseSrt } from "./parsers/srt";
import { parseVtt } from "./parsers/vtt";

export type SubtitleEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "latin1";

export interface DecodedSubtitleText {
  readonly text: string;
  readonly encoding: SubtitleEncoding;
}

export interface DecodeSubtitleResult extends DecodedSubtitleText {
  readonly warnings: readonly SubtitleParseWarning[];
}

export interface DecodeOptions {
  /**
   * Decode as this encoding instead of sniffing. The escape hatch for the
   * legacy-encoding limitation documented at the top of this file.
   */
  readonly encoding?: SubtitleEncoding;
}

export interface BomInfo {
  readonly encoding: "utf-8-bom" | "utf-16le" | "utf-16be";
  /** Bytes occupied by the mark itself. */
  readonly length: number;
}

/**
 * Identify a byte-order mark.
 *
 * UTF-32 marks are not recognised: a UTF-32 file would match the UTF-16LE
 * prefix, so the check for the longer mark has to come first — and no subtitle
 * tool has ever emitted UTF-32.
 */
export function detectByteOrderMark(bytes: Uint8Array): BomInfo | undefined {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: "utf-16le", length: 2 };
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: "utf-16be", length: 2 };
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: "utf-8-bom", length: 3 };
  }
  return undefined;
}

/**
 * Decode subtitle bytes.
 *
 * A UTF-8 file whose bytes are not valid UTF-8 is retried as latin1: the
 * replacement characters a failed UTF-8 decode leaves behind are proof the file
 * is not UTF-8, and latin1 can decode any byte, so the retry can only be an
 * improvement. Even so the result is reported through `warnings`, because for a
 * CJK file it is still wrong.
 */
export function decodeSubtitleBytes(
  bytes: Uint8Array,
  filename?: string,
  options: DecodeOptions = {},
): DecodeSubtitleResult {
  const warnings: SubtitleParseWarning[] = [];

  if (options.encoding !== undefined) {
    return { text: decodeAs(bytes, options.encoding, 0), encoding: options.encoding, warnings };
  }

  const bom = detectByteOrderMark(bytes);
  if (bom !== undefined) {
    return { text: decodeAs(bytes, bom.encoding, bom.length), encoding: bom.encoding, warnings };
  }

  const utf8 = decodeAs(bytes, "utf-8", 0);
  const replacements = countReplacementCharacters(utf8);
  if (replacements === 0) return { text: utf8, encoding: "utf-8", warnings };

  // Not valid UTF-8. windows-1252 rather than ISO-8859-1 proper, because that is
  // what every browser's `latin1` label resolves to and the extra 0x80-0x9F
  // range is where curly quotes and dashes live.
  const latin1 = decodeAs(bytes, "latin1", 0);
  warnings.push({
    code: "legacy-encoding",
    message:
      "This file is not UTF-8 and was decoded as latin1. Text in Chinese, Japanese, Korean or Cyrillic " +
      "encodings will be unreadable; re-save the file as UTF-8 to fix it.",
    detail: `${replacements} invalid UTF-8 byte sequences${filename === undefined ? "" : ` in ${filename}`}`,
  });
  return { text: latin1, encoding: "latin1", warnings };
}

function decodeAs(bytes: Uint8Array, encoding: SubtitleEncoding, skip: number): string {
  const label =
    encoding === "utf-8-bom" ? "utf-8" : encoding === "latin1" ? "windows-1252" : encoding;
  return new TextDecoder(label).decode(skip === 0 ? bytes : bytes.subarray(skip));
}

/**
 * U+FFFD only ever appears in a UTF-8 decode either as a real replacement
 * character in the source or as a decode failure, and the decode failure is the
 * only case that matters here.
 */
function countReplacementCharacters(text: string): number {
  const replacement = "\uFFFD";
  let count = 0;
  let index = text.indexOf(replacement);
  while (index !== -1) {
    count++;
    index = text.indexOf(replacement, index + 1);
  }
  return count;
}

// --- Format detection ------------------------------------------------------

const WEBVTT_HEADER = /^WEBVTT([ \t]|\r?\n|$)/;
const ASS_SECTION = /^\s*\[(Script Info|V4\+? *Styles|Events|Fonts|Graphics)\]\s*$/im;
const ASS_SCRIPT_TYPE = /^\s*ScriptType\s*:\s*(v4\.00\+?)/im;
const ASS_STYLE_FIELD = /^\s*Style\s*:/im;
const ASS_DIALOGUE = /^\s*(Dialogue|Comment)\s*:/im;
const SRT_TIMING = /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/;
const LRC_TIMESTAMP = /\[(\d{1,3}):(\d{1,2})([.:]\d{1,3})?\]/;
const LRC_TAG = /\[(ti|ar|al|by|au|re|ve|offset|length):/i;

/**
 * `.sub` is genuinely ambiguous — MicroDVD and VobSub share it, and VobSub's
 * `.sub` is unusable without its `.idx` partner. It is reported as `subrip`,
 * which is what the rest of Luma means by "a SubRip-family text file"; an
 * actual MicroDVD or VobSub file then parses to zero cues and says so in
 * `warnings` rather than crashing a decoder.
 */
const EXTENSION_FORMATS: Readonly<Record<string, SubtitleFormat>> = {
  srt: "srt",
  vtt: "vtt",
  webvtt: "vtt",
  ass: "ass",
  ssa: "ssa",
  lrc: "lrc",
  sub: "subrip",
  sup: "pgs",
  pgs: "pgs",
  idx: "vobsub",
  // `.txt` is the one extension that says nothing at all: it is the standard
  // disguise for an SRT that a forum or chat client would not otherwise accept,
  // and it is also what a plain transcript looks like. Content decides.
  txt: "unknown",
};

/**
 * Detect a text format from content, falling back to the filename.
 *
 * Returns `"unknown"` rather than guessing when neither says anything, so the
 * caller can report "this does not look like a subtitle file" instead of
 * silently parsing it as one.
 */
export function detectSubtitleFormat(content: string, filename?: string): SubtitleFormat {
  const text = stripLeadingBom(content);
  const sniffed = sniffSubtitleFormat(text);
  if (sniffed !== "unknown") return sniffed;
  return formatFromFilename(filename);
}

/** Format implied by a filename's extension alone. Never consults the content. */
export function formatFromFilename(filename: string | undefined): SubtitleFormat {
  if (filename === undefined || filename === "") return "unknown";
  const extension = extensionOf(filename);
  return EXTENSION_FORMATS[extension] ?? "unknown";
}

function sniffSubtitleFormat(text: string): SubtitleFormat {
  // A WebVTT header must be the very first line, after an optional BOM.
  if (WEBVTT_HEADER.test(text)) return "vtt";

  if (ASS_SECTION.test(text)) {
    // `ScriptType: v4.00+` is the authoritative marker; `[V4+ Styles]` is the
    // fallback for the many files that omit it.
    const scriptType = ASS_SCRIPT_TYPE.exec(text);
    if (scriptType !== null) return scriptType[1] === "v4.00+" ? "ass" : "ssa";
    return /\[V4\+ *Styles\]/i.test(text) ? "ass" : "ssa";
  }

  // Both WebVTT and SubRip use `-->`; with no WebVTT header in front, a file
  // that carries timing is SubRip. A VTT whose header was stripped still parses
  // as SRT, which is a better outcome than refusing it.
  if (SRT_TIMING.test(text)) return "srt";
  if (ASS_STYLE_FIELD.test(text) && ASS_DIALOGUE.test(text)) return "ass";

  if (LRC_TIMESTAMP.test(text) || LRC_TAG.test(text)) return "lrc";

  return "unknown";
}

function stripLeadingBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

// --- Entry point -----------------------------------------------------------

export interface ParseSubtitleOptions extends SubtitleParseOptions {
  /**
   * Skip detection. Use when the format is already known — an ffprobe codec id,
   * a user's explicit choice — and the content might be ambiguous.
   */
  readonly format?: SubtitleFormat;
  /** Used for detection when the content is inconclusive, and in warnings. */
  readonly filename?: string;
}

export interface ParsedSubtitle {
  readonly document: SubtitleDocument;
  readonly format: SubtitleFormat;
  /**
   * How the bytes were decoded. Absent when the caller supplied text rather than
   * bytes — `parseSubtitle` has no way of knowing, and reporting `"utf-8"` there
   * would be a guess dressed up as a fact.
   */
  readonly encoding?: SubtitleEncoding;
}

/**
 * Parse a subtitle file's text.
 *
 * Errors are reserved for input that *cannot* produce a document: an empty file,
 * a bitmap format, a file that is not subtitles at all. A file that parses but
 * yields no cues — a WebVTT with only `NOTE` and `STYLE` blocks, an SRT full of
 * malformed cues — comes back as a success whose `warnings` explain what was
 * lost, because the document still carries those notes, styles and regions and
 * the UI can say something more useful than "parse failed".
 */
export function parseSubtitle(
  content: string,
  options: ParseSubtitleOptions = {},
): Result<ParsedSubtitle, MediaError> {
  if (content.trim() === "") {
    return err(
      new MediaError("subtitle-parse", "The subtitle file is empty", {
        details: { filename: options.filename ?? null },
      }),
    );
  }

  const format = options.format ?? detectSubtitleFormat(content, options.filename);

  if (isBitmapSubtitleFormat(format)) {
    return err(
      new MediaError(
        "unsupported-format",
        format === "pgs"
          ? "PGS subtitles are images and cannot be rendered as text"
          : "VobSub subtitles are images and cannot be rendered as text",
        { details: { format, filename: options.filename ?? null } },
      ),
    );
  }

  switch (format) {
    case "srt":
    case "subrip":
      return ok({ document: parseSrt(content, options), format });
    case "vtt":
      return ok({ document: parseVtt(content, options), format });
    case "ass":
    case "ssa":
      return ok({ document: parseAss(content, options), format });
    case "lrc":
      return ok({ document: parseLrc(content, options), format });
    default:
      return err(
        new MediaError("subtitle-parse", "This file does not look like a subtitle file", {
          details: { format, filename: options.filename ?? null },
        }),
      );
  }
}

/**
 * Decode and parse in one step, for the common "here are the bytes" call.
 *
 * The detected encoding is returned rather than folded into the document
 * because it is a property of the bytes, not of the subtitles: the UI shows it
 * in the file inspector, and the legacy-encoding warning is repeated from the
 * decode in `document.warnings` so a caller that only keeps the document still
 * sees it.
 */
export function parseSubtitleBytes(
  bytes: Uint8Array,
  options: ParseSubtitleOptions & DecodeOptions = {},
): Result<ParsedSubtitle, MediaError> {
  const decoded = decodeSubtitleBytes(bytes, options.filename, options);
  const parsed = parseSubtitle(decoded.text, options);
  if (!parsed.ok) return parsed;

  return ok({
    ...parsed.value,
    encoding: decoded.encoding,
    document:
      decoded.warnings.length === 0
        ? parsed.value.document
        : withWarnings(parsed.value.document, decoded.warnings),
  });
}

function withWarnings(
  document: SubtitleDocument,
  warnings: readonly SubtitleParseWarning[],
): SubtitleDocument {
  return { ...document, warnings: [...warnings, ...document.warnings] };
}

/**
 * Whether a filename is worth trying to read as subtitles at all.
 *
 * Bitmap formats are included: they are worth reporting as unsupported, which
 * needs the caller to have got this far with them.
 */
export function isSubtitleFilename(filename: string): boolean {
  return formatFromFilename(filename) !== "unknown";
}
