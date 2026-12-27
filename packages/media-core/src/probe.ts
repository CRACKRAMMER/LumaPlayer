/**
 * Probe normalisation.
 *
 * There are four ways Luma learns what a file contains, and they disagree about
 * essentially everything:
 *
 *  - **ffprobe** (desktop) — complete and precise, but arrives as ffprobe's JSON
 *    with its own field names, `disposition` bitmask and `side_data_list`.
 *  - **The browser** — knows the duration and the pixel dimensions, and nothing
 *    else. It cannot see codecs at all, by design.
 *  - **HLS/DASH manifests** — describe renditions and quality levels rather than
 *    tracks, and describe them *before* any media has been fetched.
 *  - **The user**, who supplies a subtitle file that belongs to none of the above.
 *
 * Everything downstream — the Inspector, Music Mode, the subtitle menu, the
 * planner, the library — reads `MediaInfo` + `MediaTracks`. This module is the
 * only place that knows ffprobe's JSON shape, which is what keeps `json.streams
 * .find(s => s.codec_type === "video")` from being scattered across the app.
 *
 * Every entry point here is total: a garbage input produces a `partial` result
 * with warnings, never an exception. A probe runs on a file the user just
 * dropped on the window, and "this file is broken" has to be a rendered state,
 * not a crashed handler.
 */

import { contentId, extensionOf, isRecord, titleFromFilename, toNumberOr } from "@luma/shared";
import {
  type ChapterInput,
  generateChapters,
  normaliseChapters,
  parseChapterString,
} from "./chapters";
import {
  type CodecId,
  type ContainerFormat,
  containerFromPath,
  normaliseCodecId,
} from "./container";
import type { MediaFileInfo, MediaInfo, MediaMetadata } from "./metadata";
import { normaliseMetadata } from "./metadata";
import type { MediaRendition, StreamVariant } from "./playlist";
import {
  type AudioTrack,
  type Chapter,
  deriveDynamicRange,
  type MediaTracks,
  makeTrackId,
  type SubtitleFormat,
  type SubtitleTrack,
  subtitleFormatFromCodec,
  isBitmapSubtitleFormat,
  type VideoTrack,
} from "./tracks";

/**
 * Largest number of streams accepted from one container.
 *
 * Matroska and MPEG-TS files have no practical limit, and a malformed one can
 * declare a stream count in the thousands. Real files top out in the low tens
 * (a multi-language release with commentary might reach fifteen).
 */
export const MAX_STREAMS = 256;

export interface ProbeResult {
  readonly info: MediaInfo;
  readonly tracks: MediaTracks;
}

export interface ProbeOptions {
  /** Used for the title when the container carries none. */
  readonly fallbackTitle?: string;
  /** Container the caller already determined, e.g. from byte sniffing. */
  readonly containerHint?: ContainerFormat;
  /** Duration the caller already knows, e.g. from the media element. */
  readonly durationHint?: number;
  /** Keep the raw tag bag for the Inspector. */
  readonly preserveRaw?: boolean;
}

// --- ffprobe ---------------------------------------------------------------

/**
 * The subset of ffprobe's JSON that Luma reads.
 *
 * Typed loosely and validated on the way in, because the input is a JSON
 * document produced by an external process from an untrusted file — asserting
 * this shape would be a lie.
 */
export interface FfprobeStream {
  readonly index?: number;
  readonly codec_name?: string;
  readonly codec_long_name?: string;
  readonly codec_type?: string;
  readonly profile?: string;
  readonly width?: number;
  readonly height?: number;
  readonly sample_aspect_ratio?: string;
  readonly display_aspect_ratio?: string;
  readonly pix_fmt?: string;
  readonly level?: number;
  readonly color_range?: string;
  readonly color_space?: string;
  readonly color_transfer?: string;
  readonly color_primaries?: string;
  readonly r_frame_rate?: string;
  readonly avg_frame_rate?: string;
  readonly time_base?: string;
  readonly duration?: string | number;
  readonly bit_rate?: string | number;
  readonly bits_per_raw_sample?: string;
  readonly channels?: number;
  readonly channel_layout?: string;
  readonly sample_rate?: string | number;
  readonly bits_per_sample?: number;
  readonly tags?: Record<string, unknown>;
  readonly disposition?: Record<string, unknown>;
  readonly side_data_list?: readonly Record<string, unknown>[];
}

export interface FfprobeFormat {
  readonly format_name?: string;
  readonly format_long_name?: string;
  readonly duration?: string | number;
  readonly size?: string | number;
  readonly bit_rate?: string | number;
  readonly tags?: Record<string, unknown>;
}

export interface FfprobeChapter {
  readonly id?: number;
  readonly time_base?: string;
  readonly start?: number;
  readonly start_time?: string | number;
  readonly end_time?: string | number;
  readonly tags?: Record<string, unknown>;
}

export interface FfprobeOutput {
  readonly streams?: readonly FfprobeStream[];
  readonly format?: FfprobeFormat;
  readonly chapters?: readonly FfprobeChapter[];
}

/**
 * Normalise an `ffprobe -print_format json` document.
 *
 * `filename` is passed separately rather than read from ffprobe's output
 * because that field contains the path Luma handed to ffprobe — the caller
 * knows the user-facing name, and on the desktop it may be a redacted one.
 */
