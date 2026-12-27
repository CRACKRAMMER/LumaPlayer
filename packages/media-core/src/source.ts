/**
 * `MediaSource` — the single description of "what the user asked to play".
 *
 * The brief requires that the application never accumulates scattered
 * `if (desktop) / if (hls) / if (local)` branches (§ Media Sources). The way
 * that is achieved is that every origin — a dragged file, a dialog-selected
 * path, a pasted URL, a playlist entry, an embedded subtitle — is normalised
 * into one of the variants below *at the edge*, and everything downstream
 * (controller, engine, UI) sees only this type.
 *
 * Two rules make the type trustworthy:
 *
 *  1. A variant says where the bytes come from, not how they will be read.
 *     Whether a `.mkv` path becomes a `file://` URL, a blob, or a remuxed
 *     localhost stream is decided by the playback planner, not encoded here.
 *  2. `origin` is carried separately from the location so that history,
 *     "reveal in folder" and resume logic can work without re-deriving it.
 */

import { contentId, extensionOf } from "@luma/shared";
import { unsupportedFormatError } from "./errors";
import { schemeOf } from "./playlist";

/** Where a source came from. Drives resume keys, history entries and UI affordances. */
export type SourceOrigin =
  /** Chosen through a native or browser file picker. */
  | "picker"
  /** Dragged onto the window. */
  | "drop"
  /** Opened by the OS (`luma movie.mkv`), a file association, or a share intent. */
  | "external"
  /** Typed or pasted by the user. */
  | "url"
  /** Discovered by a library scan. */
  | "library"
  /** Reached through a playlist or queue rather than chosen directly. */
  | "playlist";

/** How the bytes are addressed. */
export type SourceScheme = "file" | "http" | "https" | "blob" | "handle" | "memory";

/**
 * Stream container hints. This is a *hint*, not a guarantee: a `.m3u8` URL may
 * turn out to be a plain MP4, and a URL with no extension may turn out to be
 * HLS. The probe step is what actually decides.
 */
export type StreamKind = "hls" | "dash";

interface SourceBase {
  readonly origin: SourceOrigin;
  /** Stable key for resume/history/caching. Derived from content, not from a counter. */
  readonly id: string;
  /** User-facing name: filename, URL tail, or a playlist title. */
  readonly displayName: string;
  /** Extension without the dot, lowercase. `""` when unknown. */
  readonly extension: string;
  /** Size in bytes when known. Used by the cache key and the scan progress. */
  readonly size?: number;
  /** Last modification time (ms since epoch) when known. Part of the cache key. */
  readonly modifiedAt?: number;
  /** MIME type when the origin supplied one. Advisory only. */
  readonly mimeType?: string;
}

/**
 * A file the runtime can read directly by path.
 *
 * On the web this is *only* constructible for same-origin, user-granted
 * resources; the desktop adapter is the normal producer. A web build that
 * receives this variant from somewhere unexpected must not attempt to load it
 * — see `isLoadableInBrowser`.
 */
export interface FilePathSource extends SourceBase {
  readonly kind: "file";
  readonly scheme: "file";
  /** Absolute path on the local filesystem. Never logged verbatim. */
  readonly path: string;
  /** Set when the path came from a directory scan, for library grouping. */
  readonly libraryId?: string;
}

/** A remote resource addressed by URL, either progressive or a manifest. */
export interface UrlSource extends SourceBase {
  readonly kind: "url";
  readonly scheme: "http" | "https";
  readonly url: string;
  /** Set when the URL shape or the origin told us this is a segmented stream. */
  readonly stream?: StreamKind;
  /** Headers the caller wants applied. Not settable directly from a URL input. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Milliseconds; overrides the engine default. */
  readonly timeoutMs?: number;
}

/**
 * A `File`/`Blob` already in memory.
 *
 * This is the variant a browser produces for `<input type=file>` and for a
 * drag-and-drop. It is also what a downloaded subtitle becomes.
 */
export interface BlobSource extends SourceBase {
  readonly kind: "blob";
  readonly scheme: "blob";
  readonly blob: Blob;
  /** Original filename, kept because `Blob` itself does not carry one. */
  readonly name: string;
}

/**
 * A handle from the File System Access API.
 *
 * Distinct from `FilePathSource` because a handle can be stale: the user may
 * have moved or deleted the file, or revoked permission since the page loaded.
 * `FileSystemFileHandle` is not constructible in every target, so the field is
 * typed structurally — this keeps media-core free of DOM type assumptions that
 * break under jsdom.
 */
