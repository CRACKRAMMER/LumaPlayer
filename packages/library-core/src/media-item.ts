/**
 * The library item: what the library knows about one piece of media.
 *
 * ## Identity is the whole design
 *
 * The failure this file exists to prevent is a library that grows a second row
 * every time it is scanned. Three things would cause that, and each is handled
 * here rather than left to the callers:
 *
 *  1. **An allocated id.** A counter or a UUID makes a re-scan of the same
 *     folder insert duplicates by construction. The item id is therefore
 *     `mediaIdentity(source)` — the content-derived key media-core already
 *     computes for resume, history and caching — so re-scanning a folder
 *     produces the *same* id and becomes an update. There is deliberately no
 *     second identity scheme: one key space means a library row, a resume
 *     position and a history entry can never disagree about what a file is.
 *
 *  2. **Two spellings of one path.** `/home/ana/Videos/./a.mkv`,
 *     `/home/ana/Videos/a.mkv`, `file:///home/ana/Videos/a.mkv` and
 *     `/home/ana/Videos/sub/../a.mkv` are one file. Since the id is derived from
 *     the path, the *source must be built from a canonical path* — so this module
 *     owns the one constructor the library uses (`librarySourceFromLocation`) and
 *     the canonicalisation behind it.
 *     Canonicalisation is **lexical**: it never touches the filesystem. Resolving
 *     symlinks (`realpath`) would also merge the two names a user deliberately
 *     created for one file, which is a worse surprise than a duplicate row.
 *     For the same reason a leading `~` is left alone rather than expanded: the
 *     home directory is a fact about *this* machine and *this* user, and a `~`
 *     path out of a synced playlist must not be silently resolved into whichever
 *     account happens to open it. The platform layer expands it (or asks the OS
 *     for the real path) *before* handing a location to this module, which is the
 *     only place where that question can be answered correctly.
 *
 *  3. **Case.** Lowercasing a path would merge two genuinely different files on
 *     a case-sensitive filesystem, which is data loss. It is opt-in per
 *     library folder (`caseInsensitive`), because only the platform layer knows
 *     what the volume actually is.
 *
 * ## What is *not* storable
 *
 * `blob`, `handle` and `memory` sources are session-bound: a `Blob` cannot be
 * written to SQLite, and a `File` from a picker is gone after a reload. They get
 * history entries — the user did play them — but never library rows, because a
 * row that cannot be reopened is a broken row. `canonicalLocation` returning
 * `undefined` is that decision, and `isLibrarySource` is how callers ask before
 * they try.
 */

import {
  type MediaSource,
  type FilePathSource,
  type UrlSource,
  type ProbeResult,
  containerFromPath,
  isAudioOnly,
  mediaIdentity,
  mediaKindFromPath,
  primaryVideoTrack,
  resolveTarget,
  schemeOf,
  filePathSource,
  urlSource,
} from "@luma/media-core";
import type { ContainerFormat, MediaKind } from "@luma/media-core";
import type { MediaMetadata } from "@luma/media-core";
import type { Clock } from "./clock";

/**
 * The two source variants the library can store and reopen in a later session.
 *
 * A `FileHandleSource` is deliberately excluded even though IndexedDB can clone
 * a handle: it is not persistable on the desktop, so admitting it would make the
 * storage contract depend on which platform is running. Handles reach the
 * library as history, not as rows.
 */
export type LibrarySource = FilePathSource | UrlSource;

/** Kinds a *library row* can be. Playlists and subtitle files are not items. */
export type LibraryItemKind = Extract<MediaKind, "video" | "audio" | "image">;

/**
 * A summary of a probe, small enough to keep in the item row.
 *
 * The full `MediaTracks` and `MediaInfo` are what the Inspector needs and are
 * re-derived from a probe on demand; a library of 50 000 files cannot carry
 * every track of every file in memory while the grid scrolls. What is kept is
 * what a grid cell or a filter needs — counts, duration, resolution — plus the
 * scan fingerprint (`size` + `modifiedAt` + `probedAt`) that decides whether a
 * file needs probing again at all.
 */