export function probeFromFfprobe(
  raw: unknown,
  filename: string,
  options: ProbeOptions = {},
): ProbeResult {
  const warnings: string[] = [];

  if (!isRecord(raw)) {
    return partialResult(filename, options, ["ffprobe returned no data."]);
  }

  const output = raw as FfprobeOutput;
  const declared = Array.isArray(output.streams) ? output.streams : [];
  // ffprobe's document is a JSON serialisation of what it found in an
  // untrusted file, so an entry can be anything at all — `null` included. The
  // slice bounds how many are read; the filter is what makes reading one safe.
  const streams = declared.filter(isRecord).slice(0, MAX_STREAMS);
  if (declared.length > MAX_STREAMS) {
    warnings.push(
      `This file declares ${declared.length} streams; only the first ${MAX_STREAMS} were read.`,
    );
  }
  if (streams.length === 0) warnings.push("No streams were found in this file.");

  const video: VideoTrack[] = [];
  const audio: AudioTrack[] = [];
  const subtitle: SubtitleTrack[] = [];

  for (const [position, stream] of streams.entries()) {
    const index = typeof stream.index === "number" ? stream.index : position;
    switch (stream.codec_type) {
      case "video": {
        // Attached pictures are cover art, not video. `isAudioOnly` depends on
        // this distinction, and getting it wrong turns a FLAC album into a
        // black rectangle.
        if (isAttachedPicture(stream)) {
          video.push(attachedPictureTrack(stream, index));
        } else {
          video.push(videoTrackFromFfprobe(stream, index));
        }
        break;
      }
      case "audio":
        audio.push(audioTrackFromFfprobe(stream, index, audio.length === 0));
        break;
      case "subtitle":
        subtitle.push(subtitleTrackFromFfprobe(stream, index));
        break;
      case "attachment":
        // Fonts attached for ASS rendering, cover art in some containers. Not
        // playable and not shown as a track; the subtitle engine reads them
        // from the container directly when it needs a font.
        break;
      default:
        // Data, timecode and unknown stream types are ignored rather than
        // surfaced as unplayable rows.
        break;
    }
  }

  const format = isRecord(output.format) ? output.format : undefined;
  const formatName = typeof format?.format_name === "string" ? format.format_name : undefined;
  const formatLongName =
    typeof format?.format_long_name === "string" ? format.format_long_name : undefined;
  const container =
    options.containerHint ??
    resolveFfprobeContainer(formatName, filename, video, audio) ??
    containerFromPath(filename);

  const duration =
    positiveOrUndefined(toNumberOr(format?.duration, Number.NaN)) ??
    positiveOrUndefined(options.durationHint) ??
    longestStreamDuration(streams);

  const chapters = chaptersFromFfprobe(output.chapters, duration, warnings);

  const formatTags = isRecord(format?.tags) ? (format.tags as Record<string, unknown>) : {};
  // Chapters also live in format tags for containers without native support.
  const tagChapters = parseChapterString(formatTags);
  const allChapters = chapters.length > 0 ? chapters : normaliseChapters(tagChapters, duration);

  const metadata = normaliseMetadata(formatTags, {
    fallbackTitle: options.fallbackTitle ?? titleFromFilename(filename),
    ...(options.preserveRaw === undefined ? {} : { preserveRaw: options.preserveRaw }),
  });

  const file: MediaFileInfo = {
    filename,
    ...optionalNumber("size", toNumberOr(format?.size, Number.NaN)),
    ...optionalNumber("bitrate", toNumberOr(format?.bit_rate, Number.NaN)),
    ...optionalNumber("duration", duration),
    container,
    ...(formatLongName === undefined ? {} : { containerLongName: formatLongName }),
    ...optionalNumber("creationTime", parseCreationTime(formatTags)),
  };

  return {
    info: { metadata, file, partial: false, warnings },
    tracks: { video, audio, subtitle, chapters: allChapters },
  };
}

function isAttachedPicture(stream: FfprobeStream): boolean {
  if (isRecord(stream.disposition) && stream.disposition["attached_pic"] === 1) return true;
  // Some muxers omit the disposition. A video stream with no frame rate and no
  // duration whose codec is an image codec is cover art.
  const codec = stringOrUndefined(stream.codec_name)?.toLowerCase();
  if (codec && ATTACHED_PICTURE_CODECS.has(codec)) {
    const rFrameRate = stringOrUndefined(stream.r_frame_rate);
    return rFrameRate === undefined || rFrameRate === "0/0";
  }
  return false;
}

const ATTACHED_PICTURE_CODECS = new Set(["mjpeg", "png", "bmp", "gif", "webp", "tiff"]);

function attachedPictureTrack(stream: FfprobeStream, index: number): VideoTrack {
  const codecName = stringOrUndefined(stream.codec_name);
  return {
    id: makeTrackId("video", index, `attached:${codecName ?? "image"}`),
    type: "video",
    index,
    isDefault: false,
    isForced: false,
    isAttachedPicture: true,
    dynamicRange: "unknown",
    ...(codecName === undefined ? {} : { codecId: codecName }),
    ...optionalNumber("width", numberOrUndefined(stream.width)),
    ...optionalNumber("height", numberOrUndefined(stream.height)),
  };
}