export interface FileHandleSource extends SourceBase {
  readonly kind: "handle";
  readonly scheme: "handle";
  readonly handle: FileSystemFileHandleLike;
  readonly name: string;
}

/** The subset of `FileSystemFileHandle` this package relies on. */
export interface FileSystemFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  /** Present only when read permission was granted for write or re-read. */
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
}

/** Media synthesised at runtime: a generated tone, a decoded buffer, a test fixture. */
export interface MemorySource extends SourceBase {
  readonly kind: "memory";
  readonly scheme: "memory";
  /** Opaque payload the producing engine understands. */
  readonly data: ArrayBuffer | Uint8Array;
}

/** A single entry inside a playlist, carrying its own metadata. */
export interface PlaylistEntrySource extends SourceBase {
  readonly kind: "playlist-entry";
  /** The actual location, resolved. */
  readonly target: MediaSource;
  /** Index within the playlist it came from. */
  readonly index: number;
  /** Title from an `#EXTINF` line, which wins over the filename. Always set. */
  readonly title: string;
  readonly artist?: string;
  /** Duration in seconds from `#EXTINF`, `-1` when the playlist said `-1`. */
  readonly durationSeconds?: number;
}

export type MediaSource =
  FilePathSource | UrlSource | BlobSource | FileHandleSource | MemorySource | PlaylistEntrySource;

/**
 * A source that actually holds the bytes, i.e. anything but a playlist wrapper.
 *
 * `resolveTarget` returns this rather than `MediaSource` so that the switches
 * over source kinds downstream are exhaustive by construction. Without it every
 * one of those switches needs a `playlist-entry` arm that cannot happen, and
 * `noImplicitReturns` demands a fallthrough that cannot happen either.
 */
export type ResolvedSource = Exclude<MediaSource, PlaylistEntrySource>;

// --- Construction ----------------------------------------------------------

export interface SourceInit {
  origin: SourceOrigin;
  displayName?: string;
  size?: number;
  modifiedAt?: number;
  mimeType?: string;
  libraryId?: string;
}

/**
 * Build a source from a local path.
 *
 * The `id` is derived from the path so that re-opening the same file from the
 * library, from a drop and from the OS all resolve to one history entry and one
 * cache key. That is what makes "resume where you left off" work across entry
 * points.
 */
export function filePathSource(path: string, init: SourceInit): FilePathSource {
  const displayName = init.displayName ?? basenameOf(path);
  return {
    kind: "file",
    scheme: "file",
    path,
    origin: init.origin,
    id: `file:${contentId(path)}`,
    displayName,
    extension: extensionOf(displayName),
    ...(init.size === undefined ? {} : { size: init.size }),
    ...(init.modifiedAt === undefined ? {} : { modifiedAt: init.modifiedAt }),
    ...(init.mimeType === undefined ? {} : { mimeType: init.mimeType }),
    ...(init.libraryId === undefined ? {} : { libraryId: init.libraryId }),
  };
}

/**
 * Schemes a `UrlSource` may carry.
 *
 * The brief's URL rule is that only http and https are playable and that a
 * `javascript:` URL must never be executed. Classifying one as `"http"` — which
 * is what a `startsWith("https:") ? "https" : "http"` test does — produces a
 * source the rest of the app believes is an ordinary remote file, and that is
 * exactly how a scheme check gets bypassed. The refusal belongs here, at the
 * one constructor the "open a URL" path runs through.
 */
const ALLOWED_URL_SCHEMES = new Set(["http:", "https:"]);

/**
 * Whether a string is a URL Luma will open. Relative URLs are allowed: they
 * carry no scheme and resolve against the application's own origin.
 */
export function isAllowedMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed === "" || /^[/\\]{2}/.test(trimmed)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  const scheme = schemeOf(trimmed);
  if (scheme !== undefined) {
    if (!ALLOWED_URL_SCHEMES.has(scheme)) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.username !== "" || parsed.password !== "") return false;
      return ALLOWED_URL_SCHEMES.has(parsed.protocol) && parsed.hostname !== "";
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Build a source from a URL.
 *
 * The stream kind is inferred from the extension and the query string rather
 * than assumed, because `.m3u8` is also a valid playlist-format extension and
 * `?format=m3u8` appears in the wild on progressive MP4s.
 *
 * Throws an `unsupported-format` `MediaError` for a scheme Luma will not open.
 * A caller that reaches here with `javascript:` has either a bug or hostile
 * input, and both want to be loud rather than to become a fetch.
 */