export interface MediaFacts {
  /** Normalised container. The raw probe string stays on the `ProbeResult`. */
  readonly container?: ContainerFormat;
  /** Seconds. Absent for a live stream, which is what makes it live. */
  readonly duration?: number;
  readonly size?: number;
  /** Last modification time of the *file*, ms since epoch. */
  readonly modifiedAt?: number;
  /** When Luma probed it, ms since epoch. Part of the "changed?" decision. */
  readonly probedAt: number;
  readonly videoTrackCount: number;
  readonly audioTrackCount: number;
  readonly subtitleTrackCount: number;
  readonly chapterCount: number;
  readonly width?: number;
  readonly height?: number;
  readonly bitrate?: number;
  /** Embedded cover art or an attached picture. Drives the grid placeholder. */
  readonly hasArtwork: boolean;
}

export interface LibraryItem {
  /**
   * Stable library id. Equal to `mediaId` — see the header. Both fields exist so
   * that call sites read naturally (`item.id` in an item list, `progress.mediaId`
   * against a progress row) while there is still exactly one key.
   */
  readonly id: string;
  /** `mediaIdentity(source)` from media-core: the content-derived key. */
  readonly mediaId: string;
  readonly source: LibrarySource;
  readonly kind: LibraryItemKind;
  readonly metadata: MediaMetadata;
  readonly facts: MediaFacts;
  readonly addedAt: number;
  /**
   * Bumped only when something about the file actually changed. A scan that
   * finds nothing new must not touch it, or "recently updated" views and any
   * future sync would see churn on every scan of an untouched folder.
   */
  readonly updatedAt: number;
  readonly favourite: boolean;
  /** The scanned folder this item belongs to, when it came from one. */
  readonly folderId?: string;
  /**
   * Set when a scan could not find the file. The row is *not* deleted: progress,
   * favourites and playlist entries point at it, and a library on an unmounted
   * drive must not evaporate. A later scan that sees the file again clears it.
   */
  readonly missingAt?: number;
}

/** What a probe hands the library, before timestamps or identity are applied. */
export interface LibraryItemDraft {
  readonly source: LibrarySource;
  readonly metadata: MediaMetadata;
  readonly facts: MediaFacts;
  readonly kind?: LibraryItemKind;
  readonly folderId?: string;
}

export interface LibrarySourceInit {
  readonly origin: FilePathSource["origin"];
  readonly displayName?: string;
  readonly size?: number;
  readonly modifiedAt?: number;
  readonly mimeType?: string;
  readonly libraryId?: string;
  /** Only for a library whose volume is known not to distinguish case. */
  readonly caseInsensitive?: boolean;
}

// --- Canonicalisation ------------------------------------------------------

/**
 * Canonicalise a filesystem path for use as an identity.
 *
 * Handles the spellings that actually collide in practice: mixed separators
 * (a playlist written on Windows), `.`/`..` segments, a `file://` URL form, a
 * trailing separator, and the drive-letter case. A leading `~` is *not* expanded
 * — see the header. Two forms that survive:
 *
 *  - A UNC path keeps its leading `//`. Collapsing it to `/` would make
 *    `//server/share/a.mkv` (a network share) identical to `/server/share/a.mkv`
 *    (a local directory), which are different files on Windows.
 *  - Case is preserved unless the caller opts in, because on Linux `A.mkv` and
 *    `a.mkv` are two files and merging them is unrecoverable data loss.
 */
