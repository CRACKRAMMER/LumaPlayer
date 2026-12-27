/**
 * Track model.
 *
 * One shape describes a track whether it came from `ffprobe`, from a
 * `TextTrackList`, from an HLS manifest or from a DASH adaptation set. The
 * normalisers in `probe.ts` are responsible for that convergence; this file
 * only defines the destination.
 *
 * `id` values are stable across a reload of the same file, because resume and
 * settings ("always prefer the Japanese audio track") are persisted against
 * them.
 */

import { contentId } from "@luma/shared";

export type TrackType = "video" | "audio" | "subtitle";

interface TrackBase {
  /** Stable within a media item and a probe of the same bytes. */
  readonly id: string;
  readonly type: TrackType;
  /** Index in the container's track order, for stable display ordering. */
  readonly index: number;
  /** ISO 639 code as reported by the container, un-normalised. */
  readonly language?: string;
  /** Human-readable label supplied by the container (mkv titles, HLS NAME). */
  readonly label?: string;
  /** True when the container flags this as the default track. */
  readonly isDefault: boolean;
  /** True when the container flags this as forced (subtitles on foreign dialogue). */
  readonly isForced: boolean;
  /** Codec description for the inspector, e.g. `"AAC"`, `"HEVC Main 10"`. */
  readonly codec?: string;
  /** Raw codec identifier from the probe, e.g. `"hevc"`. */
  readonly codecId?: string;
  /** Bitrate in bits per second when reported. */
  readonly bitrate?: number;
}

export interface VideoTrack extends TrackBase {
  readonly type: "video";
  readonly width?: number;
  readonly height?: number;
  readonly frameRate?: number;
  /** Bits per colour component (8, 10, 12). */
  readonly bitDepth?: number;
  /** `"yuv420p"`, `"yuv420p10le"`, … */
  readonly pixelFormat?: string;
  /** `"bt709"`, `"bt2020nc"`, … */
  readonly colorSpace?: string;
  /** `"tv"` or `"pc"`. */
  readonly colorRange?: string;
  /** `"bt709"`, `"smpte2084"` (PQ/HDR10), `"arib-std-b67"` (HLG). */
  readonly colorTransfer?: string;
  /** `"bt709"`, `"bt2020"`. */
  readonly colorPrimaries?: string;
  /** Detected dynamic range, derived from the transfer characteristic. */
  readonly dynamicRange: DynamicRange;
  /** Rotation from a display matrix, in degrees clockwise. */
  readonly rotation?: number;
  readonly isAttachedPicture?: boolean;
}

export type DynamicRange = "sdr" | "hdr10" | "hdr10-plus" | "hlg" | "dolby-vision" | "unknown";

export interface AudioTrack extends TrackBase {
  readonly type: "audio";
  readonly channels?: number;
  /** Channel layout, e.g. `"5.1"`, `"stereo"`. More precise than `channels`. */
  readonly channelLayout?: string;
  readonly sampleRate?: number;
  /** Bits per sample for PCM/FLAC, when lossless. */
  readonly bitDepth?: number;
  /** ReplayGain track gain in dB, when the container carries it. */
  readonly replayGainDb?: number;
  readonly replayGainPeak?: number;
}

export interface SubtitleTrack extends TrackBase {
  readonly type: "subtitle";
  /**
   * How the cues will be obtained.
   *  - `embedded`: inside the container; desktop extracts them, web usually cannot.
   *  - `external`: a sidecar file or a URL the user supplied.
   *  - `native`: the runtime exposes it as a `TextTrack` (HLS in-band, `<track>`).
   */
  readonly delivery: SubtitleDelivery;
  /** Format of the cue data, once known. */
  readonly format?: SubtitleFormat;
  /** True when the track is a bitmap format (PGS, VobSub) that needs OCR to render. */
  readonly isBitmap: boolean;
  /** True when the runtime can render this track itself via a `TextTrack`. */
  readonly isNative: boolean;
  /** For external tracks: where the cues should be read from. */
  readonly url?: string;
}

export type SubtitleDelivery = "embedded" | "external" | "native";

/**
 * Formats Luma understands.
 *
 * `pgs`/`vobsub` are listed because they must be *detected and reported*, not
 * because they are rendered: a user seeing "PGS (unsupported)" in the subtitle
 * menu is a far better outcome than an empty menu.
 */
export type SubtitleFormat =
  "srt" | "vtt" | "ass" | "ssa" | "subrip" | "lrc" | "pgs" | "vobsub" | "unknown";

export type MediaTrack = VideoTrack | AudioTrack | SubtitleTrack;