export function urlSource(url: string, init: SourceInit): UrlSource {
  const trimmed = url.trim();
  // eslint-disable-next-line no-control-regex
  if (trimmed === "" || /^[/\\]{2}/.test(trimmed) || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw unsupportedFormatError("Luma cannot open an empty or invalid link.");
  }

  const scheme = schemeOf(trimmed);
  if (scheme !== undefined && !ALLOWED_URL_SCHEMES.has(scheme)) {
    throw unsupportedFormatError(`Luma cannot open ${scheme} links.`, { scheme });
  }

  let parsed: URL;
  try {
    parsed = scheme !== undefined ? new URL(trimmed) : new URL(trimmed, "http://localhost");
  } catch {
    throw unsupportedFormatError("Luma cannot open a malformed link.");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw unsupportedFormatError("Luma cannot open links carrying embedded credentials.");
  }

  if (!ALLOWED_URL_SCHEMES.has(parsed.protocol) || (scheme !== undefined && parsed.hostname === "")) {
    throw unsupportedFormatError(`Luma cannot open ${parsed.protocol} links.`, {
      scheme: parsed.protocol,
    });
  }

  const stream = inferStreamKind(trimmed);
  const displayName = init.displayName ?? displayNameFromUrl(trimmed);

  return {
    kind: "url",
    scheme: parsed.protocol === "https:" ? "https" : "http",
    url: trimmed,
    origin: init.origin,
    id: `url:${contentId(trimmed)}`,
    displayName,
    extension: extensionOf(parsed.pathname),
    ...(stream === undefined ? {} : { stream }),
    ...(init.mimeType === undefined ? {} : { mimeType: init.mimeType }),
    ...(init.size === undefined ? {} : { size: init.size }),
  };
}

/**
 * Build a source from a `File` or `Blob`.
 *
 * `lastModified` participates in the id because a user can legitimately replace
 * a file with a different one of the same name, and a stale resume position
 * pointing into different content is worse than no resume at all.
 */
export function blobSource(blob: Blob, init: SourceInit): BlobSource {
  const name = init.displayName ?? ("name" in blob ? String(blob.name) : "Untitled");
  const lastModified = "lastModified" in blob ? Number(blob.lastModified) : undefined;

  return {
    kind: "blob",
    scheme: "blob",
    blob,
    name,
    origin: init.origin,
    id: `blob:${contentId(`${name}:${blob.size}:${lastModified ?? 0}`)}`,
    displayName: name,
    extension: extensionOf(name),
    size: blob.size,
    mimeType: init.mimeType ?? blob.type ?? undefined,
    ...(lastModified === undefined ? {} : { modifiedAt: lastModified }),
  };
}

export function fileHandleSource(
  handle: FileSystemFileHandleLike,
  init: SourceInit & { readonly id?: string },
): FileHandleSource {
  return {
    kind: "handle",
    scheme: "handle",
    handle,
    name: handle.name,
    origin: init.origin,
    id: init.id ?? `handle:${contentId(handle.name)}`,
    displayName: init.displayName ?? handle.name,
    extension: extensionOf(handle.name),
    ...(init.size === undefined ? {} : { size: init.size }),
    ...(init.modifiedAt === undefined ? {} : { modifiedAt: init.modifiedAt }),
  };
}

export function memorySource(
  data: ArrayBuffer | Uint8Array,
  init: SourceInit & { displayName: string },
): MemorySource {
  const byteLength = data.byteLength;
  return {
    kind: "memory",
    scheme: "memory",
    data,
    origin: init.origin,
    id: `memory:${contentId(`${init.displayName}:${byteLength}`)}`,
    displayName: init.displayName,
    extension: extensionOf(init.displayName),
    size: byteLength,
  };
}

/**
 * Wrap a source as a playlist entry.
 *
 * The wrapper keeps its own `id` so that the same file at two playlist
 * positions is two queue rows, while `target.id` keeps them sharing one
 * history entry.
 */
