/**
 * Chapter handling.
 *
 * Three unrelated sources produce chapters and they disagree about what a
 * chapter is:
 *
 *  - **Containers** (Matroska, MP4) store an ordered list of timestamps with
 *    optional titles, and usually omit the final end time.
 *  - **HLS/DASH** interleave `#EXT-X-CHAPTER`-style markers or a separate
 *    chapter track, where a chapter is a segment range rather than a time.
 *  - **The user**, who wants to bookmark a moment in a file with no chapters at
 *    all — and with a fixed interval, for files with no markers at all.
 *
 * `parseChapterString` also handles the `CHAPTER01=00:00:00.000` /
 * `CHAPTER01NAME=Intro` pair that ffmpeg writes into Ogg and Matroska comment
 * tags, which is the only way chapters survive a format that has no native
 * chapter element.
 */

import { contentId, parseClock } from "@luma/shared";
import type { Chapter } from "./tracks";

/**
 * Upper bound on the number of chapters accepted from a single file.
 *
 * A malformed or hostile container can declare a chapter list of arbitrary
 * length; the brief's "malformed media" concern covers this. 10 000 chapters is
 * far beyond any real release (a 24-episode boxset has a few hundred) while
 * still bounding the memory a bad file can make Luma allocate.
 */
export const MAX_CHAPTERS = 10_000;

/** The interval used to synthesise chapters for files that have none. */
export const DEFAULT_CHAPTER_INTERVAL_SECONDS = 600;

export interface ChapterInput {
  readonly title?: string;
  readonly startTime: number;
  /** Omitted by most containers; derived from the next chapter's start. */
  readonly endTime?: number;
  readonly language?: string;
  readonly url?: string;
}

/**
 * Turn a raw chapter list into a well-formed one.
 *
 * This is where the container's omissions are filled in:
 *
 *  - Chapters are sorted by start time. Containers do occasionally emit them
 *    out of order, and every consumer (the seek bar, "next chapter", the
 *    resume logic) assumes ascending order.
 *  - Missing end times are taken from the next chapter's start, and the final
 *    chapter's end from the media duration when one is known.
 *  - Zero-length chapters are dropped rather than rendered as invisible
 *    slivers on the seek bar.
 *  - Untitled chapters get a positional title, so the UI never has to render
 *    an empty menu row.
 *
 * `duration` is optional because live streams and some probes do not know it;
 * the last chapter then keeps whatever end time it had, possibly none.
 */
export function normaliseChapters(
  input: readonly ChapterInput[],
  duration?: number,
): readonly Chapter[] {
  if (input.length === 0) return [];

  const bounded = input.slice(0, MAX_CHAPTERS);

  const sorted = [...bounded]
    .filter((chapter) => Number.isFinite(chapter.startTime) && chapter.startTime >= 0)
    .sort((a, b) => a.startTime - b.startTime);

  const chapters: Chapter[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index];
    if (!current) continue;

    const next = sorted[index + 1];
    const explicitEnd = current.endTime;
    const derivedEnd =
      explicitEnd !== undefined && Number.isFinite(explicitEnd) && explicitEnd > current.startTime
        ? explicitEnd
        : next
          ? next.startTime
          : duration !== undefined && Number.isFinite(duration) && duration > current.startTime
            ? duration
            : current.startTime;

    // A chapter that starts and ends at the same instant is not navigable.
    if (derivedEnd <= current.startTime) continue;

    chapters.push({
      id: contentId(`chapter:${index}:${current.startTime}`),
      // Index is assigned after filtering so that ids and indices agree.
      index: chapters.length,
      title: current.title?.trim() || `Chapter ${chapters.length + 1}`,
      startTime: current.startTime,
      endTime: derivedEnd,
      ...(current.language === undefined ? {} : { language: current.language }),
      ...(current.url === undefined ? {} : { url: current.url }),
    });
  }

  return chapters;
}

/**
 * Parse ffmpeg's `CHAPTERnn` / `CHAPTERnnNAME` tag pairs.
 *
 * ffmpeg writes these into format-level comment tags for containers without
 * native chapter support, so they arrive as a flat tag bag rather than a list.
 * Keys are matched case-insensitively because the tag casing differs between
 * writers.
 *
 * Accepts a start time as `"00:00:00.000000000"` (ffmpeg's nanosecond form),
 * `"00:00:00.000"`, or a bare number of seconds.
 */
