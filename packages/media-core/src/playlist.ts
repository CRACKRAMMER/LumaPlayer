/**
 * M3U / M3U8 parsing.
 *
 * The brief calls this out twice, and for different reasons:
 *
 *  - § Playlist: an M3U may contain URLs, local paths or malformed content, and
 *    must be parsed safely with a size limit.
 *  - § Security: a playlist is **untrusted input**. It arrives from a download,
 *    a network share or a URL, and it is a list of *instructions about what to
 *    fetch next*. That makes it the single most attractive input in the app for
 *    getting Luma to load something the user did not ask for.
 *
 * Three rules follow, and they shape every function here:
 *
 *  1. **Nothing throws.** A malformed playlist yields a `Playlist` with
 *     warnings, never an exception, because the caller is a drop handler on a
 *     UI thread where a throw means a dead drop target.
 *  2. **Everything is bounded.** Bytes, line count, entries, line length and
 *     attribute count all have limits, because a hostile file can otherwise
 *     make Luma allocate until the tab dies.
 *  3. **URLs are classified, not trusted.** A location is parsed into a scheme
 *     and only `http:`/`https:` are offered for network fetching. `javascript:`,
 *     `data:` and `file:` are recorded as unsafe and dropped with a warning
 *     rather than silently passed to a fetch.
 *
 * The `.m3u8` extension is genuinely ambiguous — it is both an HLS manifest and
 * a UTF-8 `.m3u` playlist — so this parser reports which one it found rather
 * than letting the extension decide. See `AMBIGUOUS_EXTENSIONS` in
 * `container.ts`.
 */

import { contentId, normaliseText } from "@luma/shared";

/**
 * Largest playlist accepted, in bytes.
 *
 * A real-world IPTV list can run to a few hundred kilobytes; 4 MiB is an order
 * of magnitude beyond the largest legitimate case while keeping the worst-case
 * allocation small enough that a malicious file cannot exhaust memory.
 */
export const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;

/** Largest number of entries kept. Beyond this the tail is dropped with a warning. */
export const MAX_PLAYLIST_ENTRIES = 10_000;

/** Longest single line considered. Longer lines are skipped. */
export const MAX_LINE_LENGTH = 8_192;

/**
 * Longest URI accepted.
 *
 * Well above any real streaming URL (the longest in practice are signed CDN
 * URLs at a few hundred characters) and below the point where a single line can
 * meaningfully bloat memory.
 */
export const MAX_URI_LENGTH = 4_096;

/** Longest title kept, in characters. Titles come from `#EXTINF` and are attacker-controlled. */
export const MAX_TITLE_LENGTH = 512;

/** Largest number of attributes parsed from one `#EXT-X-...` tag. */
export const MAX_TAG_ATTRIBUTES = 64;

/** URL schemes Luma will fetch. Everything else is refused rather than guessed at. */
export const ALLOWED_URL_SCHEMES: readonly string[] = ["http:", "https:"];

/**
 * Schemes seen in the wild in hostile playlists and never legitimate here.
 *
 * `javascript:` is the classic XSS vector if a location is ever placed in an
 * `href` or passed to `location.assign`. `data:` allows a playlist entry to
 * smuggle an entire second document. `file:` on the desktop is an arbitrary
 * local read. They are listed explicitly so the warning message can say which
 * one was refused.
 */
export const BLOCKED_URL_SCHEMES: readonly string[] = [
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
];

export type PlaylistKind = "hls" | "m3u";

export interface PlaylistEntry {
  /** Stable within a parse of the same bytes; used as a React key and a resume key. */
  readonly id: string;
  /** Display title: `#EXTINF` title, else the filename, else the location. */
  readonly title: string;
  /** The location exactly as written, so the Inspector can show what the file said. */
  readonly location: string;
  /** Seconds, from `#EXTINF`. Absent for streams, which have no duration. */
  readonly duration?: number;
  /** `tvg-logo` / `#EXTIMG` artwork, when present. */
  readonly artworkUrl?: string;
  /** `group-title` / `#EXTGRP`, used to group channels in the playlist view. */
  readonly group?: string;
  /** True when the location is an absolute URL rather than a relative path. */
  readonly isUrl: boolean;
  /**
   * True when the entry is a stream rather than a file: an HLS/DASH manifest
   * URL, or `#EXTINF:-1` which is the convention for "no duration".
   */
  readonly isStream: boolean;
  /** Extra `key="value"` attributes from the preceding tag, for the Inspector. */
  readonly attributes?: Readonly<Record<string, string>>;
}