export function playlistEntrySource(
  target: MediaSource,
  index: number,
  init: { origin?: SourceOrigin; title?: string; artist?: string; durationSeconds?: number } = {},
): PlaylistEntrySource {
  const title = init.title?.trim() || target.displayName;
  return {
    kind: "playlist-entry",
    target,
    index,
    origin: init.origin ?? "playlist",
    id: `entry:${contentId(`${target.id}:${index}`)}`,
    displayName: title,
    extension: target.extension,
    title,
    ...(init.artist === undefined ? {} : { artist: init.artist }),
    ...(init.durationSeconds === undefined ? {} : { durationSeconds: init.durationSeconds }),
    ...(target.size === undefined ? {} : { size: target.size }),
  };
}

// --- Queries ---------------------------------------------------------------

/** Unwrap a playlist entry to the source that actually holds the bytes. */
export function resolveTarget(source: MediaSource): ResolvedSource {
  return source.kind === "playlist-entry" ? resolveTarget(source.target) : source;
}

/**
 * The URL a `HTMLMediaElement` should be pointed at, when there is one.
 *
 * Returns `undefined` for sources that need preparation first: a filesystem
 * path has to become a stream URL, and a handle has to be read into a blob.
 * Callers must handle `undefined` rather than assuming a string.
 */
export function directPlaybackUrl(source: MediaSource): string | undefined {
  const resolved = resolveTarget(source);
  switch (resolved.kind) {
    case "url":
      return resolved.url;
    case "blob":
    case "memory":
      return undefined; // needs an object URL, created by the engine
    case "file":
    case "handle":
      return undefined; // needs a platform adapter
  }
}

/** True when the source refers to bytes on the local machine. */
export function isLocalSource(source: MediaSource): boolean {
  const resolved = resolveTarget(source);
  return (
    resolved.kind === "file" ||
    resolved.kind === "handle" ||
    resolved.kind === "blob" ||
    resolved.kind === "memory"
  );
}

/** True when the source is fetched over the network. */
export function isRemoteSource(source: MediaSource): boolean {
  const resolved = resolveTarget(source);
  return resolved.kind === "url";
}

/**
 * Whether a plain browser (no desktop shell) can plausibly open this at all.
 *
 * This is a *precondition* check, not a capability check: it answers "is there
 * any mechanism at all", not "will this codec play". Codec support is decided
 * by `capabilities.ts` and the probe step.
 */
export function isLoadableInBrowser(source: MediaSource): boolean {
  const resolved = resolveTarget(source);
  switch (resolved.kind) {
    case "url":
    case "blob":
    case "memory":
      return true;
    // A path or handle needs a desktop shell, unless a File System Access
    // handle was granted — which the handle variant models separately.
    case "file":
    case "handle":
      return false;
  }
}

/**
 * Whether the source can be represented as a URL string without preparation.
 * Subtitle loading and `<track>` elements need this.
 */
export function hasDirectUrl(source: MediaSource): boolean {
  return directPlaybackUrl(source) !== undefined;
}

/** Identity of the underlying bytes, ignoring playlist position. */
export function mediaIdentity(source: MediaSource): string {
  return resolveTarget(source).id;
}

/** Human-readable location for diagnostics. URLs are query-stripped by the caller. */
export function sourceLocation(source: MediaSource): string {
  const resolved = resolveTarget(source);
  switch (resolved.kind) {
    case "file":
      return resolved.path;
    case "url":
      return resolved.url;
    case "blob":
    case "handle":
      return resolved.name;
    case "memory":
      return resolved.displayName;
  }
}

// --- Internals -------------------------------------------------------------

function inferStreamKind(url: string): StreamKind | undefined {
  let pathname: string;
  let search: string;
  try {
    const parsed = new URL(url, "http://localhost");
    pathname = parsed.pathname.toLowerCase();
    search = parsed.search.toLowerCase();
  } catch {
    const lowered = url.toLowerCase();
    pathname = lowered;
    search = "";
  }

  // A query parameter naming the format is more specific than the path, and is
  // what CDNs actually emit for format-negotiated endpoints.
  if (/[?&]format=(hls|m3u8)\b/.test(search)) return "hls";
  if (/[?&]format=(dash|mpd)\b/.test(search)) return "dash";

  if (pathname.endsWith(".m3u8")) return "hls";
  if (pathname.endsWith(".mpd")) return "dash";

  return undefined;
}

function displayNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url, "http://localhost");
    const tail = parsed.pathname.split("/").filter(Boolean).pop();
    if (tail) {
      try {
        return decodeURIComponent(tail);
      } catch {
        return tail;
      }
    }
    return parsed.hostname || "Stream";
  } catch {
    return "Stream";
  }
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}
