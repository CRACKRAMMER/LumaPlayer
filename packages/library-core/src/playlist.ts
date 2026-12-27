/**
 * Saved playlists: a named, ordered, persisted document.
 *
 * ## What this is not
 *
 * The brief's § 三十六 lists Queue, Shuffle, Repeat One and Repeat All next to
 * Saved Playlist. Only the last one is a *library* concern. The queue is runtime
 * state — "what is playing right now", with a current index and a permutation
 * that has to survive a toggle — and it belongs to `@luma/player-core`, which
 * owns playback. Modelling it here as well would produce two things named
 * "playlist" that disagree about whether an item is playing, and reordering the
 * queue has to answer a question this document cannot ("where did the current
 * item go?"). A playlist can *seed* a queue; it never knows one.
 *
 * What is a library concern, and what this module does:
 *
 *  - the stored order, editable by drag-reorder — which for a document is simply
 *    an array move, with no current index to preserve;
 *  - entry identity: every entry carries an id that is stable across a reorder,
 *    so a UI can key its rows by it and a drag cannot rename the wrong row;
 *  - `.m3u`/`.m3u8` import and export, through media-core's parser. A second
 *    parser would be a second place for the playlist security rules (blocked
 *    schemes, size limits, control characters) to be missing from.
 *
 * ## Editing rules
 *
 * Every mutation is a pure function returning a new document, and none of them
 * throws. The callers are drag handlers and import flows on a UI thread, where a
 * throw is a dead drop target; an out-of-range index is a no-op rather than an
 * exception, and an import that hits a limit reports what it dropped.
 */

import {
  MAX_PLAYLIST_ENTRIES,
  type Playlist,
  type PlaylistEntry,
  parsePlaylist,
  schemeOf,
  serialisePlaylist,
} from "@luma/media-core";
import { normaliseText, shortId } from "@luma/shared";
import type { Clock } from "./clock";
import { type LibrarySource, libraryItemIdFor, librarySourceFromLocation } from "./media-item";

/** Longest playlist name kept. Names are user input and appear in the sidebar. */
export const MAX_PLAYLIST_NAME_LENGTH = 200;

/**
 * Upper bound on entries in one document.
 *
 * Reuses media-core's parser limit rather than defining a second number: an
 * imported playlist can never exceed it, so a smaller library-side cap would
 * reject a file the parser accepted, and a larger one could only be reached by
 * adding entries by hand.
 */
export const MAX_PLAYLIST_ITEMS = MAX_PLAYLIST_ENTRIES;

/**
 * One entry in a stored playlist.
 *
 * `location` is the persisted reference — a path or a URL — because an imported
 * playlist routinely names files the library has never scanned. `mediaId` is
 * filled in when the location resolves to a storable media identity, which is
 * what lets a playlist entry be matched to a library row (and therefore to its
 * progress and metadata) without re-deriving the key at every render.
 */
export interface PlaylistItem {
  /** Stable across reorders. The UI keys rows by this, not by index. */
  readonly id: string;
  readonly location: string;
  readonly isUrl: boolean;
  readonly title: string;
  readonly artist?: string;
  /** `#EXTGRP` group, kept because IPTV lists are unusable without it. */
  readonly group?: string;
  readonly durationSeconds?: number;
  /** True when the source marked this as a stream, i.e. it has no duration. */
  readonly isStream: boolean;
  /** `mediaIdentity` of the location, when it is a storable source. */
  readonly mediaId?: string;
}

export interface PlaylistDocument {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly entries: readonly PlaylistItem[];
  readonly createdAt: number;
  readonly updatedAt: number;
  /** `imported` keeps the source filename so the UI can say where it came from. */
  readonly origin: "user" | "imported";
  readonly importedFrom?: string;
}

/**
 * What a playlist list view needs, without loading every entry.
 *
 * `entries` is the expensive part of a document — an IPTV list is thousands of
 * rows — and the Playlists screen renders a name and a count. Repositories
 * return these instead.
 */
export interface PlaylistSummary {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly entryCount: number;
  readonly totalDurationSeconds: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly origin: "user" | "imported";
}

/** What callers may pass when building an entry from scratch. */
export interface PlaylistItemInit {
  readonly location: string;
  readonly title?: string;
  readonly artist?: string;
  readonly group?: string;
  readonly durationSeconds?: number;
  readonly isStream?: boolean;
}

// --- Construction ----------------------------------------------------------

export interface CreatePlaylistOptions {
  readonly name: string;
  readonly description?: string;
  readonly items?: readonly PlaylistItemInit[];
  readonly origin?: "user" | "imported";
  readonly importedFrom?: string;
}

