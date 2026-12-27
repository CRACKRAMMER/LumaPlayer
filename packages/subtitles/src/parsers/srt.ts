/**
 * SubRip (`.srt`) parser.
 *
 * SRT has no specification, only a corpus of files that disagree with each
 * other, so this parser is written around the disagreements rather than against
 * a grammar:
 *
 *  - Cue numbers are optional, and files that have them skip, repeat and
 *    restart them. They are recorded as `identifier` and never trusted.
 *  - The millisecond separator is a comma, except in the very large number of
 *    files where it is a period. Both are accepted.
 *  - Timecodes with two components (`MM:SS,mmm`) exist, as do ones with no
 *    milliseconds at all.
 *  - Text may contain blank lines. A blank line therefore only ends a cue when
 *    what follows it looks like the start of another cue.
 *  - Anything that still fails to parse is skipped and reported in
 *    `document.warnings`; a malformed cue never costs the user the rest of the
 *    file.
 *
 * Legacy `X1:/Y1:/X2:/Y2:` coordinates after the arrow are accepted and ignored:
 * they are pixel positions in the original video, which Luma does not know and
 * which its own alignment model supersedes.
 */

import { parseClock } from "@luma/shared";

import type { Cue, SubtitleDocument, SubtitleParseOptions, SubtitleParseWarning } from "../cue";
import { createCue, createDocument, isBlankLine, splitSourceLines } from "../cue";

export type SrtParseOptions = SubtitleParseOptions;

/** `HH:MM:SS,mmm`, `MM:SS,mmm`, or either with a period. */
const TIMESTAMP = /^(?:(\d{1,4}):)?([0-5]?\d):([0-5]?\d)(?:[,.](\d{1,3}))?$/;
const CUE_NUMBER = /^\d{1,9}$/;

/**
 * Parse a SubRip timecode into seconds.
 *
 * Shape is validated here and the arithmetic is delegated to `parseClock`, so
 * that a two-component code is read as `MM:SS` rather than as a malformed
 * `HH:MM`.
 */
export function parseSrtTimestamp(value: string): number | undefined {
  const trimmed = value.trim();
  const match = TIMESTAMP.exec(trimmed);
  if (!match) return undefined;

  const hours = match[1];
  const minutes = match[2];
  const seconds = match[3];
  const milliseconds = match[4];
  if (minutes === undefined || seconds === undefined) return undefined;

  // With no hour component the first group is minutes, which is why the value
  // cannot simply be handed to `parseClock`.
  const normalised =
    hours === undefined ? `${minutes}:${seconds}` : `${hours}:${minutes}:${seconds}`;
  const withFraction =
    milliseconds === undefined ? normalised : `${normalised}.${milliseconds.padEnd(3, "0")}`;

  return parseClock(withFraction) ?? undefined;
}

export function parseSrt(content: string, options: SrtParseOptions = {}): SubtitleDocument {
  const warnings: SubtitleParseWarning[] = [];
  const lines = splitSourceLines(content);
  const maxCues = options.limits?.maxCues ?? 20_000;
  const maxWarnings = options.limits?.maxWarnings ?? 200;
  const pushWarning = (warning: SubtitleParseWarning): void => {
    if (warnings.length < maxWarnings) warnings.push(warning);
  };

  const cues: Cue[] = [];
  let truncated = false;
  let index = 0;

  while (index < lines.length) {
    if (isBlankLine(lines[index])) {
      index++;
      continue;
    }

    if (cues.length >= maxCues) {
      truncated = true;
      break;
    }

    const startLine = index;
    let identifier: string | undefined;
    let cursor = index;

    const candidate = lines[cursor]?.trim() ?? "";
    if (CUE_NUMBER.test(candidate) && looksLikeTimestampLine(lines[cursor + 1])) {
      identifier = candidate;
      cursor++;
    }

    const arrowLine = lines[cursor];
    const parsed = arrowLine === undefined ? undefined : parseArrowLine(arrowLine);
    if (!parsed) {
      pushWarning({
        code: "malformed-cue",
        message: "Skipped a block that does not begin with a timecode",
        line: startLine + 1,
        detail: (arrowLine ?? "").slice(0, 80),
      });
      index = skipToNextCue(lines, cursor + 1);
      continue;
    }

    const textBlock = collectText(lines, cursor + 1);
    if (parsed.reversed) {
      pushWarning({
        code: "reversed-timestamps",
        message: "Cue ends before it starts; the timestamps were swapped",
        line: cursor + 1,
      });
    }
    if (parsed.end <= parsed.start) {
      pushWarning({
        code: "zero-duration",
        message: "Cue has no duration and will never be displayed",
        line: cursor + 1,
      });
    }

    const rawText = trimBlankEdges(textBlock.lines).join("\n");
    cues.push(
      createCue({
        start: parsed.start,
        end: parsed.end,
        rawText,
        index: cues.length,
        idPrefix: "srt",
        dialect: "srt",
        limits: options.limits,
        ...(identifier === undefined ? {} : { identifier }),
        source: "dialogue",
      }),
    );

    index = textBlock.next;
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
    format: "srt",
    language: options.language,
    title: options.title,
    warnings,
  });
}

interface ArrowLine {
  readonly start: number;
  readonly end: number;
  readonly reversed: boolean;
}

function parseArrowLine(line: string): ArrowLine | undefined {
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
  const firstSpace = right.search(/\s/);
  const endToken = firstSpace === -1 ? right : right.slice(0, firstSpace);

  const start = parseSrtTimestamp(left);
  const end = parseSrtTimestamp(endToken);
  if (start === undefined || end === undefined) return undefined;

  return { start: Math.min(start, end), end: Math.max(start, end), reversed: end < start };
}

function looksLikeTimestampLine(line: string | undefined): boolean {
  if (line === undefined) return false;
  return line.includes("-->");
}

/**
 * Collect a cue's text.
 *
 * A blank line continues the cue unless the line after it starts a new cue.
 * Without that lookahead, the many files that put a blank line in the middle of
 * a two-paragraph subtitle lose everything after the blank.
 */
function collectText(
  lines: readonly string[],
  from: number,
): { readonly lines: string[]; readonly next: number } {
  const collected: string[] = [];
  let index = from;

  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) break;

    if (isBlankLine(line)) {
      let next = index;
      while (next < lines.length && isBlankLine(lines[next])) next++;
      if (next >= lines.length || startsCueAt(lines, next)) break;
      for (let blank = index; blank < next; blank++) collected.push("");
      index = next;
      continue;
    }

    collected.push(line);
    index++;
  }

  return { lines: collected, next: index };
}

function startsCueAt(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined) return false;
  if (line.includes("-->")) return true;
  return CUE_NUMBER.test(line.trim()) && looksLikeTimestampLine(lines[index + 1]);
}

/** Resume scanning at the next plausible cue start. */
function skipToNextCue(lines: readonly string[], from: number): number {
  let index = from;
  while (index < lines.length) {
    if (startsCueAt(lines, index)) return index;
    index++;
  }
  return index;
}

function trimBlankEdges(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? "").trim() === "") start++;
  while (end > start && (lines[end - 1] ?? "").trim() === "") end--;
  return lines.slice(start, end);
}