function videoTrackFromFfprobe(stream: FfprobeStream, index: number): VideoTrack {
  const codecId = stringOrUndefined(stream.codec_name)?.toLowerCase();
  const width = numberOrUndefined(stream.width);
  const height = numberOrUndefined(stream.height);
  const rotation = readRotation(stream);
  const colorTransfer = stringOrUndefined(stream.color_transfer);

  return {
    id: makeTrackId("video", index, `${codecId ?? "unknown"}:${width ?? 0}x${height ?? 0}`),
    type: "video",
    index,
    isDefault: readDisposition(stream, "default", true),
    isForced: readDisposition(stream, "forced"),
    dynamicRange: deriveDynamicRange(colorTransfer, hasDolbyVision(stream)),
    ...(codecId === undefined ? {} : { codecId, codec: describeVideoCodec(stream) }),
    ...optionalNumber("width", width),
    ...optionalNumber("height", height),
    ...optionalNumber(
      "frameRate",
      parseFrameRate(stringOrUndefined(stream.avg_frame_rate)) ??
        parseFrameRate(stringOrUndefined(stream.r_frame_rate)),
    ),
    ...optionalNumber(
      "bitDepth",
      parseBitDepth(stringOrUndefined(stream.pix_fmt), stringOrUndefined(stream.bits_per_raw_sample)),
    ),
    ...optionalString("pixelFormat", stringOrUndefined(stream.pix_fmt)),
    ...optionalString("colorSpace", stringOrUndefined(stream.color_space)),
    ...optionalString("colorRange", stringOrUndefined(stream.color_range)),
    ...optionalString("colorTransfer", colorTransfer),
    ...optionalString("colorPrimaries", stringOrUndefined(stream.color_primaries)),
    ...optionalNumber("rotation", rotation),
    ...optionalNumber("bitrate", toNumberOr(stream.bit_rate, Number.NaN)),
    ...languageAndLabel(stream),
  };
}

function audioTrackFromFfprobe(
  stream: FfprobeStream,
  index: number,
  isFirstAudio: boolean,
): AudioTrack {
  const codecId = stringOrUndefined(stream.codec_name)?.toLowerCase();
  const channels = numberOrUndefined(stream.channels);
  return {
    id: makeTrackId("audio", index, `${codecId ?? "unknown"}:${channels ?? 0}`),
    type: "audio",
    index,
    // The first audio track is the default when nothing is flagged, which is
    // what every player does and what users expect.
    isDefault: readDisposition(stream, "default", isFirstAudio),
    isForced: readDisposition(stream, "forced"),
    ...(codecId === undefined ? {} : { codecId, codec: codecId.toUpperCase() }),
    ...optionalNumber("channels", channels),
    ...optionalString("channelLayout", stringOrUndefined(stream.channel_layout)),
    ...optionalNumber("sampleRate", toNumberOr(stream.sample_rate, Number.NaN)),
    ...optionalNumber("bitDepth", numberOrUndefined(stream.bits_per_sample)),
    ...optionalNumber("bitrate", toNumberOr(stream.bit_rate, Number.NaN)),
    ...languageAndLabel(stream),
  };
}

function subtitleTrackFromFfprobe(stream: FfprobeStream, index: number): SubtitleTrack {
  const codecName = stringOrUndefined(stream.codec_name);
  const format = subtitleFormatFromCodec(codecName);
  const isBitmap = isBitmapSubtitleFormat(format);

  return {
    id: makeTrackId("subtitle", index, codecName ?? "unknown"),
    type: "subtitle",
    index,
    // A forced subtitle track must never be the container default by accident;
    // `preferredSubtitleTrack` handles forced tracks explicitly.
    isDefault: readDisposition(stream, "default"),
    isForced: readDisposition(stream, "forced"),
    delivery: "embedded",
    format: format === "unknown" ? undefined : format,
    isBitmap,
    // Embedded tracks are never native: the runtime has no way to render cues
    // that live inside an MKV. The desktop extracts them and feeds them to the
    // subtitle engine instead.
    isNative: false,
    ...(codecName === undefined
      ? {}
      : { codecId: codecName, codec: codecName.toUpperCase() }),
    ...languageAndLabel(stream),
  };
}

function languageAndLabel(stream: FfprobeStream): { language?: string; label?: string } {
  const tags = stream.tags;
  if (!isRecord(tags)) return {};
  const language =
    typeof tags["language"] === "string" ? tags["language"].toLowerCase() : undefined;
  const title = typeof tags["title"] === "string" ? tags["title"] : undefined;
  return {
    ...(language === undefined || language === "und" ? {} : { language }),
    ...(title === undefined ? {} : { label: title }),
  };
}

/**
 * ffprobe reports dispositions as a bitmask of 0/1 fields, and omits them
 * entirely when unset. `fallback` supplies the sensible default for the track
 * type when the container says nothing.
 */
function readDisposition(stream: FfprobeStream, key: string, fallback = false): boolean {
  if (!isRecord(stream.disposition)) return fallback;
  const value = stream.disposition[key];
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return fallback;
}

/**
 * Rotation lives in a `displaymatrix` side-data block, or in a `rotate` tag for
 * older files. Both are in degrees counter-clockwise, which is the opposite of
 * what a CSS transform wants, hence the negation.
 */
