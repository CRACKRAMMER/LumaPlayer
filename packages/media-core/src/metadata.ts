/**
 * `MediaMetadata` — one shape for everything a tagger, a container or a server
 * can tell us about a file.
 *
 * Sources that feed this (per the brief): ID3v1/v2, Vorbis Comment, MP4 atoms,
 * Matroska tags, ffprobe's format/stream tags, and whatever the browser exposes
 * for a picked file. Each of those disagrees about field names, about whether
 * track numbers are `"3"` or `3` or `"3/12"`, and about whether a cover is a
 * separate stream or an attached picture.
 *
 * Normalisation happens once, in `probe.ts`, so that the Music Mode UI, the
 * Inspector and the library all read the same well-typed object.
 */

import { normaliseText } from "@luma/shared";

export interface MediaMetadata {
  /** Primary title. Always present after normalisation; falls back to the filename. */
  readonly title: string;
  readonly album?: string;
  readonly artist?: string;
  /** For compilations: the album-level artist, distinct from the track artist. */
  readonly albumArtist?: string;
  /** Track number within its disc. */
  readonly trackNumber?: number;
  /** Total tracks on the release, from a `"3/12"` style tag. */
  readonly trackTotal?: number;
  readonly discNumber?: number;
  readonly discTotal?: number;
  readonly year?: number;
  readonly genre?: string;
  readonly comment?: string;
  /** ReplayGain track gain in dB. Applied only when the user enables it. */
  readonly replayGainDb?: number;
  readonly replayGainPeak?: number;
  /** MusicBrainz identifiers, when present. Useful for stable identity. */
  readonly musicBrainzTrackId?: string;
  readonly musicBrainzAlbumId?: string;
  /** Cover art, already fetched. May be absent even when the file has one. */
  readonly artwork?: Artwork;
  /** Every tag the source provided, un-normalised, for the Inspector. */
  readonly raw?: Readonly<Record<string, string>>;
}

export interface Artwork {
  /** Where the bytes came from: an embedded stream or a sidecar file. */
  readonly source: "embedded" | "sidecar" | "url" | "generated";
  readonly mimeType?: string;
  /** Object URL or data URL, ready to render. Callers must revoke object URLs they own. */
  readonly url?: string;
  readonly width?: number;
  readonly height?: number;
  /** Size in bytes, when known. The cache uses it for eviction accounting. */
  readonly size?: number;
}

export interface MediaFileInfo {
  /** Filename including extension. */
  readonly filename: string;
  /** Size in bytes, when known. */
  readonly size?: number;
  /** Last modification time, ms since epoch. */
  readonly modifiedAt?: number;
  /** Container as reported by the probe, which is more reliable than the extension. */
  readonly container?: string;
  /** Container long name for display: `"Matroska"`, `"MPEG-4"`. */
  readonly containerLongName?: string;
  /** Overall bitrate in bits per second. */
  readonly bitrate?: number;
  /** Duration in seconds. `undefined` for a live stream. */
  readonly duration?: number;
  /** Creation time from container metadata, when present. */
  readonly creationTime?: number;
}

/**
 * Metadata + file facts, as produced by a probe and consumed by the UI.
 *
 * This is the payload that both the web `<video>` path and the desktop ffprobe
 * path converge on, which is what lets `MediaInspector` be a single component.
 */
export interface MediaInfo {
  readonly metadata: MediaMetadata;
  readonly file: MediaFileInfo;
  /**
   * True when the probe could not read the file (a codec it does not know, a
   * truncated download). The UI shows what it has and a diagnostic note rather
   * than an empty panel.
   */
  readonly partial: boolean;
  /** Non-fatal problems encountered while probing, for the diagnostics panel. */
  readonly warnings: readonly string[];
}

export const UNKNOWN_TITLE = "Unknown";

// --- Normalisation ---------------------------------------------------------

/**
 * Parse a `"3/12"` style number tag.
 *
 * Returns both components because ID3v2's `TRCK` and Vorbis's `TRACKNUMBER`
 * commonly carry the total in the same field, and discarding it loses
 * information the Inspector wants to show.
 */
export function parseNumberPair(value: unknown): { number?: number; total?: number } {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? { number: value } : {};
  }
  if (typeof value !== "string") return {};

  const [numberPart, totalPart] = value.split("/");
  const number = toPositiveInt(numberPart);
  const total = toPositiveInt(totalPart);

  return {
    ...(number === undefined ? {} : { number }),
    ...(total === undefined ? {} : { total }),
  };
}

