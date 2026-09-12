/*
 * The view models behind the player's menus: playback rate, quality, audio
 * track, chapters.
 *
 * ## Why these are not in the components
 *
 * Every rule here has a right answer that does not depend on a DOM: which rate
 * is "the same rate" as the one the engine reported, which chapter a position
 * falls in, what an audio track's description line says. Putting them in a
 * component would mean rendering a menu to test a comparison, and the
 * comparison is where the bugs are — off-by-one in a chapter boundary is
 * invisible in a screenshot.
 *
 * ## Untrusted metadata (§ 66)
 *
 * A track's `label`, a chapter's `title` and a quality's `label` all come from a
 * file. Nothing here does anything with them except trim, bound and concatenate
 * them; the result is a string that React escapes when it renders it. There is
 * no path from any of these functions to markup, to a URL or to a style.
 */

import { formatBitrate, formatChannels, formatSampleRate, languageName, truncate } from "@luma/shared";

import type { Chapter, MediaTracks } from "@luma/media-core";

/**
 * Longest label any menu row will render.
 *
 * A muxing tool that writes a whole release name into a track's label is common
 * enough to design for, and unbounded it pushes every other row's controls off
 * the edge of a popover. Bounding it here rather than with CSS keeps the
 * accessible name and the visible string identical, which is the whole point of
 * truncating in JavaScript.
 */
const MAX_MENU_LABEL_LENGTH = 72;

// --- playback rate -------------------------------------------------------

/**
 * The rates the menu offers.
 *
 * A short list rather than a continuous control. Speeds people actually use are
 * a handful of round numbers, and a slider over 0.25–4.0 makes 1.0 a target you
 * have to hunt for — while the one rate that must be effortless to get back to
 * is exactly 1.0. The engine clamps whatever it is given, so a rate outside this
 * list (a value from a config file, or a future engine range) is still applied;
 * the menu simply has no row for it, which `nearestPlaybackRate` handles.
 */
const PLAYBACK_RATES: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

/** One playback rate, as a menu row. */
export interface PlaybackRateOption {
  readonly value: number;
  /** `"1×"`, `"1.25×"` — trailing zeros trimmed, because `1.00×` reads as noise. */
  readonly label: string;
}

export function playbackRateOptions(): readonly PlaybackRateOption[] {
  return PLAYBACK_RATES.map((value) => ({ value, label: formatRate(value) }));
}

/** A rate as the menu prints it. */
export function formatRate(rate: number): string {
  if (!Number.isFinite(rate)) return "1×";
  // `Number.parseFloat` after `toFixed` is the shortest way to drop trailing
  // zeros without a regex: (1.50).toFixed(2) is "1.50", parseFloat gives 1.5.
  return `${Number.parseFloat(rate.toFixed(2))}×`;
}

/**
 * The row that represents a rate the engine reported.
 *
 * A dropdown whose `value` matches no item renders blank — so a rate of 1.35,
 * which no row carries, would show an empty trigger and look broken. The nearest
 * row is the honest answer: it is the row the user would have picked to get
 * near the rate they are actually playing at, and it keeps the trigger readable.
 * Ties go to the slower rate, because a menu that rounds 1.375 up to 1.5 tells
 * the user they are playing faster than they are.
 */