export interface MediaTracks {
  readonly video: readonly VideoTrack[];
  readonly audio: readonly AudioTrack[];
  readonly subtitle: readonly SubtitleTrack[];
  /**
   * Chapters discovered by the probe. Kept alongside tracks because both come
   * from the same probe and are invalidated together.
   */
  readonly chapters: readonly Chapter[];
}

export interface Chapter {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  /** Start time in seconds. */
  readonly startTime: number;
  /** End time in seconds; derived from the next chapter when the container omits it. */
  readonly endTime: number;
  readonly language?: string;
  /** For HLS/DASH: the URL this chapter's segments live at. */
  readonly url?: string;
  /** True for chapters Luma inferred rather than read from the container. */
  readonly isGenerated?: boolean;
}

export const EMPTY_TRACKS: MediaTracks = {
  video: [],
  audio: [],
  subtitle: [],
  chapters: [],
};

// --- Queries ---------------------------------------------------------------

/** The video track a player should use: the default one, else the first. */
export function primaryVideoTrack(tracks: MediaTracks): VideoTrack | undefined {
  return tracks.video.find((track) => track.isDefault) ?? tracks.video[0];
}

export function primaryAudioTrack(tracks: MediaTracks): AudioTrack | undefined {
  return tracks.audio.find((track) => track.isDefault) ?? tracks.audio[0];
}

export function findTrack(tracks: MediaTracks, id: string): MediaTrack | undefined {
  return (
    tracks.video.find((t) => t.id === id) ??
    tracks.audio.find((t) => t.id === id) ??
    tracks.subtitle.find((t) => t.id === id)
  );
}

export function findSubtitleTrack(tracks: MediaTracks, id: string): SubtitleTrack | undefined {
  return tracks.subtitle.find((track) => track.id === id);
}

export function findAudioTrack(tracks: MediaTracks, id: string): AudioTrack | undefined {
  return tracks.audio.find((track) => track.id === id);
}

/**
 * Choose the subtitle track to enable by default.
 *
 * Preference order, and the reasoning for each step:
 *  1. A forced track — it exists precisely to be shown.
 *  2. A track matching a preferred language the user configured.
 *  3. An external track marked default. The user loaded this file themselves a
 *     moment ago, so it beating silence is not the same guess as auto-enabling
 *     a subtitle out of the container.
 *  4. Nothing. Auto-enabling the first English subtitle on a Japanese film is a
 *     common player annoyance; the user asked for no subtitles by default.
 */
export function preferredSubtitleTrack(
  tracks: MediaTracks,
  preferredLanguages: readonly string[] = [],
): SubtitleTrack | undefined {
  const usable = tracks.subtitle.filter((track) => !track.isBitmap);
  const forced = usable.find((track) => track.isForced);
  if (forced) return forced;

  for (const language of preferredLanguages) {
    const normalised = language.toLowerCase();
    const match = usable.find((track) => languageMatches(track.language, normalised));
    if (match) return match;
  }

  // An external subtitle the user explicitly loaded should win over silence.
  return usable.find((track) => track.delivery === "external" && track.isDefault);
}

/** Choose the audio track to start with. */
export function preferredAudioTrack(
  tracks: MediaTracks,
  preferredLanguages: readonly string[] = [],
): AudioTrack | undefined {
  for (const language of preferredLanguages) {
    const normalised = language.toLowerCase();
    const match = tracks.audio.find((track) => languageMatches(track.language, normalised));
    if (match) return match;
  }
  return primaryAudioTrack(tracks);
}

/**
 * Compare a container language tag against a preference.
 * Handles `ja` vs `jpn` vs `ja-JP` without pulling in a full BCP-47 library.
 */
export function languageMatches(tag: string | undefined, preference: string): boolean {
  if (!tag) return false;
  const a = tag.toLowerCase().trim();
  const b = preference.toLowerCase().trim();
  if (a === b) return true;

  const aBase = a.split("-")[0] ?? a;
  const bBase = b.split("-")[0] ?? b;
  if (aBase === bBase) return true;

  // ISO 639-1 ↔ 639-2/B three-letter equivalence for the codes that matter.
  const aNorm = ISO639_ALIASES.get(aBase) ?? aBase;
  const bNorm = ISO639_ALIASES.get(bBase) ?? bBase;
  return aNorm === bNorm;
}

const ISO639_ALIASES = new Map<string, string>([
  ["en", "eng"],
  ["ja", "jpn"],
  ["zh", "zho"],
  ["ko", "kor"],
  ["fr", "fra"],
  ["de", "deu"],
  ["es", "spa"],
  ["it", "ita"],
  ["pt", "por"],
  ["ru", "rus"],
  ["ar", "ara"],
  ["hi", "hin"],
  ["nl", "nld"],
  ["pl", "pol"],
  ["sv", "swe"],
  ["tr", "tur"],
  ["th", "tha"],
  ["vi", "vie"],
  ["uk", "ukr"],
  ["he", "heb"],
  // Common three-letter spellings that are not the bibliographic code.
  ["chi", "zho"],
  ["ger", "deu"],
  ["fre", "fra"],
  ["cze", "ces"],
  ["dut", "nld"],
  ["gre", "ell"],
  ["rum", "ron"],
  ["may", "msa"],
  ["wel", "cym"],
  ["per", "fas"],
]);