function toPositiveInt(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Extract a four-digit year from the many shapes a date tag takes:
 * `"1999"`, `"1999-03-31"`, `"1999/03/31"`, `"31 March 1999"`.
 * Returns `undefined` rather than guessing when no plausible year is present.
 */
export function parseYear(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1000 && value <= 9999 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;

  const match = value.match(/\b(1\d{3}|2\d{3})\b/);
  if (!match?.[1]) return undefined;
  const year = Number.parseInt(match[1], 10);
  return year >= 1000 && year <= 9999 ? year : undefined;
}

/** Parse a numeric tag that may be a string, and may carry units. */
export function parseNumericTag(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const parsed = Number.parseFloat(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The set of source keys each logical field may arrive under.
 *
 * ffprobe, ID3, Vorbis and MP4 atoms all differ; listing them in one table is
 * what keeps this from becoming a chain of conditionals in the normaliser.
 */
const FIELD_ALIASES: Record<keyof MediaMetadata & string, readonly string[]> = {
  title: ["title", "TIT2", "TITLE", "©nam", "TRACKTITLE", "episode_title"],
  album: ["album", "TALB", "ALBUM", "©alb", "album_title"],
  artist: ["artist", "TPE1", "ARTIST", "©ART", "album_artist", "performer"],
  albumArtist: ["album_artist", "TPE2", "ALBUMARTIST", "aART", "ALBUM_ARTIST"],
  trackNumber: ["track", "TRCK", "TRACKNUMBER", "trkn", "track_number"],
  trackTotal: ["track_total", "TRACKTOTAL", "TOTALTRACKS", "tracktotal"],
  discNumber: ["disc", "TPOS", "DISCNUMBER", "disk", "disc_number"],
  discTotal: ["disc_total", "DISCTOTAL", "TOTALDISCS", "disctotal"],
  year: ["date", "TDRC", "TYER", "DATE", "YEAR", "©day", "year"],
  genre: ["genre", "TCON", "GENRE", "©gen", "gnre"],
  comment: ["comment", "COMM", "COMMENT", "©cmt", "description"],
  replayGainDb: ["replaygain_track_gain", "REPLAYGAIN_TRACK_GAIN", "replaygain_album_gain"],
  replayGainPeak: ["replaygain_track_peak", "REPLAYGAIN_TRACK_PEAK", "replaygain_album_peak"],
  musicBrainzTrackId: ["musicbrainz_trackid", "MUSICBRAINZ_TRACKID", "MUSICBRAINZ_TRACK_ID"],
  musicBrainzAlbumId: ["musicbrainz_albumid", "MUSICBRAINZ_ALBUMID", "MUSICBRAINZ_ALBUM_ID"],
  artwork: ["artwork", "cover", "cover_art"],
  raw: ["raw"],
};

const LOWERED_FIELD_ALIASES: Readonly<Record<keyof MediaMetadata, readonly string[]>> =
  Object.fromEntries(
    Object.entries(FIELD_ALIASES).map(([k, aliases]) => [
      k,
      aliases.map((alias) => alias.toLowerCase()),
    ]),
  ) as unknown as Readonly<Record<keyof MediaMetadata, readonly string[]>>;

function lowerTagMap(tags: Readonly<Record<string, unknown>>): Map<string, unknown> {
  const lowered = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tags)) {
    lowered.set(key.toLowerCase(), value);
  }
  return lowered;
}

function pickFromLowered(
  lowered: ReadonlyMap<string, unknown>,
  aliases: readonly string[],
): unknown {
  for (const alias of aliases) {
    const value = lowered.get(alias);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function pickStringFromLowered(
  lowered: ReadonlyMap<string, unknown>,
  aliases: readonly string[],
): string | undefined {
  const value = pickFromLowered(lowered, aliases);
  if (typeof value === "string") {
    const cleaned = normaliseText(value);
    return cleaned === "" ? undefined : cleaned;
  }
  if (typeof value === "number") return String(value);
  return undefined;
}

export interface NormaliseMetadataOptions {
  /** Used for the title when no title tag is present. */
  readonly fallbackTitle?: string;
  /** Kept verbatim for the Inspector's "raw tags" view. */
  readonly preserveRaw?: boolean;
}

/**
 * Convert a bag of tags from any source into `MediaMetadata`.
 *
 * Never throws and never returns a title-less result: a file with no tags at
 * all still gets a title derived from its filename, because every UI surface
 * that renders a media item needs something to render.
 */
export function normaliseMetadata(
  tags: Readonly<Record<string, unknown>>,
  options: NormaliseMetadataOptions = {},
): MediaMetadata {
  const lowered = lowerTagMap(tags);
  const track = parseNumberPair(pickFromLowered(lowered, LOWERED_FIELD_ALIASES.trackNumber));
  const disc = parseNumberPair(pickFromLowered(lowered, LOWERED_FIELD_ALIASES.discNumber));

  // Some taggers write the total into a dedicated field instead of `"3/12"`.
  const trackTotal =
    track.total ??
    toPositiveInt(pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.trackTotal) ?? undefined);
  const discTotal =
    disc.total ??
    toPositiveInt(pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.discTotal) ?? undefined);

  const title =
    pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.title) ??
    options.fallbackTitle ??
    UNKNOWN_TITLE;

  const replayGainRaw = pickFromLowered(lowered, LOWERED_FIELD_ALIASES.replayGainDb);

  return {
    title,
    ...optional("album", pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.album)),
    ...optional("artist", pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.artist)),
    ...optional("albumArtist", pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.albumArtist)),
    ...optional("trackNumber", track.number),
    ...optional("trackTotal", trackTotal),
    ...optional("discNumber", disc.number),
    ...optional("discTotal", discTotal),
    ...optional("year", parseYear(pickFromLowered(lowered, LOWERED_FIELD_ALIASES.year))),
    ...optional("genre", pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.genre)),
    ...optional("comment", pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.comment)),
    ...optional("replayGainDb", parseReplayGain(replayGainRaw)),
    ...optional(
      "replayGainPeak",
      parseNumericTag(pickFromLowered(lowered, LOWERED_FIELD_ALIASES.replayGainPeak)),
    ),
    ...optional(
      "musicBrainzTrackId",
      pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.musicBrainzTrackId),
    ),
    ...optional(
      "musicBrainzAlbumId",
      pickStringFromLowered(lowered, LOWERED_FIELD_ALIASES.musicBrainzAlbumId),
    ),
    ...(options.preserveRaw ? { raw: stringifyTags(tags) } : {}),
  };
}