/**
 * A parsed playlist.
 *
 * `warnings` is not decoration: a user whose 4 000-line IPTV list lost three
 * entries to a scheme check needs to be told, or the app looks like it dropped
 * data at random.
 */
export interface Playlist {
  readonly kind: PlaylistKind;
  readonly entries: readonly PlaylistEntry[];
  /** `#PLAYLIST:` title, when the file carries one. */
  readonly title?: string;
  /** True when the parse stopped early because a limit was reached. */
  readonly truncated: boolean;
  /**
   * Set when the input was refused before parsing. Distinct from `truncated`:
   * a truncated playlist is usable, a rejected one is not, and the caller shows
   * a different message for each.
   */
  readonly rejected?: "too-large";
  readonly warnings: readonly string[];
}

/** An HLS master-playlist variant, for the quality selector. */
export interface StreamVariant {
  readonly id: string;
  readonly uri: string;
  readonly bandwidth?: number;
  readonly averageBandwidth?: number;
  readonly width?: number;
  readonly height?: number;
  /** Raw `CODECS` value, e.g. `"avc1.64001f,mp4a.40.2"`. */
  readonly codecs?: string;
  /** `NAME` attribute, when the variant is named. */
  readonly name?: string;
  readonly frameRate?: number;
}

/** An HLS rendition (`#EXT-X-MEDIA`): an alternate audio track or subtitle track. */
export interface MediaRendition {
  readonly id: string;
  readonly type: "audio" | "video" | "subtitles" | "closed-captions";
  readonly groupId?: string;
  readonly name?: string;
  readonly language?: string;
  readonly uri?: string;
  readonly isDefault: boolean;
  readonly isForced: boolean;
  readonly isAutoselect: boolean;
}

export interface PlaylistParseResult {
  readonly playlist: Playlist;
  /** Populated only for HLS master playlists. */
  readonly variants: readonly StreamVariant[];
  readonly renditions: readonly MediaRendition[];
}

export interface ParsePlaylistOptions {
  /**
   * Larger inputs are refused outright rather than truncated, because a
   * truncated playlist is a different playlist and silently playing half of it
   * is worse than saying no.
   */
  readonly maxBytes?: number;
  readonly maxEntries?: number;
  /**
   * Whether local filesystem paths are acceptable entries. True on the desktop,
   * where a playlist sits next to the files it names; false on the web, where
   * there is no filesystem to resolve them against and a `file:` path would be
   * meaningless or dangerous.
   */
  readonly allowLocalPaths?: boolean;
}

/**
 * Parse an M3U/M3U8 document.
 *
 * Never throws. A file that is not a playlist at all returns an empty playlist
 * with a warning, which the caller turns into "This file is not a playlist".
 */
