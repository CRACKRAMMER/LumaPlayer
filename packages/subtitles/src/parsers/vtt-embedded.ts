/**
 * In-band WebVTT adapter: `TextTrackCue` → `Cue`.
 *
 * HLS and DASH streams deliver WebVTT cues out of band from the media, through
 * a `TextTrack` the player never sees as a file. The cues arrive as objects
 * with numeric times and a `text` payload that still contains WebVTT markup, so
 * they take the same sanitisation path as a `.vtt` file — the payload is
 * untrusted no matter how it was delivered.
 *
 * The input is typed structurally rather than as `VTTCue` because the DOM types
 * are not available in this package's Node test environment, and because the
 * older `TextTrackCue` interface (still present in some engines) exposes the
 * same fields with looser types. Field types below mirror what browsers
 * actually hand over: `line`, `position` and `size` can be a number, a
 * percentage string, or the string `"auto"`.
 */

import type { Cue, SubtitleDocument, SubtitleParseOptions, SubtitleParseWarning } from "../cue";
import { createCue, createDocument } from "../cue";
import { alignmentFromVttCue } from "../style";
import { sanitizeSubtitleText } from "../sanitize";

export interface TextTrackCueLike {
  readonly id?: string;
  readonly startTime: number;
  readonly endTime: number;
  /** The cue payload, markup included. Absent on engines that only implement `getCueAsHTML`. */
  readonly text?: string;
  readonly align?: string;
  readonly line?: number | string;
  readonly position?: number | string;
  readonly size?: number | string;
  readonly vertical?: string;
  readonly snapToLines?: boolean;
  readonly region?: { readonly id?: string } | null;
}

export interface TextTrackLike {
  readonly id?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly language?: string;
  readonly mode?: string;
  readonly cues: readonly TextTrackCueLike[] | null;
}

export type VttEmbeddedOptions = SubtitleParseOptions;

/**
 * Convert one cue.
 *
 * The cue is always produced: dropping a cue here would mean a subtitle that
 * silently stops appearing mid-film, which is worse than a cue with no text.
 * Callers that want to skip empty cues use `documentFromTextTrackCues`.
 */
export function cueFromTextTrackCue(
  cue: TextTrackCueLike,
  index: number,
  options: VttEmbeddedOptions = {},
): Cue {
  const start = Number.isFinite(cue.startTime) ? cue.startTime : 0;
  const rawEnd = Number.isFinite(cue.endTime) ? cue.endTime : start;
  const end = Math.max(start, rawEnd);
  const rawText = cue.text ?? "";

  return createCue({
    start,
    end,
    rawText,
    index,
    idPrefix: "tt",
    dialect: "vtt",
    limits: options.limits,
    ...(cue.id === undefined || cue.id === "" ? {} : { identifier: cue.id }),
    alignment: alignmentFromVttCue(normaliseAlign(cue.align), readLinePercent(cue.line)),
    source: "dialogue",
  });
}

/**
 * Build a document from an in-band cue list.
 *
 * Three normalisations happen here:
 *  - Cues whose payload is empty are dropped. Live HLS streams emit them to
 *    clear the display; keeping them would put an empty cue in the active set
 *    and make the renderer tear down and rebuild its subtree for no reason.
 *  - Cues with unusable times are dropped and reported, because a cue at
 *    `NaN` would poison the timeline's binary search.
 *  - The list is sorted by start time. Engines normally hand cues over in
 *    order, but a seek can deliver them out of order and the cue model
 *    promises a stable order.
 */
export function documentFromTextTrackCues(
  cues: readonly TextTrackCueLike[],
  options: VttEmbeddedOptions = {},
): SubtitleDocument {
  const warnings: SubtitleParseWarning[] = [];
  const usable: TextTrackCueLike[] = [];
  const maxCues = options.limits?.maxCues ?? 20_000;
  const maxWarnings = options.limits?.maxWarnings ?? 200;
  let truncated = false;

  for (const cue of cues) {
    if (!Number.isFinite(cue.startTime) || !Number.isFinite(cue.endTime)) {
      if (warnings.length < maxWarnings) {
        warnings.push({
          code: "invalid-timestamp",
          message: "Dropped an embedded cue with a non-numeric time",
        });
      }
      continue;
    }
    if ((cue.text ?? "").trim() === "") continue;
    if (usable.length >= maxCues) {
      truncated = true;
      break;
    }
    usable.push(cue);
  }

  usable.sort((a, b) => a.startTime - b.startTime);

  const built = usable.map((cue, index) => cueFromTextTrackCue(cue, index, options));
  if (truncated) {
    warnings.push({
      code: "truncated-cues",
      message: `Track contains more than ${maxCues} cues; the rest were ignored`,
    });
  }
  if (built.length === 0 && cues.length === 0) {
    warnings.push({ code: "no-cues", message: "The text track reported no cues" });
  }

  return createDocument({
    cues: built,
    format: "vtt",
    language: options.language,
    title: options.title,
    warnings,
  });
}

export function documentFromTextTrack(
  track: TextTrackLike,
  options: VttEmbeddedOptions = {},
): SubtitleDocument {
  const cues = track.cues ?? [];
  const document = documentFromTextTrackCues(cues, {
    language: options.language ?? track.language,
    title: options.title ?? track.label,
    limits: options.limits,
  });

  if (track.cues === null) {
    return createDocument({
      ...document,
      warnings: [
        ...document.warnings,
        {
          code: "no-cues",
          message: "The text track is not loaded; enable it and read the cues again",
        },
      ],
    });
  }

  return document;
}

/** True when a cue's payload has no renderable content. */
export function isEmptyTextTrackCue(
  cue: TextTrackCueLike,
  options: VttEmbeddedOptions = {},
): boolean {
  const sanitized = sanitizeSubtitleText(cue.text ?? "", {
    dialect: "vtt",
    limits: options.limits,
  });
  return sanitized.text.trim() === "";
}

/**
 * `middle` is the pre-standard spelling of `center`, and it is what several
 * engines still report; without this mapping those cues all render left-aligned.
 */
function normaliseAlign(align: string | undefined): string | undefined {
  if (align === undefined) return undefined;
  const lowered = align.toLowerCase();
  return lowered === "middle" ? "center" : lowered;
}

/**
 * `line` is a line index, a percentage, or `"auto"`. Only the percentage form
 * says anything about vertical placement, and negative line indices count up
 * from the bottom (snap-to-lines), which is where cues land by default anyway.
 */
function readLinePercent(line: number | string | undefined): number | undefined {
  if (typeof line === "number") return undefined;
  if (typeof line !== "string") return undefined;
  if (!line.endsWith("%")) return undefined;
  const parsed = Number(line.slice(0, -1));
  return Number.isFinite(parsed) ? parsed : undefined;
}
