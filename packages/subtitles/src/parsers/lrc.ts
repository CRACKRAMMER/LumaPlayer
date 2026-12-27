/**
 * LRC lyrics parser.
 *
 * LRC is a lyrics format, not a subtitle format, but it is what a music library
 * actually stores, and treating it as one more cue source means Music Mode gets
 * synchronised lyrics from exactly the same timeline the video player uses.
 *
 * Handled: `[mm:ss.xx]` and `[mm:ss.xxx]` timestamps, several timestamps on one
 * line (the repeat-a-chorus idiom), `[ti:] [ar:] [al:] [by:] [offset:]` and the
 * other bracket tags, enhanced-LRC word timings `<mm:ss.xx>`, and plain
 * unsynchronised lyrics with no timestamps at all.
 *
 * The `[offset:]` sign convention is not agreed on by implementations: some
 * apply it to the timestamps, some subtract it. Luma adds it (a positive offset
 * shows the line later), which is the more common reading and the one that
 * matches the "positive delay" convention of the player's own subtitle delay
 * control.
 */

import { parseClock } from "@luma/shared";

import type { Cue, SubtitleDocument, SubtitleParseOptions, SubtitleParseWarning } from "../cue";
import { createCue, createDocument, splitSourceLines } from "../cue";
import type { KaraokeSyllable } from "../sanitize";

export type LrcParseOptions = SubtitleParseOptions;

/** Minutes, seconds, and an optional fraction separated by `.` or `:`. */
const TIMESTAMP_TAG = /^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/;
const METADATA_TAG = /^([A-Za-z]{1,8}):(.*)$/;
const WORD_TIMING = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

/** Metadata tags with a canonical document field. */
const METADATA_KEYS = new Map<string, string>([
  ["ti", "title"],
  ["ar", "artist"],
  ["al", "album"],
  ["by", "by"],
  ["au", "by"],
  ["re", "editor"],
  ["ve", "version"],
  ["length", "length"],
  ["offset", "offset"],
]);

interface LrcTimestamp {
  readonly seconds: number;
}

export function parseLrcTimestamp(value: string): number | undefined {
  const match = TIMESTAMP_TAG.exec(value.trim());
  if (!match) return undefined;

  const minutes = match[1];
  const seconds = match[2];
  const fraction = match[3];
  if (minutes === undefined || seconds === undefined) return undefined;

  const base = parseClock(`${minutes}:${seconds}`);
  if (base === null) return undefined;
  if (fraction === undefined) return base;

  // Right-padding covers all three conventions: `.5` is half a second, `.50` is
  // centiseconds and `.500` is milliseconds.
  return base + Number(fraction.padEnd(3, "0")) / 1000;
}

export function parseLrc(content: string, options: LrcParseOptions = {}): SubtitleDocument {
  const warnings: SubtitleParseWarning[] = [];
  const lines = splitSourceLines(content);
  const maxCues = options.limits?.maxCues ?? 20_000;

  const metadata: Record<string, string> = {};
  const timed: Array<{ time: number; text: string; syllables: KaraokeSyllable[] }> = [];
  const unsynchronised: string[] = [];
  let offsetMs = 0;
  let truncated = false;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("//")) continue; // A comment convention some editors write.

    const header = readLeadingTags(trimmed);
    const timestamps = header.timestamps;
    const body = header.rest;

    for (const [key, value] of header.metadata) {
      const lowered = key.toLowerCase();
      if (lowered === "__proto__" || lowered === "constructor" || lowered === "prototype") continue;
      const canonical = METADATA_KEYS.get(lowered) ?? lowered;
      metadata[canonical] = value;
      if (canonical === "offset") {
        const parsed = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(parsed)) offsetMs = parsed;
      }
    }

    if (timestamps.length === 0) {
      // A line that carried only tags is metadata; anything else is a lyric
      // without a time, which is the whole of an unsynchronised file.
      if (body !== "" && header.metadata.length === 0) unsynchronised.push(body);
      continue;
    }

    if (body === "") continue;
    if (timed.length + timestamps.length > maxCues) {
      truncated = true;
      break;
    }

    const wordTimed = readWordTimings(body);
    for (const timestamp of timestamps) {
      timed.push({
        time: Math.max(0, timestamp.seconds + offsetMs / 1000),
        text: wordTimed.text,
        syllables: wordTimed.syllables,
      });
    }
  }

  const cues: Cue[] = [];

  if (timed.length > 0) {
    // Repeated lines mean the file order is not the time order, and the cue
    // model promises document order, so sort before assigning indices.
    timed.sort((a, b) => a.time - b.time);
    for (const entry of timed) {
      cues.push(
        createCue({
          start: entry.time,
          end: nextStart(timed, cues.length, entry.time),
          rawText: entry.text,
          index: cues.length,
          idPrefix: "lrc",
          dialect: "lrc",
          limits: options.limits,
          source: "lyric",
          ...(entry.syllables.length > 0 ? { karaoke: entry.syllables } : {}),
        }),
      );
    }
  } else {
    for (const text of unsynchronised) {
      if (cues.length >= maxCues) {
        truncated = true;
        break;
      }
      cues.push(
        createCue({
          start: 0,
          end: 0,
          rawText: text,
          index: cues.length,
          idPrefix: "lrc",
          dialect: "lrc",
          limits: options.limits,
          source: "lyric",
          isUnsynchronised: true,
        }),
      );
    }
    if (cues.length > 0) {
      warnings.push({
        code: "unsynchronised-lyrics",
        message: "This file has no timestamps; the lyrics are shown as plain text",
      });
      metadata["unsynchronised"] = "true";
    }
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
      message:
        content.trim() === "" ? "The file is empty" : "No lyrics could be read from this file",
    });
  }

  return createDocument({
    cues,
    format: "lrc",
    language: options.language,
    title: options.title ?? metadata["title"],
    metadata,
    warnings,
  });
}