export function parsePlaylist(
  text: string,
  options: ParsePlaylistOptions = {},
): PlaylistParseResult {
  const warnings: string[] = [];
  const maxEntries = options.maxEntries ?? MAX_PLAYLIST_ENTRIES;
  const allowLocalPaths = options.allowLocalPaths ?? true;
  const maxBytes = options.maxBytes ?? MAX_PLAYLIST_BYTES;

  // Size is checked before anything is parsed. The early-out exists because the
  // only exact measurement is a UTF-8 encode of the whole document, and a UTF-16
  // unit is at most 3 bytes: below `maxBytes / 3` characters the input cannot
  // possibly exceed the limit, so the encode is only paid on suspicious input.
  if (text.length > maxBytes / 3 && playlistByteLength(text) > maxBytes) {
    return {
      playlist: {
        kind: "m3u",
        entries: [],
        truncated: false,
        rejected: "too-large",
        warnings: [
          `This playlist is larger than ${formatBytesForMessage(maxBytes)} and was not opened.`,
        ],
      },
      variants: [],
      renditions: [],
    };
  }

  // A UTF-8 BOM before `#EXTM3U` is common from Windows tools and would
  // otherwise make the header check fail on an otherwise valid file.
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const lines = source.split(/\r\n|\n|\r/);
  const entries: PlaylistEntry[] = [];
  const variants: StreamVariant[] = [];
  const renditions: MediaRendition[] = [];

  let playlistTitle: string | undefined;
  let truncated = false;
  let sawHeader = false;
  let isHls = false;

  // Pending state carried from a `#EXT...` tag to the location line that
  // follows it. M3U is a line-oriented format where the tag describes the *next*
  // URI, so this is inherently a small state machine.
  let pending: PendingEntry | undefined;

  for (const rawLine of lines) {
    if (rawLine.length > MAX_LINE_LENGTH) {
      warnings.push(
        `Skipped a ${rawLine.length}-character line; playlists should not contain lines this long.`,
      );
      continue;
    }

    const line = rawLine.trim();
    if (line === "") continue;

    if (line.startsWith("#")) {
      const handled = handleTag(
        line,
        {
          onHeader: () => {
            sawHeader = true;
          },
          onPlaylistTitle: (title) => {
            playlistTitle = title;
          },
          onEntry: (entry) => {
            // Merge, never replace. `#EXTINF` sets the title and duration and a
            // following `#EXTGRP`/`#EXTIMG` adds to the same entry; overwriting
            // here silently drops the title and duration of every grouped entry,
            // which is most of an IPTV list.
            pending = { ...pending, ...entry };
          },
          onVariant: (variant) => {
            // The URI is the next non-tag line, so the variant is held pending
            // rather than pushed; see `#EXT-X-STREAM-INF` in `handleTag`.
            isHls = true;
            pending = { variant };
          },
          onRendition: (rendition) => {
            isHls = true;
            if (renditions.length < MAX_PLAYLIST_ENTRIES) renditions.push(rendition);
          },
          onHlsMarker: () => {
            isHls = true;
          },
        },
        allowLocalPaths,
        warnings,
      );
      if (handled === "malformed") {
        warnings.push(`Ignored a malformed tag: ${truncateForMessage(line)}`);
      }
      continue;
    }

    // A bare location line. It belongs either to the pending variant or to the
    // pending entry, and a variant takes precedence because that is what
    // `#EXT-X-STREAM-INF` means.
    if (pending?.variant) {
      const variant = pending.variant;
      const resolved = resolveLocation(line, allowLocalPaths, warnings);
      if (resolved && variants.length < MAX_PLAYLIST_ENTRIES) {
        variants.push({
          ...variant,
          uri: resolved.location,
          id: contentId(`variant:${variants.length}:${resolved.location}`),
        });
      }
      pending = undefined;
      continue;
    }

    if (entries.length >= maxEntries) {
      truncated = true;
      // Nothing further can be added, but the loop still has to drain so the
      // HLS markers below are seen; the cheap line filter above keeps this fast.
      continue;
    }

    const resolved = resolveLocation(line, allowLocalPaths, warnings);
    if (!resolved) {
      pending = undefined;
      continue;
    }

    const entry = buildEntry(resolved.location, resolved.isUrl, pending);
    entries.push(entry);
    pending = undefined;
  }

  if (!sawHeader) {
    // Some tools omit `#EXTM3U`. The file is still usable if it produced
    // entries, so this is a warning rather than a failure.
    warnings.push("This file does not start with #EXTM3U; it may not be a valid playlist.");
  }

  // A truncated list is worth one warning rather than one per dropped entry.
  if (truncated) {
    warnings.push(`This playlist has more than ${maxEntries} entries; the rest were ignored.`);
  }

  return {
    playlist: {
      kind: isHls ? "hls" : "m3u",
      entries,
      ...(playlistTitle === undefined ? {} : { title: playlistTitle }),
      truncated,
      warnings,
    },
    variants,
    renditions,
  };
}