export function canonicalFilePath(
  path: string,
  options: { caseInsensitive?: boolean } = {},
): string {
  const trimmed = path.trim();
  if (trimmed === "") return "";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return "";

  const raw = (pathFromFileUrl(trimmed) ?? trimmed).replace(/\\/g, "/");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(raw)) return "";

  const unc = raw.startsWith("//");
  const driveMatch = !unc ? /^([a-zA-Z]:)(?:\/|$)/.exec(raw) : null;
  const absolute = unc || raw.startsWith("/") || driveMatch !== null;

  const segments = raw.split("/");
  const collapsed: string[] = [];

  if (unc) {
    // Pin UNC `//server/share` so `..` segments can never escape the share root.
    const nonEmpty = segments.filter((s) => s !== "");
    const server = nonEmpty[0];
    const share = nonEmpty[1];
    if (!server || !share || server === "." || server === ".." || share === "." || share === "..") {
      return "";
    }
    collapsed.push(server, share);
    const minDepth = 2;
    for (const segment of nonEmpty.slice(2)) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") {
        if (collapsed.length > minDepth) collapsed.pop();
        continue;
      }
      collapsed.push(segment);
    }
  } else if (driveMatch !== null) {
    // Pin Windows drive letter (`C:`) so `C:/../Windows` stays `C:/Windows`.
    collapsed.push(driveMatch[1]!.toUpperCase());
    const minDepth = 1;
    for (const segment of raw.slice(2).split("/")) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") {
        if (collapsed.length > minDepth) collapsed.pop();
        continue;
      }
      collapsed.push(segment);
    }
  } else {
    for (const segment of segments) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") {
        const last = collapsed[collapsed.length - 1];
        if (last !== undefined && last !== "..") {
          collapsed.pop();
          continue;
        }
        // Above the root there is nothing to pop: `/../a` is `/a`.
        if (absolute) continue;
        collapsed.push("..");
        continue;
      }
      collapsed.push(segment);
    }
  }

  const body = collapsed.join("/");
  let result = unc ? `//${body}` : driveMatch !== null ? (collapsed.length === 1 ? `${body}/` : body) : absolute ? `/${body}` : body;

  if (options.caseInsensitive) result = result.toLowerCase();
  if (result.length > 1 && result.endsWith("/") && !/^[a-zA-Z]:\/$/.test(result)) {
    result = result.slice(0, -1);
  }
  return result;
}

/**
 * Canonicalise a URL to the form that identifies the resource.
 *
 * The `URL` parser does most of it: it lowercases the scheme and host, drops a
 * default port, and resolves `.`/`..` in the path. The fragment is dropped
 * because it never reaches the server — `a.mkv#t=30` and `a.mkv` are the same
 * bytes, and the `#t=` form is what a shared link often looks like.
 *
 * The *query string is kept*. It selects the resource on every CDN that
 * negotiates format or signs the request, so stripping it would merge two
 * genuinely different streams. The cost is that a re-signed URL for the same
 * video is a second row; that is the safer of the two errors, and the visible
 * symptom (a duplicate) is one the user can act on.
 */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.hash = "";
    return parsed.toString();
  } catch {
    // Not parseable as a URL. Keeping it verbatim is what lets the caller
    // report it rather than silently dropping the entry.
    return url.trim();
  }
}

/** The location that identifies a source, or `undefined` when it has none. */
export function canonicalLocation(source: MediaSource): string | undefined {
  const resolved = resolveTarget(source);
  switch (resolved.kind) {
    case "file":
      return canonicalFilePath(resolved.path);
    case "url":
      return canonicalUrl(resolved.url);
    // A blob, a live file handle and a synthesised buffer have no identity that
    // survives the session, so they cannot key a row.
    case "blob":
    case "handle":
    case "memory":
      return undefined;
  }
}

/** Whether a source can be stored in the library and reopened later. */
export function isLibrarySource(source: MediaSource): source is LibrarySource {
  const resolved = resolveTarget(source);
  return resolved.kind === "file" || resolved.kind === "url";
}

/**
 * Build the library's source for a location.
 *
 * This is the only constructor the library uses. Everything downstream — the
 * item id, the scan diff, the history key, the cache key — assumes the path it
 * receives has already been through here, which is why it returns `undefined`
 * rather than throwing for a location Luma cannot store: the caller is a drop
 * handler or a scan loop, and both want to skip a row, not crash.
 */
export function librarySourceFromLocation(
  location: string,
  init: LibrarySourceInit,
): LibrarySource | undefined {
  const trimmed = location.trim();
  if (trimmed === "") return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return undefined;

  const scheme = schemeOf(trimmed);
  if (scheme !== undefined && scheme !== "file:" && scheme !== "http:" && scheme !== "https:") {
    // media-core refuses these too; refusing here keeps the failure at the
    // library boundary instead of inside a constructor the caller cannot catch.
    return undefined;
  }

  if (scheme === "http:" || scheme === "https:") {
    try {
      return urlSource(canonicalUrl(trimmed), init);
    } catch {
      return undefined;
    }
  }

  const path = canonicalFilePath(trimmed, { caseInsensitive: init.caseInsensitive ?? false });
  if (path === "") return undefined;
  return filePathSource(path, init);
}