/**
 * End of a lyric cue: the next line's time.
 *
 * Lyrics are a continuous stream, so there is no end time in the file. The gap
 * to the next line is the natural end, and a small tail keeps the last line
 * from vanishing the instant it appears.
 */
function nextStart(
  entries: readonly { readonly time: number }[],
  index: number,
  fallback: number,
): number {
  const next = entries[index + 1];
  if (next && next.time > fallback) return next.time;
  return fallback + 4;
}

interface LeadingTags {
  readonly timestamps: LrcTimestamp[];
  readonly metadata: Array<[string, string]>;
  readonly rest: string;
}

/**
 * Read the run of `[...]` tags at the start of a line.
 *
 * Walking the brackets rather than matching a pattern is what makes
 * `[00:12.00][01:20.00]Chorus` and `[ti:Song][ar:Artist]` work without two
 * separate passes.
 */
function readLeadingTags(line: string): LeadingTags {
  const timestamps: LrcTimestamp[] = [];
  const metadata: Array<[string, string]> = [];
  let cursor = 0;

  while (line.charAt(cursor) === "[") {
    const close = line.indexOf("]", cursor + 1);
    if (close === -1) break;
    const inner = line.slice(cursor + 1, close);

    const time = parseLrcTimestamp(inner);
    if (time !== undefined) {
      timestamps.push({ seconds: time });
      cursor = close + 1;
      continue;
    }

    const entry = METADATA_TAG.exec(inner);
    if (entry && entry[1] !== undefined && entry[2] !== undefined) {
      metadata.push([entry[1], entry[2]]);
      cursor = close + 1;
      continue;
    }

    break;
  }

  return { timestamps, metadata, rest: line.slice(cursor).trim() };
}

/**
 * Split enhanced-LRC word timings out of a lyric line.
 *
 * The timings themselves must not reach the renderer as text, and the syllables
 * they describe are the LRC equivalent of ASS karaoke, so they take the same
 * shape. The final word has no following timestamp to end it, so its duration is
 * reported as 0 — it ends when the cue does.
 */
function readWordTimings(body: string): { text: string; syllables: KaraokeSyllable[] } {
  WORD_TIMING.lastIndex = 0;
  const marks: Array<{ time: number; index: number; length: number }> = [];
  let match = WORD_TIMING.exec(body);
  while (match !== null) {
    // The fraction is part of the timing: word timings are written in
    // centiseconds, and dropping it would round every syllable to the second.
    const fraction = match[3];
    const stamp = `${match[1] ?? ""}:${match[2] ?? ""}${fraction === undefined ? "" : `.${fraction}`}`;
    const seconds = parseLrcTimestamp(stamp);
    if (seconds !== undefined) {
      marks.push({ time: seconds, index: match.index, length: match[0].length });
    }
    match = WORD_TIMING.exec(body);
  }

  if (marks.length === 0) return { text: body, syllables: [] };

  const syllables: KaraokeSyllable[] = [];
  let plain = body.slice(0, marks[0]?.index ?? 0);

  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i];
    const next = marks[i + 1];
    if (!mark) continue;
    const textEnd = next ? next.index : body.length;
    const text = body.slice(mark.index + mark.length, textEnd);
    plain += text;
    syllables.push({
      text,
      durationMs: next ? Math.max(0, Math.round((next.time - mark.time) * 1000)) : 0,
      kind: "k",
    });
  }

  return { text: plain, syllables };
}