interface PendingEntry {
  readonly title?: string;
  readonly duration?: number;
  readonly artworkUrl?: string;
  readonly group?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  /** Set when the pending tag was `#EXT-X-STREAM-INF`; the next line is a variant URI. */
  readonly variant?: Omit<StreamVariant, "id" | "uri">;
}

interface TagHandlers {
  onHeader(): void;
  onPlaylistTitle(title: string): void;
  onEntry(entry: PendingEntry): void;
  onVariant(variant: Omit<StreamVariant, "id" | "uri">): void;
  onRendition(rendition: MediaRendition): void;
  onHlsMarker(): void;
}

/** Returns `"malformed"` when a tag was recognised but unusable. */
function handleTag(
  line: string,
  handlers: TagHandlers,
  allowLocalPaths: boolean,
  warnings: string[],
): "ok" | "malformed" | "ignored" {
  const upper = line.toUpperCase();

  if (upper === "#EXTM3U") {
    handlers.onHeader();
    return "ok";
  }

  if (upper.startsWith("#PLAYLIST:")) {
    handlers.onPlaylistTitle(cleanTitle(line.slice("#PLAYLIST:".length)));
    return "ok";
  }

  if (upper.startsWith("#EXTINF:")) {
    // `#EXTINF:<duration>,<title>` — the duration may be negative (-1 for a
    // live stream) and the comma is optional.
    const rest = line.slice("#EXTINF:".length);
    const comma = rest.indexOf(",");
    const durationText = (comma === -1 ? rest : rest.slice(0, comma)).trim();
    const title = comma === -1 ? "" : rest.slice(comma + 1);

    const parsed = Number.parseFloat(durationText);
    const duration = Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;

    handlers.onEntry({
      ...(title.trim() === "" ? {} : { title: cleanTitle(title) }),
      ...(duration === undefined ? {} : { duration }),
    });
    return "ok";
  }

  // Extended M3U attributes that carry artwork and grouping. These are not part
  // of any specification but are near-universal in IPTV lists, and dropping them
  // would lose the logos the playlist view renders.
  if (upper.startsWith("#EXTGRP:")) {
    handlers.onEntry({ group: cleanTitle(line.slice("#EXTGRP:".length)) });
    return "ok";
  }

  if (upper.startsWith("#EXTIMG:")) {
    const location = resolveArtworkUrl(line.slice("#EXTIMG:".length));
    if (location !== undefined) {
      handlers.onEntry({ artworkUrl: location });
    } else {
      warnings.push("Ignored an #EXTIMG tag with an unsafe or invalid artwork URL.");
    }
    return "ok";
  }

  if (upper.startsWith("#EXT-X-STREAM-INF:")) {
    const attributes = parseAttributes(line.slice("#EXT-X-STREAM-INF:".length));
    if (!attributes) return "malformed";

    const bandwidth = toInt(attributes["BANDWIDTH"]);
    const averageBandwidth = toInt(attributes["AVERAGE-BANDWIDTH"]);
    const resolution = parseResolution(attributes["RESOLUTION"]);
    const frameRate = toFloat(attributes["FRAME-RATE"]);
    const codecs = attributes["CODECS"];
    const name = attributes["NAME"];

    handlers.onVariant({
      ...(bandwidth === undefined ? {} : { bandwidth }),
      ...(averageBandwidth === undefined ? {} : { averageBandwidth }),
      ...(resolution === undefined ? {} : { width: resolution.width, height: resolution.height }),
      ...(frameRate === undefined ? {} : { frameRate }),
      ...(codecs === undefined ? {} : { codecs: codecs.slice(0, MAX_TITLE_LENGTH) }),
      ...(name === undefined ? {} : { name: cleanTitle(name) }),
    });
    return "ok";
  }

  if (upper.startsWith("#EXT-X-MEDIA:")) {
    const attributes = parseAttributes(line.slice("#EXT-X-MEDIA:".length));
    if (!attributes) return "malformed";

    const type = (attributes["TYPE"] ?? "").toLowerCase();
    const renditionType =
      type === "audio" || type === "video" || type === "subtitles" || type === "closed-captions"
        ? type
        : undefined;
    if (!renditionType) return "malformed";

    let renditionUri: string | undefined;
    if (attributes["URI"] !== undefined) {
      const resolvedUri = resolveLocation(attributes["URI"], allowLocalPaths, warnings);
      if (!resolvedUri) return "ok";
      renditionUri = resolvedUri.location;
    }

    handlers.onRendition({
      id: contentId(
        `rendition:${attributes["GROUP-ID"] ?? ""}:${attributes["NAME"] ?? ""}:${attributes["LANGUAGE"] ?? ""}`,
      ),
      type: renditionType,
      ...(attributes["GROUP-ID"] === undefined ? {} : { groupId: attributes["GROUP-ID"] }),
      ...(attributes["NAME"] === undefined ? {} : { name: cleanTitle(attributes["NAME"]) }),
      ...(attributes["LANGUAGE"] === undefined
        ? {}
        : { language: attributes["LANGUAGE"].toLowerCase() }),
      ...(renditionUri === undefined ? {} : { uri: renditionUri }),
      isDefault: attributes["DEFAULT"]?.toUpperCase() === "YES",
      isForced: attributes["FORCED"]?.toUpperCase() === "YES",
      isAutoselect: attributes["AUTOSELECT"]?.toUpperCase() === "YES",
    });
    return "ok";
  }

  // Any other `#EXT-X-` tag means this is an HLS document, which is what makes
  // `.m3u8` unambiguous even when there is no master playlist to read.
  if (upper.startsWith("#EXT-X-")) {
    handlers.onHlsMarker();
    return "ignored";
  }

  // Every other `#` line is a comment, by definition of the format.
  return "ignored";
}