/**
 * ReplayGain gains are conventionally written with a unit, e.g. `"-7.50 dB"`.
 * A bare number is taken at face value; anything unparseable is dropped rather
 * than defaulting to 0, because 0 dB means "no adjustment" and silently
 * applying it to a file that asked for -7.5 dB is a volume surprise.
 */
function parseReplayGain(replayGain: unknown): number | undefined {
  if (typeof replayGain === "number") return Number.isFinite(replayGain) ? replayGain : undefined;
  if (typeof replayGain !== "string") return undefined;
  const match = replayGain.match(/-?\d+(\.\d+)?/);
  if (!match) return undefined;
  const value = Number.parseFloat(match[0]);
  return Number.isFinite(value) ? value : undefined;
}

function stringifyTags(tags: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "object") continue; // artwork and nested structures are not tags
    out[key] = String(value);
  }
  return out;
}

/** Omit a key entirely when the value is absent, rather than writing `undefined`. */
function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): Record<K, V> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

// --- Derived display values ------------------------------------------------

/**
 * `"Artist — Title"`, or whichever half exists.
 * Used by the mini player, the OS media session and the window title.
 */
export function metadataSummary(metadata: MediaMetadata): string {
  // Empty strings count as absent, matching `albumSummary`. A `??` alone would
  // return an empty artist and leave the window title and the OS media session
  // with nothing to show.
  const artist = metadata.artist || undefined;
  const title = metadata.title || undefined;

  if (artist && title) return `${artist} — ${title}`;
  return artist ?? title ?? UNKNOWN_TITLE;
}

/** `"Album · 1999"`, dropping whichever half is missing. */
export function albumSummary(metadata: MediaMetadata): string | undefined {
  const parts = [metadata.album, metadata.year ? String(metadata.year) : undefined].filter(
    (part): part is string => part !== undefined && part !== "",
  );
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** True when there is enough information for Music Mode to be worth showing. */
export function hasRichMetadata(metadata: MediaMetadata): boolean {
  return Boolean(metadata.artist || metadata.album);
}

/**
 * Merge a second metadata source into a first, preferring the first for any
 * field it already has.
 *
 * The order in practice is: tags embedded in the file win, then a sidecar
 * `.nfo`/`.cue`, then the filename-derived fallback. `raw` is deliberately not
 * merged — keeping one source's tag list avoids presenting a chimera in the
 * Inspector.
 */
export function mergeMetadata(
  primary: MediaMetadata,
  secondary: Partial<MediaMetadata>,
): MediaMetadata {
  const merged: Record<string, unknown> = { ...secondary };
  for (const [key, value] of Object.entries(primary)) {
    // A spread would let an explicit `undefined` in `primary` erase a real value
    // from `secondary`; only defined fields win.
    if (value !== undefined) merged[key] = value;
  }
  return merged as unknown as MediaMetadata;
}

/** An empty-but-valid metadata record for a file we know nothing about yet. */
export function emptyMetadata(title: string): MediaMetadata {
  return { title };
}