export function nearestPlaybackRate(rate: number): number {
  // A value that is not a number is not "0.25×": the first entry of the list is
  // only the nearest row to a real rate. Neutral speed is the answer that
  // describes a playhead whose rate nobody can read, and it is also the answer
  // that matches what `formatRate` prints for the same input.
  if (!Number.isFinite(rate)) return 1;
  // `PLAYBACK_RATES[0]` is `number | undefined` under `noUncheckedIndexedAccess`,
  // and the list is a module constant rather than something a caller can empty —
  // so this fallback is for the compiler, not for a state the code can reach.
  let best = PLAYBACK_RATES[0] ?? 1;
  let bestDistance = Math.abs(rate - best);
  for (const candidate of PLAYBACK_RATES) {
    const distance = Math.abs(rate - candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

// --- quality -------------------------------------------------------------

/** A stream variant, as a menu row. */
export interface QualityOption {
  readonly id: string;
  readonly label: string;
  /** Resolution, bitrate and so on, when the manifest declared them. */
  readonly description?: string;
  readonly isAuto: boolean;
}

/**
 * The variants a quality menu lists.
 *
 * Order is the manifest's, not ours. An HLS manifest declares its variants in a
 * meaningful order and the engine puts the automatic entry first; re-sorting by
 * bitrate would be a reasonable-looking change that quietly reorders a list the
 * user has learned.
 *
 * A variant with no label falls back to its resolution, then to its id. The id
 * is a last resort because it is usually an opaque URL fragment — but an opaque
 * string is still better than an empty row, which looks like a rendering bug.
 */
export function qualityOptions(
  qualities: readonly { readonly id: string; readonly label?: string; readonly width?: number; readonly height?: number; readonly bitrate?: number; readonly isAuto?: boolean }[],
): readonly QualityOption[] {
  return qualities.map((quality) => {
    const description = qualityDescription(quality);
    return {
      id: quality.id,
      label: truncate(qualityLabel(quality), MAX_MENU_LABEL_LENGTH),
      ...(description === undefined ? {} : { description }),
      isAuto: quality.isAuto === true,
    };
  });
}

function qualityLabel(quality: { readonly id: string; readonly label?: string; readonly width?: number; readonly height?: number }): string {
  const label = quality.label?.trim();
  if (label !== undefined && label !== "") return label;
  if (quality.height !== undefined && quality.width !== undefined) {
    return `${quality.width}×${quality.height}`;
  }
  if (quality.height !== undefined) return `${quality.height}p`;
  return quality.id;
}

function qualityDescription(quality: {
  readonly width?: number;
  readonly height?: number;
  readonly bitrate?: number;
  readonly isAuto?: boolean;
}): string | undefined {
  if (quality.isAuto === true) return "Chosen by the player from the current bandwidth.";
  const parts: string[] = [];
  if (quality.width !== undefined && quality.height !== undefined) {
    parts.push(`${quality.width}×${quality.height}`);
  }
  const bitrate = formatBitrate(quality.bitrate);
  if (bitrate !== undefined) parts.push(bitrate);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

// --- audio tracks --------------------------------------------------------

/** An audio track, as a menu row. */
export interface AudioTrackOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly language?: string;
  readonly isDefault: boolean;
}

/**
 * Every audio track, as menu rows.
 *
 * The container's own order, for the same reason the subtitle menu uses it: the
 * user has seen this file's tracks in this order in other tools, and re-sorting
 * by language makes the same file's menu differ between players.
 */
export function audioTrackOptions(tracks: MediaTracks): readonly AudioTrackOption[] {
  return [...tracks.audio]
    .sort((a, b) => a.index - b.index)
    .map((track, position) => {
      const language = languageName(track.language);
      const label = track.label?.trim();
      const description = audioTrackDescription(track);
      return {
        id: track.id,
        label: truncate(
          label !== undefined && label !== "" ? label : (language ?? `Audio track ${track.index + 1}`),
          MAX_MENU_LABEL_LENGTH,
        ),
        ...(description === undefined ? {} : { description }),
        ...(language === undefined ? {} : { language }),
        isDefault: track.isDefault,
      };
    });
}

/**
 * The technical line under an audio track's name.
 *
 * Everything is optional in a container, so every part is conditional and the
 * separators are joined rather than concatenated — a track with only a codec
 * gets one item, not a row of dangling `·` characters. The order is what a
 * person compares on: channel layout says more about a track than its codec.
 */
function audioTrackDescription(track: {
  readonly codec?: string;
  readonly channels?: number;
  readonly channelLayout?: string;
  readonly sampleRate?: number;
  readonly bitrate?: number;
}): string | undefined {
  const parts: string[] = [];
  const channels = track.channelLayout?.trim() || formatChannels(track.channels);
  if (channels !== undefined && channels !== "") parts.push(channels);
  const sampleRate = formatSampleRate(track.sampleRate);
  if (sampleRate !== undefined) parts.push(sampleRate);
  const bitrate = formatBitrate(track.bitrate);
  if (bitrate !== undefined) parts.push(bitrate);
  if (track.codec !== undefined && track.codec !== "") parts.push(track.codec.toUpperCase());
  return parts.length === 0 ? undefined : parts.join(" · ");
}

// --- chapters ------------------------------------------------------------

/** A chapter, as a menu row. */
export interface ChapterOption {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  /** `"12:04 – 15:31"`, or just the start when the container declared no end. */
  readonly range: string;
  readonly startTime: number;
  readonly endTime: number;
}

/**
 * Chapters as menu rows.
 *
 * Titles are untrusted and several containers leave them empty, so an unnamed
 * chapter is numbered rather than rendered as a blank row. `formatChapterRange`
 * lives in `src/lib/time.ts` for the playlist's use as well; this file owns the
 * range string so both call sites agree on it.
 */
export function chapterOptions(chapters: readonly Chapter[]): readonly ChapterOption[] {
  return [...chapters]
    .sort((a, b) => a.startTime - b.startTime)
    .map((chapter, position) => ({
      id: chapter.id,
      index: position,
      title: truncate(chapterTitle(chapter, position), MAX_MENU_LABEL_LENGTH),
      range: formatChapterRange(chapter.startTime, chapter.endTime),
      startTime: chapter.startTime,
      endTime: chapter.endTime,
    }));
}

function chapterTitle(chapter: Chapter, position: number): string {
  const title = chapter.title?.trim();
  return title !== undefined && title !== "" ? title : `Chapter ${position + 1}`;
}

/**
 * A chapter's span, as a menu prints it.
 *
 * The end is omitted rather than faked when the container declares none — some
 * formats only carry start times, and a range invented from the next chapter's
 * start would be wrong for the last one, which is exactly the row a person
 * checks against the duration. `endTime <= startTime` is treated as "no end"
 * for the same reason: it is what a zero-filled field looks like.
 */
export function formatChapterRange(startTime: number, endTime: number): string {
  const start = formatClockTime(startTime);
  // `formatClockTime` renders a hostile start as "0:00", and pairing that with a
  // real end would print a confident, wrong range — "0:00 – 0:05" for a chapter
  // whose start never parsed. A missing start means no range at all, so the two
  // guards are separate: a start that is not a number suppresses the range, and
  // so does an end that is not after it.
  if (!Number.isFinite(startTime)) return start;
  if (!Number.isFinite(endTime) || endTime <= startTime) return start;
  return `${start} – ${formatClockTime(endTime)}`;
}

/**
 * Clock time, local to this module.
 *
 * Not `@luma/shared`'s `formatClock`, which is the media-timeline formatter and
 * takes options this has no use for — but the *rules* are the same, so the two
 * produce identical strings for a chapter and a timeline that sit next to each
 * other. A chapter range is always at least `m:ss`, so there is no hour field to
 * hide.
 */
function formatClockTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  return hours > 0
    ? `${hours}:${mm}:${String(secs).padStart(2, "0")}`
    : `${mm}:${String(secs).padStart(2, "0")}`;
}

/**
 * The chapter a position falls in, or `-1` when there is none.
 *
 * A binary search rather than a scan, because chapter lists are not always
 * short: an audiobook or a podcast feeds in one chapter per track and can run to
 * four figures, and this runs on a playhead that moves every frame — the one
 * function here whose cost the user can feel. It is the standard
 * greatest-element-not-greater-than search: the last chapter whose start is at
 * or before the position.
 *
 * A position before the first chapter returns `-1`, which the menu renders as
 * "no row is current" rather than highlighting row 0 — a player sitting at 0:00
 * of a file whose first chapter starts at 0:30 genuinely is not in a chapter
 * yet, and highlighting the first one would claim otherwise.
 */
export function currentChapterIndex(chapters: readonly ChapterOption[], position: number): number {
  if (!Number.isFinite(position) || chapters.length === 0) return -1;

  let low = 0;
  let high = chapters.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    // `middle` is always inside the array by construction, but the index access
    // is `T | undefined` under `noUncheckedIndexedAccess` and the alternative —
    // a non-null assertion — would be a claim the compiler cannot check for a
    // loop whose bounds it also cannot see.
    const candidate = chapters[middle];
    if (candidate !== undefined && candidate.startTime <= position) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}