function buildEntry(
  location: string,
  isUrl: boolean,
  pending: PendingEntry | undefined,
): PlaylistEntry {
  const title = pending?.title ?? titleFromLocation(location);

  // `#EXTINF:-1` is the universal marker for "this is a stream with no
  // duration". The parser records an absent duration for a negative value, so
  // an absent duration on an entry that had a tag is the stream signal.
  const isStream = pending !== undefined && pending.duration === undefined;

  return {
    id: contentId(`entry:${location}`),
    title,
    location,
    ...(pending?.duration === undefined ? {} : { duration: pending.duration }),
    ...(pending?.artworkUrl === undefined ? {} : { artworkUrl: pending.artworkUrl }),
    ...(pending?.group === undefined ? {} : { group: pending.group }),
    isUrl,
    isStream,
    ...(pending?.attributes === undefined ? {} : { attributes: pending.attributes }),
  };
}

export interface ResolvedLocation {
  readonly location: string;
  readonly isUrl: boolean;
}

/**
 * Decide whether a location line is usable, and report it if not.
 *
 * This is the security boundary of the module. A location that is an absolute
 * URL must use an allowed scheme; a location that is not is treated as a path
 * and is only accepted when the caller says local paths make sense.
 */
export function resolveLocation(
  raw: string,
  allowLocalPaths: boolean,
  warnings: string[],
): ResolvedLocation | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;

  if (trimmed.length > MAX_URI_LENGTH) {
    warnings.push("Skipped an entry with an implausibly long location.");
    return undefined;
  }

  // Control characters in a location are never legitimate and are a common way
  // to smuggle a second instruction past a naive parser. Written as escapes so
  // the pattern is legible and survives an editor round trip.
  //
  // `no-control-regex` is disabled on purpose here: matching control characters
  // is the entire point of this check, not an accident of it.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    warnings.push("Skipped an entry containing control characters.");
    return undefined;
  }

  const scheme = schemeOf(trimmed);

  if (scheme !== undefined) {
    if (BLOCKED_URL_SCHEMES.includes(scheme)) {
      warnings.push(`Skipped an entry using the ${scheme} scheme, which Luma does not open.`);
      return undefined;
    }
    if (!ALLOWED_URL_SCHEMES.includes(scheme)) {
      warnings.push(`Skipped an entry using an unsupported URL scheme (${scheme}).`);
      return undefined;
    }
    return { location: trimmed, isUrl: true };
  }

  if (!allowLocalPaths) {
    warnings.push(
      "Skipped a local file entry; this playlist can only be used where local files are available.",
    );
    return undefined;
  }

  return { location: trimmed, isUrl: false };
}