export function createPlaylistDocument(
  options: CreatePlaylistOptions,
  clock: Clock,
): PlaylistDocument {
  const now = clock();
  const items = (options.items ?? [])
    .filter((item) => !isUnsafePlaylistLocation(item.location))
    .slice(0, MAX_PLAYLIST_ITEMS)
    .map(buildPlaylistItem);

  return {
    id: shortId("pl"),
    name: normalisePlaylistName(options.name),
    ...(options.description === undefined
      ? {}
      : { description: normaliseText(options.description) }),
    entries: items,
    createdAt: now,
    updatedAt: now,
    origin: options.origin ?? "user",
    ...(options.importedFrom === undefined ? {} : { importedFrom: options.importedFrom }),
  };
}

function isUnsafePlaylistLocation(location: string): boolean {
  const trimmed = location.trim();
  if (trimmed === "") return true;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return true;
  const scheme = schemeOf(trimmed);
  return scheme !== undefined && scheme !== "http:" && scheme !== "https:" && scheme !== "file:";
}

/**
 * Build one entry, deriving its media identity when the location is storable.
 *
 * Refuses blocked or unsupported URL schemes (such as `javascript:`, `data:`,
 * `vbscript:`) and control characters so hostile locations cannot be stored in
 * persisted playlists.
 */
export function buildPlaylistItem(init: PlaylistItemInit): PlaylistItem {
  const trimmed = init.location.trim();
  if (isUnsafePlaylistLocation(trimmed)) {
    const scheme = schemeOf(trimmed);
    throw new Error(
      scheme === undefined
        ? "Playlist item location is empty or contains invalid characters."
        : `Playlist item uses an unsupported scheme (${scheme}).`,
    );
  }
  const source = librarySourceFromLocation(trimmed, { origin: "playlist" });
  const location = source === undefined ? trimmed : locationOf(source);
  const title = normaliseText(init.title ?? "") || titleFromLocation(location);

  return {
    id: shortId("pli"),
    location,
    isUrl: source?.kind === "url",
    title,
    ...(init.artist === undefined ? {} : { artist: normaliseText(init.artist) }),
    ...(init.group === undefined ? {} : { group: normaliseText(init.group) }),
    ...(init.durationSeconds === undefined ? {} : { durationSeconds: init.durationSeconds }),
    isStream: init.isStream ?? init.durationSeconds === undefined,
    ...(source === undefined ? {} : { mediaId: libraryItemIdFor(source) }),
  };
}

/** Entry ids are already unique; this exists for entries built by an importer. */
export function reseatPlaylistItem(item: PlaylistItem, id: string): PlaylistItem {
  return { ...item, id };
}

// --- Editing ---------------------------------------------------------------

export interface PlaylistMutation {
  readonly playlist: PlaylistDocument;
  /** Entries that were not applied, with the reason. Empty on success. */
  readonly rejected: readonly string[];
}

/** Rename, ignoring an empty name rather than producing a nameless playlist. */
export function renamePlaylist(
  playlist: PlaylistDocument,
  name: string,
  clock: Clock,
): PlaylistDocument {
  const normalised = normalisePlaylistName(name);
  if (normalised === playlist.name) return playlist;
  return { ...playlist, name: normalised, updatedAt: clock() };
}

export function describePlaylist(
  playlist: PlaylistDocument,
  description: string,
  clock: Clock,
): PlaylistDocument {
  const normalised = normaliseText(description);
  if (normalised === (playlist.description ?? "")) return playlist;
  return {
    ...playlist,
    ...(normalised === "" ? { description: undefined } : { description: normalised }),
    updatedAt: clock(),
  };
}

/**
 * Append entries.
 *
 * Duplicates are allowed and intentional: a playlist is a user's list, and
 * "play this track twice" is a legitimate thing to ask for. Dropping the
 * duplicate would silently edit the user's list, and the entries are addressable
 * by id, so a duplicate is not ambiguous to remove or reorder.
 */
export function addPlaylistItems(
  playlist: PlaylistDocument,
  items: readonly PlaylistItemInit[],
  clock: Clock,
  options: { at?: number } = {},
): PlaylistMutation {
  const room = MAX_PLAYLIST_ITEMS - playlist.entries.length;
  if (room <= 0) {
    return { playlist, rejected: [`This playlist is full (${MAX_PLAYLIST_ITEMS} entries).`] };
  }

  const safeItems: PlaylistItemInit[] = [];
  const rejected: string[] = [];
  for (const item of items) {
    if (isUnsafePlaylistLocation(item.location)) {
      rejected.push("Skipped an entry with an unsupported or unsafe location.");
      continue;
    }
    safeItems.push(item);
  }

  const accepted = safeItems.slice(0, room);
  if (safeItems.length > room) {
    rejected.push(`${safeItems.length - room} entries were not added; the playlist is full.`);
  }
  if (accepted.length === 0) return { playlist, rejected };

  const index = clampIndex(options.at ?? playlist.entries.length, 0, playlist.entries.length);
  const entries = [...playlist.entries];
  entries.splice(index, 0, ...accepted.map(buildPlaylistItem));

  return { playlist: { ...playlist, entries, updatedAt: clock() }, rejected };
}