/** True when at least one playable video track exists. */
export function hasVideo(tracks: MediaTracks): boolean {
  return tracks.video.some((track) => track.isAttachedPicture !== true);
}

/**
 * Whether this item should open in Music Mode.
 *
 * Audio-only is the common case; an item with a video stream that is nothing
 * but attached cover art (very common in FLAC and M4A) is also audio-only, and
 * treating it as video would give a black rectangle instead of a record.
 */
export function isAudioOnly(tracks: MediaTracks): boolean {
  const realVideo = tracks.video.filter((track) => track.isAttachedPicture !== true);
  return realVideo.length === 0;
}

/** Total bitrate across all tracks, when reported. */
export function totalBitrate(tracks: MediaTracks): number | undefined {
  const values = [...tracks.video, ...tracks.audio]
    .map((track) => track.bitrate)
    .filter((value): value is number => typeof value === "number" && value > 0);
  if (values.length === 0) return undefined;
  return values.reduce((sum, value) => sum + value, 0);
}

// --- Construction helpers --------------------------------------------------

export function makeTrackId(type: TrackType, index: number, discriminator: string): string {
  return `${type}:${index}:${contentId(discriminator)}`;
}

/**
 * Derive dynamic range from the container's colour metadata.
 *
 * Dolby Vision is only detectable from a side-data block, which the caller
 * supplies as `hasDolbyVision`; the colour tags alone cannot distinguish it
 * from HDR10.
 */
export function deriveDynamicRange(
  colorTransfer: string | undefined,
  hasDolbyVision = false,
): DynamicRange {
  if (hasDolbyVision) return "dolby-vision";
  switch (colorTransfer?.toLowerCase()) {
    case "smpte2084":
    case "smpte-st-2084":
      return "hdr10";
    case "arib-std-b67":
      return "hlg";
    default:
      return colorTransfer ? "sdr" : "unknown";
  }
}

/** Map an ffprobe/container codec identifier onto a display name. */
const CODEC_DISPLAY_NAMES = new Map<string, string>([
  ["h264", "H.264"],
  ["avc1", "H.264"],
  ["hevc", "HEVC"],
  ["h265", "HEVC"],
  ["av1", "AV1"],
  ["vp8", "VP8"],
  ["vp9", "VP9"],
  ["mpeg4", "MPEG-4"],
  ["mpeg2video", "MPEG-2"],
  ["theora", "Theora"],
  ["aac", "AAC"],
  ["mp3", "MP3"],
  ["opus", "Opus"],
  ["vorbis", "Vorbis"],
  ["flac", "FLAC"],
  ["alac", "ALAC"],
  ["pcm_s16le", "PCM 16-bit"],
  ["pcm_s24le", "PCM 24-bit"],
  ["ac3", "AC-3"],
  ["eac3", "E-AC-3"],
  ["dts", "DTS"],
  ["truehd", "TrueHD"],
  ["subrip", "SubRip"],
  ["ass", "ASS"],
  ["ssa", "SSA"],
  ["mov_text", "WebVTT (mov_text)"],
  ["webvtt", "WebVTT"],
  ["hdmv_pgs_subtitle", "PGS"],
  ["dvd_subtitle", "VobSub"],
]);

export function codecDisplayName(codecId: string | undefined): string | undefined {
  if (!codecId) return undefined;
  const key = codecId.toLowerCase();
  return CODEC_DISPLAY_NAMES.get(key) ?? codecId.toUpperCase();
}

/** Classify a subtitle codec identifier into a format Luma can reason about. */
export function subtitleFormatFromCodec(codecId: string | undefined): SubtitleFormat {
  switch (codecId?.toLowerCase()) {
    case "subrip":
    case "srt":
      return "srt";
    case "ass":
      return "ass";
    case "ssa":
      return "ssa";
    case "webvtt":
    case "vtt":
    case "mov_text":
      return "vtt";
    case "hdmv_pgs_subtitle":
    case "pgssub":
      return "pgs";
    case "dvd_subtitle":
    case "vobsub":
      return "vobsub";
    default:
      return "unknown";
  }
}

/** Bitmap subtitle formats need OCR; Luma detects and reports them, but cannot render them. */
export function isBitmapSubtitleFormat(format: SubtitleFormat): boolean {
  return format === "pgs" || format === "vobsub";
}