function readRotation(stream: FfprobeStream): number | undefined {
  const sideData = stream.side_data_list;
  if (Array.isArray(sideData)) {
    for (const entry of sideData) {
      if (!isRecord(entry)) continue;
      const rotation = entry["rotation"];
      if (typeof rotation === "number" && Number.isFinite(rotation)) {
        return normaliseRotation(-rotation);
      }
    }
  }

  const tag = isRecord(stream.tags) ? stream.tags["rotate"] : undefined;
  const parsed =
    typeof tag === "string" ? Number.parseFloat(tag) : typeof tag === "number" ? tag : undefined;
  return parsed === undefined || !Number.isFinite(parsed) ? undefined : normaliseRotation(parsed);
}

function normaliseRotation(degrees: number): number {
  const wrapped = ((degrees % 360) + 360) % 360;
  // Only the four right-angle rotations are meaningful for video.
  const snapped = Math.round(wrapped / 90) * 90;
  return snapped === 0 ? 0 : snapped % 360;
}

/** Dolby Vision is only visible as a side-data block; the colour tags cannot show it. */
function hasDolbyVision(stream: FfprobeStream): boolean {
  const sideData = stream.side_data_list;
  if (!Array.isArray(sideData)) return false;
  return sideData.some(
    (entry) => isRecord(entry) && entry["side_data_type"] === "DOVI configuration record",
  );
}

/** `"30000/1001"` → `29.97`. Returns `undefined` for `"0/0"`, which ffprobe emits for stills. */
export function parseFrameRate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parts = value.split("/");
  const numerator = Number.parseFloat(parts[0] ?? "");
  const denominator = parts.length > 1 ? Number.parseFloat(parts[1] ?? "") : 1;

  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0)
    return undefined;
  const rate = numerator / denominator;
  // Above 240 fps the container is reporting nonsense, not a frame rate.
  return rate > 0 && rate <= 240 ? rate : undefined;
}

/**
 * Bit depth from the pixel format, falling back to `bits_per_raw_sample`.
 *
 * The pixel format is the reliable source: `yuv420p10le` is 10-bit, and
 * `bits_per_raw_sample` is absent for most files.
 */