/** Remove one entry by id. Returns the document unchanged when it is not there. */
export function removePlaylistItem(
  playlist: PlaylistDocument,
  itemId: string,
  clock: Clock,
): PlaylistDocument {
  const entries = playlist.entries.filter((entry) => entry.id !== itemId);
  if (entries.length === playlist.entries.length) return playlist;
  return { ...playlist, entries, updatedAt: clock() };
}

export function removePlaylistItems(
  playlist: PlaylistDocument,
  itemIds: readonly string[],
  clock: Clock,
): PlaylistDocument {
  const remove = new Set(itemIds);
  const entries = playlist.entries.filter((entry) => !remove.has(entry.id));
  if (entries.length === playlist.entries.length) return playlist;
  return { ...playlist, entries, updatedAt: clock() };
}

/**
 * Move an entry, which is what a drag-reorder performs.
 *
 * `toIndex` is the index the entry should occupy **in the resulting array** —
 * the semantics of a drop indicator line in a list, which is what the UI has
 * when it calls this. The alternative (an index into the pre-move array) is
 * equally defensible but differs by one whenever the entry moves forward, and
 * that off-by-one is the classic drag-reorder bug; pinning one meaning and
 * documenting it is what keeps the UI and the document agreeing.
 *
 * Out-of-range indices are clamped rather than rejected: a drop at the very top
 * or bottom of a list lands at -1 or `length`, and refusing to move there would
 * make the first and last positions unreachable by dragging.
 *
 * Entry ids are untouched by the move. Nothing here tracks "the current item" —
 * that is the queue's job — so the only invariant is that an entry keeps its
 * identity when it changes position.
 */
export function movePlaylistItem(
  playlist: PlaylistDocument,
  fromIndex: number,
  toIndex: number,
  clock: Clock,
): PlaylistDocument {
  const entries = [...playlist.entries];
  if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= entries.length) return playlist;

  const from = entries[fromIndex] as PlaylistItem;
  entries.splice(fromIndex, 1);
  const to = clampIndex(toIndex, 0, entries.length);
  if (to === fromIndex) return playlist;

  entries.splice(to, 0, from);
  return { ...playlist, entries, updatedAt: clock() };
}

/** Move by entry id, for a drop target that identifies rows by id rather than position. */
export function movePlaylistItemTo(
  playlist: PlaylistDocument,
  itemId: string,
  toIndex: number,
  clock: Clock,
): PlaylistDocument {
  const from = playlist.entries.findIndex((entry) => entry.id === itemId);
  if (from === -1) return playlist;
  return movePlaylistItem(playlist, from, toIndex, clock);
}

/** Replace the whole order, e.g. after a sort the user asked for. */
export function reorderPlaylist(
  playlist: PlaylistDocument,
  orderedIds: readonly string[],
  clock: Clock,
): PlaylistDocument {
  const byId = new Map(playlist.entries.map((entry) => [entry.id, entry]));
  const reordered: PlaylistItem[] = [];
  for (const id of orderedIds) {
    const entry = byId.get(id);
    if (entry) {
      reordered.push(entry);
      byId.delete(id);
    }
  }
  // Anything the caller did not mention keeps its relative order at the end
  // rather than vanishing: a stale id list must not delete entries.
  for (const entry of playlist.entries) {
    if (byId.has(entry.id)) reordered.push(entry);
  }
  return { ...playlist, entries: reordered, updatedAt: clock() };
}

export function playlistSummary(playlist: PlaylistDocument): PlaylistSummary {
  return {
    id: playlist.id,
    name: playlist.name,
    ...(playlist.description === undefined ? {} : { description: playlist.description }),
    entryCount: playlist.entries.length,
    totalDurationSeconds: playlist.entries.reduce(
      (sum, entry) => sum + (entry.durationSeconds ?? 0),
      0,
    ),
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt,
    origin: playlist.origin,
  };
}

export function normalisePlaylistName(name: string): string {
  const normalised = normaliseText(name).slice(0, MAX_PLAYLIST_NAME_LENGTH);
  return normalised === "" ? "Untitled playlist" : normalised;
}

// --- Import / export -------------------------------------------------------

export interface ImportPlaylistOptions {
  /** Used when the file carries no `#PLAYLIST:` title and none is supplied. */
  readonly name?: string;
  /**
   * Whether bare filesystem paths are usable entries. True on the desktop, where
   * a playlist sits next to its files; false on the web, which has no filesystem
   * to resolve them against.
   */
  readonly allowLocalPaths?: boolean;
  readonly maxItems?: number;
  readonly importedFrom?: string;
}