/**
 * The URL scheme of a location, lowercased and including the colon.
 *
 * The pattern is deliberately narrow: a scheme is `[a-z][a-z0-9+.-]*:` at the
 * *start* of the string. Without the `^` anchor and the leading-letter rule, the
 * `C:` in a Windows path would be read as a scheme named `c`.
 */
export function schemeOf(location: string): string | undefined {
  const match = location.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (!match?.[1]) return undefined;

  // A single letter is a Windows drive letter, not a scheme.
  if (match[1].length === 1) return undefined;

  return `${match[1].toLowerCase()}:`;
}

/**
 * Whether a relative path escapes its playlist's directory.
 *
 * Reported rather than refused: `../movies/film.mkv` is a completely normal
 * thing to write in a playlist that lives in a subfolder, so the *resolver*
 * (which knows the playlist's real directory and the allowed roots) makes the
 * final call. This exists so that resolver has one place to ask.
 */
export function hasPathTraversal(location: string): boolean {
  const normalised = location.replace(/\\/g, "/");
  const segments = normalised.split("/");
  let depth = 0;

  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      depth -= 1;
      if (depth < 0) return true;
    } else {
      depth += 1;
    }
  }
  return false;
}

// --- Attribute parsing -----------------------------------------------------

/**
 * Parse an HLS attribute list: `BANDWIDTH=1234,CODECS="avc1,mp4a",NAME=Low`.
 *
 * Quoted values may contain the delimiter, which is the entire reason this is
 * not `value.split(",")`. Commas inside quotes appear in `CODECS` on every
 * master playlist in existence.
 *
 * Returns `undefined` for input that cannot be parsed at all, so the caller can
 * warn rather than silently producing a variant with no bandwidth.
 */
export function parseAttributes(input: string): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  let index = 0;
  let count = 0;

  while (index < input.length) {
    if (count >= MAX_TAG_ATTRIBUTES) return attributes;

    // Skip leading separators and whitespace.
    while (index < input.length && (input[index] === "," || input[index] === " ")) index += 1;
    if (index >= input.length) break;

    const equals = input.indexOf("=", index);
    if (equals === -1) return undefined;

    const key = input.slice(index, equals).trim().toUpperCase();
    if (key === "") return undefined;

    index = equals + 1;
    let value: string;

    if (input[index] === '"') {
      const closing = input.indexOf('"', index + 1);
      if (closing === -1) return undefined;
      value = input.slice(index + 1, closing);
      index = closing + 1;
    } else {
      const comma = input.indexOf(",", index);
      value = comma === -1 ? input.slice(index) : input.slice(index, comma);
      index = comma === -1 ? input.length : comma;
    }

    // Trimmed to match the key handling above: `NAME = Hi ` should not yield
    // a name with a leading space.
    attributes[key] = value.trim().slice(0, MAX_TITLE_LENGTH);
    count += 1;
  }

  return attributes;
}

function parseResolution(value: string | undefined): { width: number; height: number } | undefined {
  if (!value) return undefined;
  const match = value.match(/^(\d{2,5})x(\d{2,5})$/);
  if (!match?.[1] || !match[2]) return undefined;
  const width = Number.parseInt(match[1], 10);
  const height = Number.parseInt(match[2], 10);
  if (width <= 0 || height <= 0) return undefined;
  return { width, height };
}