function parseBitDepth(
  pixelFormat: string | undefined,
  bitsPerRawSample: string | undefined,
): number | undefined {
  if (pixelFormat) {
    const match = pixelFormat.match(/(\d{2})(?:le|be)?$/);
    if (match?.[1]) {
      const depth = Number.parseInt(match[1], 10);
      // `yuv420p` ends in a letter, so only a plausible depth matches.
      if (depth === 9 || depth === 10 || depth === 12 || depth === 14 || depth === 16) return depth;
    }
    if (/^(rgb|bgr|ya|gbr)/.test(pixelFormat)) return 8;
    if (/p$|p(?:le|be)?$/.test(pixelFormat)) return 8;
  }

  const parsed = bitsPerRawSample ? Number.parseInt(bitsPerRawSample, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** `"HEVC Main 10"` — the codec plus profile, as the Inspector shows it. */
function describeVideoCodec(stream: FfprobeStream): string {
  const family = stringOrUndefined(stream.codec_name)?.toLowerCase() ?? "unknown";
  const display = CODEC_DISPLAY.get(family) ?? family.toUpperCase();
  const profile = stringOrUndefined(stream.profile);
  if (!profile || profile.toLowerCase() === "unknown") return display;
  return `${display} ${profile}`;
}

const CODEC_DISPLAY = new Map<string, string>([
  ["h264", "H.264"],
  ["hevc", "HEVC"],
  ["av1", "AV1"],
  ["vp8", "VP8"],
  ["vp9", "VP9"],
  ["mpeg4", "MPEG-4"],
  ["mpeg2video", "MPEG-2"],
  ["mpeg1video", "MPEG-1"],
  ["theora", "Theora"],
  ["prores", "ProRes"],
  ["dvvideo", "DV"],
  ["wmv3", "WMV"],
  ["vc1", "VC-1"],
]);

/**
 * Map ffprobe's `format_name` onto a `ContainerFormat`.
 *
 * ffprobe returns a comma-separated list of every demuxer that could open the
 * file — `"matroska,webm"` for a WebM. The first entry is the most specific, and
 * `webm` must win over `matroska` because that distinction decides whether
 * direct play is attempted.
 */
export function containerFromFfprobeFormat(
  formatName: string | undefined,
): ContainerFormat | undefined {
  if (!formatName) return undefined;
  const names = formatName.split(",").map((name) => name.trim().toLowerCase());

  if (names.includes("webm")) return "webm";
  for (const name of names) {
    const mapped = FFPROBE_FORMAT_MAP.get(name);
    if (mapped) return mapped;
  }
  return undefined;
}

/**
 * Resolve a container from ffprobe's format name, using the filename where the
 * demuxer genuinely cannot say.
 *
 * Inside the ISO base media family the demuxer name is uninformative, so the
 * extension decides: `.mov` is QuickTime and `.mp4`/`.m4a` are MPEG-4. With no
 * extension to consult the answer stays the family's general name, which is the
 * honest one — both are MPEG-4 systems files, and both play directly.
 */
const WEBM_VIDEO_CODECS = new Set(["vp8", "vp9", "av1"]);
const WEBM_AUDIO_CODECS = new Set(["opus", "vorbis"]);

function resolveFfprobeContainer(
  formatName: string | undefined,
  filename: string,
  video: readonly VideoTrack[],
  audio: readonly AudioTrack[],
): ContainerFormat | undefined {
  const fromDemuxer = containerFromFfprobeFormat(formatName);
  const fromExtension = containerFromPath(filename);

  if (fromDemuxer === "mp4" || fromDemuxer === "mov") {
    return fromExtension === "mov" || fromExtension === "mp4" ? fromExtension : "mp4";
  }

  // ffprobe reports `"matroska,webm"` for BOTH `.mkv` and `.webm`. Letting
  // `"webm"` win blindly misclassifies every `.mkv` as browser-friendly WebM
  // and bypasses remux/transcode planning.
  if (fromDemuxer === "webm" && formatName?.toLowerCase().includes("matroska")) {
    if (fromExtension === "matroska") return "matroska";
    if (fromExtension === "webm") return "webm";
    const nonWebmVideo = video.some(
      (track) =>
        !track.isAttachedPicture &&
        track.codecId !== undefined &&
        !WEBM_VIDEO_CODECS.has(track.codecId),
    );
    const nonWebmAudio = audio.some(
      (track) => track.codecId !== undefined && !WEBM_AUDIO_CODECS.has(track.codecId),
    );
    if (nonWebmVideo || nonWebmAudio) return "matroska";
  }

  return fromDemuxer;
}

/**
 * The demuxer names ffprobe lists for ISO base media files.
 *
 * It is one demuxer with seven aliases, not a ranked list, so `mov` appearing
 * first says nothing about the file — ffprobe reports this same string for an
 * `.mp4`, an `.m4a` and a real `.mov`. Answering `"mov"` from it labelled every
 * MP4 in the library as QuickTime; see `isoMediaContainer` for what resolves it.
 */
const ISO_MEDIA_FORMAT_NAMES = new Set(["mov", "mp4", "m4a", "m4b", "3gp", "3g2", "mj2"]);

const FFPROBE_FORMAT_MAP = new Map<string, ContainerFormat>([
  ["matroska", "matroska"],
  ["mov", "mp4"],
  ["mp4", "mp4"],
  ["m4a", "mp4"],
  ["3gp", "mp4"],
  ["3g2", "mp4"],
  ["mpegts", "mpeg-ts"],
  ["mpeg", "mpeg-ps"],
  ["vob", "mpeg-ps"],
  ["ogg", "ogg"],
  ["avi", "avi"],
  ["flv", "flv"],
  ["wav", "wav"],
  ["flac", "flac"],
  ["mp3", "mp3"],
  ["aac", "aac"],
  ["opus", "ogg-audio"],
  ["hls", "hls"],
  ["dash", "dash"],
]);

function longestStreamDuration(streams: readonly FfprobeStream[]): number | undefined {
  let longest: number | undefined;
  for (const stream of streams) {
    const duration = toNumberOr(stream.duration, Number.NaN);
    if (
      Number.isFinite(duration) &&
      duration > 0 &&
      (longest === undefined || duration > longest)
    ) {
      longest = duration;
    }
  }
  return longest;
}

/** `creation_time` is ISO 8601; invalid dates must not become `NaN` timestamps. */
function parseCreationTime(tags: Readonly<Record<string, unknown>>): number | undefined {
  const raw = tags["creation_time"] ?? tags["CREATION_TIME"];
  if (typeof raw !== "string") return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const MAX_CHAPTERS = 1_000;

function chaptersFromFfprobe(
  chapters: readonly FfprobeChapter[] | undefined,
  duration: number | undefined,
  warnings: string[],
): readonly Chapter[] {
  if (!Array.isArray(chapters) || chapters.length === 0) return [];

  const inputs: ChapterInput[] = [];
  const limit = Math.min(chapters.length, MAX_CHAPTERS);
  for (let i = 0; i < limit; i += 1) {
    const chapter = chapters[i];
    if (!isRecord(chapter)) continue;
    const start = toNumberOr(chapter.start_time, Number.NaN);
    if (!Number.isFinite(start)) continue;

    const end = toNumberOr(chapter.end_time, Number.NaN);
    const tags = isRecord(chapter.tags) ? chapter.tags : {};
    const title = typeof tags["title"] === "string" ? tags["title"] : undefined;

    inputs.push({
      startTime: start,
      ...(Number.isFinite(end) ? { endTime: end } : {}),
      ...(title === undefined ? {} : { title }),
    });
  }

  if (inputs.length === 0 && chapters.length > 0) {
    warnings.push("Chapters were present but had no readable timestamps.");
  }
  return normaliseChapters(inputs, duration);
}

// --- Browser ---------------------------------------------------------------

/** What an `HTMLMediaElement` can tell us. Everything else has to be inferred. */
export interface BrowserProbeInput {
  readonly duration?: number;
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  /**
   * The element's `textTracks`. Only the descriptive fields: a `TextTrack` is a
   * live object and holding one here would keep a media element alive.
   */
  readonly textTracks?: readonly {
    readonly id?: string;
    readonly kind?: string;
    readonly label?: string;
    readonly language?: string;
  }[];
  /** `videoTracks` where the engine exposes it (Safari). */
  readonly audioTracks?: readonly {
    readonly id?: string;
    readonly label?: string;
    readonly language?: string;
    readonly enabled?: boolean;
  }[];
  /** Whether the source is a live stream, if already known. */
  readonly isLive?: boolean;
}

/**
 * Build a result from what a browser element exposes.
 *
 * The output is always `partial: true`, and that is the point: the browser
 * genuinely cannot report codecs, bitrates or embedded subtitle tracks. Marking
 * it partial is what tells the UI to offer "Analyse in detail" (which runs
 * ffprobe, on the desktop) instead of presenting a half-empty Inspector as if
 * it were complete.
 */
export function probeFromBrowser(
  input: BrowserProbeInput,
  filename: string,
  options: ProbeOptions = {},
): ProbeResult {
  const video: VideoTrack[] = [];
  const audio: AudioTrack[] = [];
  const subtitle: SubtitleTrack[] = [];

  const hasVideo = typeof input.videoWidth === "number" && input.videoWidth > 0;

  if (hasVideo) {
    video.push({
      id: makeTrackId("video", 0, `browser:${input.videoWidth}x${input.videoHeight}`),
      type: "video",
      index: 0,
      isDefault: true,
      isForced: false,
      dynamicRange: "unknown",
      ...optionalNumber("width", input.videoWidth),
      ...optionalNumber("height", input.videoHeight),
    });
  }

  for (const [index, track] of (input.audioTracks ?? []).entries()) {
    audio.push({
      id: makeTrackId("audio", index, track.id ?? track.label ?? `browser-audio-${index}`),
      type: "audio",
      index,
      isDefault: track.enabled === true || index === 0,
      isForced: false,
      ...(track.language === undefined ? {} : { language: track.language.toLowerCase() }),
      ...(track.label === undefined ? {} : { label: track.label }),
    });
  }

  // The browser's own `<track>` elements and HLS in-band tracks appear here.
  for (const [index, track] of (input.textTracks ?? []).entries()) {
    const kind = (track.kind ?? "").toLowerCase();
    // `metadata` and `chapters` tracks are not subtitles and must not appear in
    // the subtitle menu.
    if (kind === "metadata" || kind === "chapters") continue;

    subtitle.push({
      id: makeTrackId("subtitle", index, track.id ?? track.label ?? `browser-text-${index}`),
      type: "subtitle",
      index,
      isDefault: false,
      isForced: kind === "forced",
      delivery: "native",
      isBitmap: false,
      isNative: true,
      ...(track.language ? { language: track.language.toLowerCase() } : {}),
      ...(track.label ? { label: track.label } : {}),
    });
  }

  const duration = input.isLive === true ? undefined : positiveOrUndefined(input.duration);
  const container = options.containerHint ?? containerFromPath(filename);

  const metadata = normaliseMetadata(
    {},
    {
      fallbackTitle: options.fallbackTitle ?? titleFromFilename(filename),
    },
  );

  return {
    info: {
      metadata,
      file: {
        filename,
        container,
        ...optionalNumber("duration", duration),
      },
      partial: true,
      warnings: [
        "This file was read by the browser, which cannot report codecs or embedded subtitle tracks.",
      ],
    },
    tracks: { video, audio, subtitle, chapters: [] },
  };
}

// --- Streams (HLS / DASH) --------------------------------------------------

export interface StreamProbeInput {
  readonly isLive: boolean;
  readonly duration?: number;
  /** HLS variants or DASH Representations, already normalised to one shape. */
  readonly variants?: readonly StreamVariant[];
  /** HLS `#EXT-X-MEDIA` renditions or DASH adaptation sets. */
  readonly renditions?: readonly MediaRendition[];
  /** Declared total duration from a DASH `mediaPresentationDuration`. */
  readonly container?: ContainerFormat;
}

/**
 * Build a result from a stream manifest.
 *
 * Renditions become tracks with `delivery: "native"`, because that is how the
 * runtime will actually present them: hls.js and the browser's own HLS support
 * both expose manifest renditions through the element's track lists, not
 * through anything Luma renders itself.
 *
 * The video track is derived from the highest variant, since a manifest
 * describes a ladder of the same content rather than several tracks. The full
 * ladder is returned in `variants` for the quality selector.
 */
export function probeFromStream(
  input: StreamProbeInput,
  filename: string,
  options: ProbeOptions = {},
): ProbeResult {
  const warnings: string[] = [];
  const video: VideoTrack[] = [];
  const audio: AudioTrack[] = [];
  const subtitle: SubtitleTrack[] = [];

  const variants = input.variants ?? [];
  const best = pickHighestVariant(variants);

  if (best) {
    const codecs = parseVariantCodecs(best.codecs);
    const videoCodecId = codecs.video;

    video.push({
      id: makeTrackId("video", 0, `stream:${best.width ?? 0}x${best.height ?? 0}`),
      type: "video",
      index: 0,
      isDefault: true,
      isForced: false,
      dynamicRange: "unknown",
      ...(videoCodecId === undefined
        ? {}
        : { codecId: videoCodecId, codec: videoCodecId.toUpperCase() }),
      ...optionalNumber("width", best.width),
      ...optionalNumber("height", best.height),
      ...optionalNumber("frameRate", best.frameRate),
      ...optionalNumber("bitrate", best.bandwidth),
    });
  }

  const renditions = input.renditions ?? [];

  for (const [index, rendition] of renditions.entries()) {
    if (rendition.type === "audio") {
      audio.push({
        id: makeTrackId("audio", index, rendition.id),
        type: "audio",
        index,
        isDefault:
          rendition.isDefault ||
          (index === 0 && !renditions.some((r) => r.type === "audio" && r.isDefault)),
        isForced: rendition.isForced,
        ...(rendition.language === undefined ? {} : { language: rendition.language }),
        ...(rendition.name === undefined ? {} : { label: rendition.name }),
      });
      continue;
    }

    if (rendition.type === "subtitles" || rendition.type === "closed-captions") {
      // A subtitle rendition with no URI is muxed into the variant stream and
      // only reachable when that variant is selected; it is still listed, with
      // the caveat recorded rather than hidden.
      if (rendition.uri === undefined) {
        warnings.push(
          `The subtitle track "${rendition.name ?? rendition.language ?? "unnamed"}" is embedded in the video stream and may not be selectable.`,
        );
      }

      subtitle.push({
        id: makeTrackId("subtitle", index, rendition.id),
        type: "subtitle",
        index,
        isDefault: rendition.isDefault,
        isForced: rendition.isForced,
        delivery: "native",
        format: "vtt",
        isBitmap: false,
        isNative: true,
        ...(rendition.language === undefined ? {} : { language: rendition.language }),
        ...(rendition.name === undefined ? {} : { label: rendition.name }),
        ...(rendition.uri === undefined ? {} : { url: rendition.uri }),
      });
    }
  }

  const duration = input.isLive ? undefined : positiveOrUndefined(input.duration);
  const container = input.container ?? options.containerHint ?? containerFromPath(filename);

  const metadata = normaliseMetadata(
    {},
    {
      fallbackTitle: options.fallbackTitle ?? titleFromFilename(filename),
    },
  );

  return {
    info: {
      metadata,
      file: {
        filename,
        container,
        ...optionalNumber("duration", duration),
        ...optionalNumber("bitrate", best?.bandwidth),
      },
      // A manifest describes the streams but never the content, so the result is
      // partial for the same reason the browser's is.
      partial: true,
      warnings,
    },
    tracks: { video, audio, subtitle, chapters: [] },
  };
}

/** The variant a player should start on: the highest bandwidth one. */
export function pickHighestVariant(variants: readonly StreamVariant[]): StreamVariant | undefined {
  let best: StreamVariant | undefined;
  for (const variant of variants) {
    const bandwidth = variant.bandwidth ?? variant.averageBandwidth ?? 0;
    const bestBandwidth = best ? (best.bandwidth ?? best.averageBandwidth ?? 0) : -1;
    if (!best || bandwidth > bestBandwidth) best = variant;
  }
  return best;
}

/**
 * Split an HLS `CODECS` attribute into its video and audio halves.
 *
 * The value is a comma-separated list of RFC 6381 codec strings, and the two
 * families are distinguished by their prefix (`avc1`, `hvc1`, `av01`, `vp09` for
 * video; `mp4a`, `ac-3`, `ec-3`, `opus` for audio).
 */
export function parseVariantCodecs(codecs: string | undefined): {
  video?: CodecId;
  audio?: CodecId;
} {
  if (!codecs) return {};

  let video: CodecId | undefined;
  let audio: CodecId | undefined;

  for (const entry of codecs.split(",")) {
    const prefix = entry.trim().split(".")[0]?.toLowerCase();
    if (!prefix) continue;

    const videoAlias = VIDEO_CODEC_PREFIXES.get(prefix);
    const audioAlias = AUDIO_CODEC_PREFIXES.get(prefix);
    if (videoAlias !== undefined) {
      video ??= normaliseCodecId(videoAlias);
    } else if (audioAlias !== undefined) {
      audio ??= normaliseCodecId(audioAlias);
    }
  }

  return {
    ...(video === undefined || video === "unknown" ? {} : { video }),
    ...(audio === undefined || audio === "unknown" ? {} : { audio }),
  };
}

const VIDEO_CODEC_PREFIXES = new Map<string, string>([
  ["avc1", "h264"],
  ["avc3", "h264"],
  ["hvc1", "hevc"],
  ["hev1", "hevc"],
  ["dvh1", "hevc"],
  ["dvhe", "hevc"],
  ["av01", "av1"],
  ["vp09", "vp9"],
  ["vp08", "vp8"],
]);

const AUDIO_CODEC_PREFIXES = new Map<string, string>([
  ["mp4a", "aac"],
  ["ac-3", "ac3"],
  ["ec-3", "eac3"],
  ["opus", "opus"],
  ["vorbis", "vorbis"],
  ["flac", "flac"],
  ["alac", "alac"],
  ["dtsc", "dts"],
]);

// --- Merging ---------------------------------------------------------------

/**
 * Merge a detailed probe over a preliminary one.
 *
 * The real sequence is: the browser reports a duration immediately so the UI
 * can render, then ffprobe finishes and supplies real tracks. Merging rather
 * than replacing keeps the duration when ffprobe could not determine one (a
 * truncated download), and keeps the browser's text tracks when ffprobe was not
 * run at all.
 *
 * `detailed` wins wherever it has an answer; `preliminary` fills the gaps.
 */
export function mergeProbeResults(preliminary: ProbeResult, detailed: ProbeResult): ProbeResult {
  const duration = detailed.info.file.duration ?? preliminary.info.file.duration;

  return {
    info: {
      metadata: mergePreferringDetailed(preliminary.info.metadata, detailed.info.metadata),
      file: {
        ...preliminary.info.file,
        ...detailed.info.file,
        ...(duration === undefined ? {} : { duration }),
      },
      // A complete detailed probe (e.g. ffprobe) upgrades a preliminary browser
      // probe to complete; if the detailed probe itself is partial, stay partial.
      partial: detailed.info.partial,
      warnings: [...new Set([...preliminary.info.warnings, ...detailed.info.warnings])],
    },
    tracks: {
      video: detailed.tracks.video.length > 0 ? detailed.tracks.video : preliminary.tracks.video,
      audio: detailed.tracks.audio.length > 0 ? detailed.tracks.audio : preliminary.tracks.audio,
      subtitle: mergeSubtitleTracks(preliminary.tracks.subtitle, detailed.tracks.subtitle),
      chapters:
        detailed.tracks.chapters.length > 0
          ? detailed.tracks.chapters
          : preliminary.tracks.chapters,
    },
  };
}

function mergePreferringDetailed(
  preliminary: MediaMetadata,
  detailed: MediaMetadata,
): MediaMetadata {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(preliminary)) {
    if (value !== undefined) merged[key] = value;
  }
  for (const [key, value] of Object.entries(detailed)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as unknown as MediaMetadata;
}

/**
 * Subtitle tracks are additive, not exclusive: the browser's native tracks and
 * the container's embedded tracks are genuinely different tracks. They are
 * de-duplicated by language plus label so the same track arriving from both
 * probes does not appear twice in the menu.
 */
function mergeSubtitleTracks(
  preliminary: readonly SubtitleTrack[],
  detailed: readonly SubtitleTrack[],
): readonly SubtitleTrack[] {
  if (preliminary.length === 0) return detailed;
  if (detailed.length === 0) return preliminary;

  const seen = new Set(detailed.map(subtitleKey));
  const extra = preliminary.filter((track) => !seen.has(subtitleKey(track)));
  return [...detailed, ...extra];
}

function subtitleKey(track: SubtitleTrack): string {
  return `${track.language ?? ""}|${(track.label ?? "").toLowerCase()}`;
}

// --- Fallbacks -------------------------------------------------------------

/** A result for a source that could not be probed at all. Still valid, still renderable. */
export function partialResult(
  filename: string,
  options: ProbeOptions = {},
  warnings: readonly string[] = [],
): ProbeResult {
  const container = options.containerHint ?? containerFromPath(filename);
  const duration = positiveOrUndefined(options.durationHint);

  return {
    info: {
      metadata: normaliseMetadata(
        {},
        {
          fallbackTitle: options.fallbackTitle ?? titleFromFilename(filename),
        },
      ),
      file: {
        filename,
        container,
        ...optionalNumber("duration", duration),
      },
      partial: true,
      warnings,
    },
    tracks: { video: [], audio: [], subtitle: [], chapters: [] },
  };
}

/**
 * Synthesise chapters for a file that has none.
 *
 * Kept here rather than wired into the probes so it stays an explicit user
 * action: generating chapters changes what the seek bar shows, and doing it
 * silently on every file without markers would be a surprise.
 */
export function withGeneratedChapters(
  tracks: MediaTracks,
  duration: number,
  intervalSeconds?: number,
): MediaTracks {
  if (tracks.chapters.length > 0) return tracks;
  const chapters = generateChapters(duration, intervalSeconds);
  return chapters.length === 0 ? tracks : { ...tracks, chapters };
}

// --- Helpers ---------------------------------------------------------------

function optionalNumber<K extends string>(
  key: K,
  value: number | undefined,
): Record<K, number> | Record<string, never> {
  // `NaN` and infinities are not values: a duration of `NaN` renders as "NaN"
  // in the Inspector and poisons every arithmetic use downstream.
  if (value === undefined || !Number.isFinite(value)) return {};
  return { [key]: value } as Record<K, number>;
}

function optionalString<K extends string>(
  key: K,
  value: string | undefined,
): Record<K, string> | Record<string, never> {
  if (value === undefined || value === "") return {};
  return { [key]: value } as Record<K, string>;
}

function positiveOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The extension a subtitle sidecar claims, as a `SubtitleFormat`.
 *
 * Used when the user loads an external subtitle file, where there is no
 * container and no ffprobe — only a filename.
 */
export function subtitleFormatFromFilename(filename: string): SubtitleFormat {
  const extension = extensionOf(filename);
  switch (extension) {
    case "srt":
      return "srt";
    case "vtt":
    case "webvtt":
      return "vtt";
    case "ass":
      return "ass";
    case "ssa":
      return "ssa";
    case "lrc":
      return "lrc";
    case "sub":
      // `.sub` is MicroDVD text or VobSub bitmap; the extension alone cannot
      // distinguish them, and guessing wrong means rendering binary as text.
      return "unknown";
    case "sup":
      return "pgs";
    case "idx":
      return "vobsub";
    default:
      return "unknown";
  }
}

/** A stable identity for a subtitle file, used to de-duplicate loaded sidecars. */
export function subtitleFileId(filename: string, size?: number): string {
  return contentId(`subtitle:${filename}:${size ?? 0}`);
}