export interface ImportedPlaylist {
  readonly document: PlaylistDocument;
  /** Set when the source playlist was refused before parsing (for example, oversize). */
  readonly rejected?: "too-large";
  /**
   * Everything the parser and this module refused or dropped. Surfaced rather
   * than swallowed: a user whose 4 000-entry IPTV list lost three entries needs
   * to be told, or the app looks like it dropped data at random.
   */
  readonly warnings: readonly string[];
}

/**
 * Import an `.m3u`/`.m3u8` document.
 *
 * Delegates entirely to `parsePlaylist` in media-core, which owns the security
 * rules for untrusted playlist input (allowed schemes, size limits, line and
 * entry caps) and the `.m3u8`-is-also-an-HLS-manifest ambiguity. This function's
 * only job is mapping the parser's entries onto the stored shape — including
 * re-deriving each entry's media identity, so an imported playlist can be
 * matched against library rows immediately.
 */
export function importPlaylistDocument(
  text: string,
  options: ImportPlaylistOptions,
  clock: Clock,
): ImportedPlaylist {
  const parsed = parsePlaylist(text, {
    ...(options.allowLocalPaths === undefined ? {} : { allowLocalPaths: options.allowLocalPaths }),
    ...(options.maxItems === undefined ? {} : { maxEntries: options.maxItems }),
  });

  const warnings = [...parsed.playlist.warnings];
  if (parsed.playlist.rejected === "too-large") {
    warnings.push("This playlist is too large to import.");
  }

  const items = parsed.playlist.entries.map((entry) => itemFromParsedEntry(entry));

  const document = createPlaylistDocument(
    {
      name:
        options.name ??
        parsed.playlist.title ??
        nameFromSource(options.importedFrom) ??
        "Imported playlist",
      origin: "imported",
      items,
      ...(options.importedFrom === undefined ? {} : { importedFrom: options.importedFrom }),
    },
    clock,
  );

  const dropped = items.length - document.entries.length;
  if (dropped > 0) warnings.push(`${dropped} entries were not imported; the playlist is full.`);

  return {
    document,
    ...(parsed.playlist.rejected === undefined ? {} : { rejected: parsed.playlist.rejected }),
    warnings,
  };
}

export interface ExportPlaylistOptions {
  readonly allowLocalPaths?: boolean;
}

/**
 * Export a playlist back to M3U.
 *
 * The entries are re-validated on the way out by media-core's `serialisePlaylist`
 * — a location that named a blocked scheme is dropped rather than written — so a
 * round trip through Luma cannot launder something the parser refused into a file
 * the user then opens in another player.
 */
export function exportPlaylistDocument(
  playlist: PlaylistDocument,
  options: ExportPlaylistOptions = {},
): string {
  return serialisePlaylist(
    {
      kind: "m3u",
      title: playlist.name,
      truncated: false,
      warnings: [],
      entries: playlist.entries.map(toParsedEntry),
    },
    {
      ...(options.allowLocalPaths === undefined
        ? {}
        : { allowLocalPaths: options.allowLocalPaths }),
    },
  );
}

/** The location a parsed entry resolved to, for callers that only need that. */
function itemFromParsedEntry(entry: PlaylistEntry): PlaylistItemInit {
  return {
    location: entry.location,
    title: entry.title,
    ...(entry.group === undefined ? {} : { group: entry.group }),
    ...(entry.duration === undefined ? {} : { durationSeconds: entry.duration }),
    isStream: entry.isStream,
  };
}

function toParsedEntry(item: PlaylistItem): PlaylistEntry {
  return {
    id: item.id,
    title: item.title,
    location: item.location,
    isUrl: item.isUrl,
    isStream: item.isStream,
    ...(item.durationSeconds === undefined ? {} : { duration: item.durationSeconds }),
    ...(item.group === undefined ? {} : { group: item.group }),
  };
}

/** The `#PLAYLIST:` title, used only when the caller named nothing. */
function nameFromSource(importedFrom: string | undefined): string | undefined {
  if (importedFrom === undefined) return undefined;
  const tail = importedFrom.split(/[\\/]/).pop() ?? importedFrom;
  const stem = tail.replace(/\.m3u8?$/i, "");
  const normalised = normaliseText(stem);
  return normalised === "" ? undefined : normalised;
}

function locationOf(source: LibrarySource): string {
  return source.kind === "url" ? source.url : source.path;
}

function titleFromLocation(location: string): string {
  const withoutQuery = location.split(/[?#]/)[0] ?? location;
  const segments = withoutQuery.split(/[/\\]/);
  const last = segments[segments.length - 1] ?? "";
  return last === "" ? location : last;
}

function clampIndex(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Re-exported so a caller can type a parsed playlist without a second import. */
export type { Playlist };