export function parseChapterString(
  tags: Readonly<Record<string, unknown>>,
): readonly ChapterInput[] {
  const byIndex = new Map<number, { start?: number; end?: number; title?: string }>();

  for (const [rawKey, rawValue] of Object.entries(tags)) {
    const match = rawKey.match(/^chapter(\d+)(name|start|end)?$/i);
    if (!match) continue;

    const index = Number.parseInt(match[1] ?? "", 10);
    if (!Number.isFinite(index) || index < 0 || index >= MAX_CHAPTERS) continue;

    const field = (match[2] ?? "").toLowerCase();
    const entry = byIndex.get(index) ?? {};
    const text = typeof rawValue === "string" ? rawValue.trim() : String(rawValue ?? "");

    if (field === "name") {
      entry.title = text;
    } else if (field === "start") {
      entry.start = parseChapterTime(text);
    } else if (field === "end") {
      entry.end = parseChapterTime(text);
    } else if (field === "") {
      // Bare `CHAPTER01=...` is a start time.
      entry.start = parseChapterTime(text);
    }

    byIndex.set(index, entry);
  }

  const result: ChapterInput[] = [];
  for (const index of [...byIndex.keys()].sort((a, b) => a - b)) {
    const entry = byIndex.get(index);
    if (!entry || entry.start === undefined) continue;
    result.push({
      ...(entry.title === undefined ? {} : { title: entry.title }),
      startTime: entry.start,
      ...(entry.end === undefined ? {} : { endTime: entry.end }),
    });
  }
  return result;
}

/**
 * Parse a chapter timestamp.
 *
 * `parseClock` from `@luma/shared` handles the `HH:MM:SS.mmm` form; the extra
 * care here is for values that are already seconds, which ffmpeg emits for
 * `CHAPTER01START` in some muxers and which `parseClock` would misread.
 */
function parseChapterTime(value: string): number | undefined {
  if (value === "") return undefined;

  // A clock value contains a colon; a bare number does not.
  if (value.includes(":")) {
    const parsed = parseClock(value);
    return parsed === null ? undefined : parsed;
  }

  const seconds = Number.parseFloat(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * Synthesise evenly-spaced chapters.
 *
 * Used when a file has no chapters and the user asks for navigation anyway —
 * the brief lists "auto chapters" as a feature and this is the honest version
 * of it: real timestamps, clearly marked as generated, never presented as if
 * the container provided them.
 */
export function generateChapters(
  duration: number,
  intervalSeconds: number = DEFAULT_CHAPTER_INTERVAL_SECONDS,
): readonly Chapter[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return [];

  // One chapter is not navigation; a file shorter than the interval gets none.
  if (duration <= intervalSeconds) return [];

  const inputs: ChapterInput[] = [];
  for (let start = 0; start < duration && inputs.length < MAX_CHAPTERS; start += intervalSeconds) {
    inputs.push({
      title: formatChapterTimestamp(start),
      startTime: start,
    });
  }

  return normaliseChapters(inputs, duration).map((chapter) => ({ ...chapter, isGenerated: true }));
}

function formatChapterTimestamp(seconds: number): string {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

// --- Queries ---------------------------------------------------------------

/**
 * The chapter containing a time, by binary search.
 *
 * Chapters are sorted and non-overlapping after normalisation, and this is
 * called on every `timeupdate` to label the seek bar, so it must not be a
 * linear scan.
 */
export function chapterAt(chapters: readonly Chapter[], time: number): Chapter | undefined {
  if (chapters.length === 0) return undefined;

  let low = 0;
  let high = chapters.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const chapter = chapters[mid];
    if (!chapter) return undefined;

    if (time < chapter.startTime) {
      high = mid - 1;
    } else if (time >= chapter.endTime) {
      low = mid + 1;
    } else {
      return chapter;
    }
  }

  // Past the end of the last chapter but still inside the media: the final
  // chapter is the honest answer, since containers routinely report an end time
  // slightly short of the real duration.
  const last = chapters[chapters.length - 1];
  return last && time >= last.startTime ? last : undefined;
}

/** The next chapter after `time`, or `undefined` at the end of the list. */
export function nextChapter(chapters: readonly Chapter[], time: number): Chapter | undefined {
  const current = chapterAt(chapters, time);
  if (!current) return chapters.find((chapter) => chapter.startTime > time);
  return chapters.find((chapter) => chapter.index === current.index + 1);
}

/**
 * The previous chapter.
 *
 * Follows the convention every media player uses: pressing "previous" more than
 * a couple of seconds into a chapter restarts it, rather than jumping back a
 * whole chapter. `threshold` is that grace period.
 */
export function previousChapter(
  chapters: readonly Chapter[],
  time: number,
  threshold = 3,
): Chapter | undefined {
  const current = chapterAt(chapters, time);
  if (!current) return undefined;
  if (time - current.startTime > threshold) return current;
  return chapters.find((chapter) => chapter.index === current.index - 1);
}

/** A short label for the seek bar tooltip: the chapter title, or nothing. */
export function chapterLabel(chapters: readonly Chapter[], time: number): string | undefined {
  return chapterAt(chapters, time)?.title;
}