function toInt(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function toFloat(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Validate `#EXTIMG` artwork URLs: only clean http/https URLs without credentials. */
function resolveArtworkUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > MAX_URI_LENGTH) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return undefined;
  const scheme = schemeOf(trimmed);
  if (scheme === undefined || !ALLOWED_URL_SCHEMES.includes(scheme)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_URL_SCHEMES.includes(parsed.protocol)) return undefined;
    if (parsed.username !== "" || parsed.password !== "" || parsed.hostname === "") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/** Strip formatting/control characters and bound the length of an attacker-supplied title. */
function cleanTitle(value: string): string {
  // eslint-disable-next-line no-control-regex
  return normaliseText(value.replace(/[\r\n\u0000-\u001F\u007F]+/g, " ")).slice(0, MAX_TITLE_LENGTH);
}

function titleFromLocation(location: string): string {
  // Strip the query and hash first: a signed URL's basename is otherwise a wall
  // of parameters rather than a filename.
  const withoutQuery = location.split(/[?#]/)[0] ?? location;
  const segments = withoutQuery.split(/[/\\]/);
  const last = segments[segments.length - 1] ?? "";
  return last === "" ? location.slice(0, MAX_TITLE_LENGTH) : last.slice(0, MAX_TITLE_LENGTH);
}

function formatBytesForMessage(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function truncateForMessage(line: string): string {
  return line.length <= 80 ? line : `${line.slice(0, 77)}...`;
}

// --- Queries ---------------------------------------------------------------

/** Entries that point at a stream rather than a file, in file order. */
export function streamEntries(playlist: Playlist): readonly PlaylistEntry[] {
  return playlist.entries.filter((entry) => entry.isStream);
}

/** Entries grouped by their `group-title`, preserving first-seen order. */
export function groupEntries(
  playlist: Playlist,
): readonly { group: string; entries: readonly PlaylistEntry[] }[] {
  const groups = new Map<string, PlaylistEntry[]>();
  for (const entry of playlist.entries) {
    const key = entry.group ?? "";
    const bucket = groups.get(key);
    if (bucket) bucket.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.entries()].map(([group, entries]) => ({ group, entries }));
}

/** Total duration of the file entries, ignoring streams which have none. */
export function playlistDuration(playlist: Playlist): number {
  return playlist.entries.reduce((sum, entry) => sum + (entry.duration ?? 0), 0);
}

/**
 * Serialise back to M3U.
 *
 * Only used for exporting a user-built playlist. Entries that came from a
 * hostile file are not re-emitted blindly: titles are re-cleaned and locations
 * re-validated, so a round trip through Luma cannot launder a blocked scheme
 * into a file the user then opens elsewhere.
 */
export function serialisePlaylist(playlist: Playlist, options: ParsePlaylistOptions = {}): string {
  const allowLocalPaths = options.allowLocalPaths ?? true;
  const lines = ["#EXTM3U"];
  if (playlist.title) lines.push(`#PLAYLIST:${cleanTitle(playlist.title)}`);

  for (const entry of playlist.entries) {
    const warnings: string[] = [];
    const resolved = resolveLocation(entry.location, allowLocalPaths, warnings);
    if (!resolved) continue;

    const duration = entry.duration ?? -1;
    lines.push(`#EXTINF:${duration},${cleanTitle(entry.title)}`);
    if (entry.group) lines.push(`#EXTGRP:${cleanTitle(entry.group)}`);
    if (entry.artworkUrl) {
      const safeArtwork = resolveArtworkUrl(entry.artworkUrl);
      if (safeArtwork) lines.push(`#EXTIMG:${safeArtwork}`);
    }
    lines.push(resolved.location);
  }

  return `${lines.join("\n")}\n`;
}

/** The byte length of a playlist document, for the size check callers must do first. */
export function playlistByteLength(text: string): number {
  // TextEncoder is present in every target runtime (browsers, Node, Tauri's
  // WebView) and is the only correct way to size UTF-8 without a dependency.
  return new TextEncoder().encode(text).byteLength;
}