/** `file://` URL to a filesystem path, `undefined` when it is not one. */
function pathFromFileUrl(value: string): string | undefined {
  if (!/^file:/i.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    const path = safeDecode(parsed.pathname);
    // `file://server/share/a.mkv` is a UNC path, not a path with a hostname.
    if (parsed.hostname !== "" && parsed.hostname !== "localhost") {
      return `//${parsed.hostname}${path}`;
    }
    // `file:///C:/x` parses to `/C:/x`; the leading slash belongs to the URL
    // form, not to the Windows path.
    return /^\/[a-zA-Z]:/.test(path) ? path.slice(1) : path;
  } catch {
    return undefined;
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A stray `%` in a filename is not a reason to lose the whole entry.
    return value;
  }
}

// --- Construction ----------------------------------------------------------

/** Identity of the library row a source belongs to. */
export function libraryItemIdFor(source: MediaSource): string {
  return mediaIdentity(source);
}

/**
 * The item a probe produces.
 *
 * `addedAt` and `updatedAt` are both "now": an item that has just been added has
 * also, trivially, just been updated, and setting only one of them leaves a
 * row that sorts as if it were from 1970.
 */
export function createLibraryItem(draft: LibraryItemDraft, clock: Clock): LibraryItem {
  const id = libraryItemIdFor(draft.source);
  const now = clock();
  return {
    id,
    mediaId: id,
    source: draft.source,
    kind: draft.kind ?? kindFromDraft(draft),
    metadata: draft.metadata,
    facts: draft.facts,
    addedAt: now,
    updatedAt: now,
    favourite: false,
    ...(draft.folderId === undefined ? {} : { folderId: draft.folderId }),
  };
}

/**
 * Fold a fresh probe into an existing row.
 *
 * Returns the *same object* when the probe found nothing new. That is not a
 * micro-optimisation: the scanner uses referential equality to decide whether a
 * write is needed at all, so an unchanged file costs no transaction, and
 * `updatedAt` cannot drift on repeated scans of an untouched folder.
 *
 * What is preserved rather than overwritten is the user's data: `addedAt` (when
 * they added it), `favourite`, and `folderId` when the new draft does not name a
 * folder. What is taken from the probe is everything the file itself decides.
 */
export function mergeScannedItem(
  existing: LibraryItem,
  draft: LibraryItemDraft,
  clock: Clock,
): LibraryItem {
  const metadata = draft.metadata;
  const facts = draft.facts;

  const unchanged =
    existing.missingAt === undefined &&
    factsEqual(existing.facts, facts) &&
    metadataEqual(existing.metadata, metadata) &&
    existing.kind === (draft.kind ?? kindFromDraft(draft));

  if (unchanged) return existing;

  return {
    ...existing,
    metadata,
    facts,
    kind: draft.kind ?? kindFromDraft(draft),
    updatedAt: clock(),
    // A scan that found the file clears the missing mark by definition.
    ...(existing.missingAt === undefined ? {} : { missingAt: undefined }),
    ...(draft.folderId === undefined ? {} : { folderId: draft.folderId }),
  };
}

/** Mark an item as no longer present on disk, without discarding anything. */
export function markItemMissing(item: LibraryItem, clock: Clock): LibraryItem {
  if (item.missingAt !== undefined) return item;
  return { ...item, missingAt: clock(), updatedAt: clock() };
}

/** Clear the missing mark after a scan saw the file again. */
export function markItemPresent(item: LibraryItem, clock: Clock): LibraryItem {
  if (item.missingAt === undefined) return item;
  return { ...item, missingAt: undefined, updatedAt: clock() };
}

export function isMissing(item: LibraryItem): boolean {
  return item.missingAt !== undefined;
}

/**
 * Apply a favourite toggle.
 *
 * A toggle that does not change the flag returns the same object rather than a
 * copy: the Favourites grid re-renders on item identity, and a no-op write that
 * allocates would make every row in the list look new. `updatedAt` moves only
 * when the flag actually changed, so "recently updated" does not fill up with
 * items the user merely clicked twice.
 */
export function mergeFavourite(item: LibraryItem, favourite: boolean, at: number): LibraryItem {
  if (item.favourite === favourite) return item;
  return { ...item, favourite, updatedAt: at };
}

/** Title to render for an item, never empty — `normaliseMetadata` guarantees it. */
export function itemTitle(item: LibraryItem): string {
  return item.metadata.title;
}

/**
 * Whether two facts describe the same probe of the same bytes.
 *
 * `probedAt` is excluded on purpose: it changes on every probe, and comparing it
 * would make every re-probe look like a change, which is exactly the churn the
 * caller is trying to avoid.
 */
export function factsEqual(a: MediaFacts, b: MediaFacts): boolean {
  return (
    a.container === b.container &&
    a.duration === b.duration &&
    a.size === b.size &&
    a.modifiedAt === b.modifiedAt &&
    a.videoTrackCount === b.videoTrackCount &&
    a.audioTrackCount === b.audioTrackCount &&
    a.subtitleTrackCount === b.subtitleTrackCount &&
    a.chapterCount === b.chapterCount &&
    a.width === b.width &&
    a.height === b.height &&
    a.bitrate === b.bitrate &&
    a.hasArtwork === b.hasArtwork
  );
}

/** Compare the metadata fields the library renders and searches on. */
function metadataEqual(a: MediaMetadata, b: MediaMetadata): boolean {
  return (
    a.title === b.title &&
    a.album === b.album &&
    a.artist === b.artist &&
    a.albumArtist === b.albumArtist &&
    a.trackNumber === b.trackNumber &&
    a.trackTotal === b.trackTotal &&
    a.discNumber === b.discNumber &&
    a.discTotal === b.discTotal &&
    a.year === b.year &&
    a.genre === b.genre &&
    a.comment === b.comment
  );
}

function kindFromDraft(draft: LibraryItemDraft): LibraryItemKind {
  // The extension is checked first because it is the only thing that can tell an
  // image from a video: an image has no streams at all, so a track-based test
  // classifies a JPEG as a video.
  const byName = mediaKindFromPath(draft.source.displayName);
  if (byName === "image" || byName === "audio" || byName === "video") return byName;
  return draft.facts.audioTrackCount > 0 && draft.facts.videoTrackCount === 0 ? "audio" : "video";
}

// --- From a probe ----------------------------------------------------------

/**
 * Summarise a probe for storage.
 *
 * `size` and `modifiedAt` come from the file, not the probe: they are the scan
 * fingerprint, and a probe that could not read a size must not erase the one the
 * scan recorded — that would make the *next* scan re-probe the file forever.
 * `undefined` therefore means "keep whatever was there", which is why the
 * scanner passes the item's previous facts when it has them.
 */
export function factsFromProbe(
  result: ProbeResult,
  clock: Clock,
  previous?: MediaFacts,
): MediaFacts {
  const video = primaryVideoTrack(result.tracks);
  const file = result.info.file;

  return {
    container: containerFromPath(file.filename),
    ...optional("duration", file.duration),
    ...optional("size", file.size ?? previous?.size),
    ...optional("modifiedAt", file.modifiedAt ?? previous?.modifiedAt),
    probedAt: clock(),
    videoTrackCount: result.tracks.video.filter((track) => track.isAttachedPicture !== true).length,
    audioTrackCount: result.tracks.audio.length,
    subtitleTrackCount: result.tracks.subtitle.length,
    chapterCount: result.tracks.chapters.length,
    ...optional("width", video?.width),
    ...optional("height", video?.height),
    ...optional("bitrate", file.bitrate),
    hasArtwork:
      result.info.metadata.artwork !== undefined ||
      result.tracks.video.some((track) => track.isAttachedPicture === true),
  };
}

/** Whether a probe's streams are audio-only, for callers that need the raw test. */
export function isProbeAudioOnly(result: ProbeResult): boolean {
  return isAudioOnly(result.tracks);
}

function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): Record<K, V> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
