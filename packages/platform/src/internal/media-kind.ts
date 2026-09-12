/**
 * The one answer to "is this file a library row?".
 *
 * Both enumeration backends need it — a walk that yields a `.srt` beside a film,
 * or a `.part` file a downloader is still writing, buries the locations the
 * library genuinely *cannot* store in noise, because `diffScan` reports every
 * unexpected location as "skipped". `library-core`'s `ScanDiff.skipped` is how a
 * user finds out that a folder was not scanned properly, so it has to stay
 * readable.
 *
 * It lives here rather than in one of the two backends because two copies of a
 * classification rule is how the browser and the memory fake start disagreeing
 * about what a scan returns — and a test that passes against the fake while the
 * real one behaves differently is worse than no test.
 */

import { mediaKindFromPath } from "@luma/media-core";
import type { LibraryItemKind } from "@luma/library-core";

/**
 * The library kind of a filename, or `undefined` when the library does not store it.
 *
 * `mediaKindFromPath` is media-core's and answers a wider question ("what is
 * this?"); `LibraryItemKind` is the narrower one ("is this a library row?").
 * Subtitles and playlists are media-core kinds but deliberately not library
 * items — see `LibraryItemKind`.
 */
export function libraryKindOf(pathOrName: string): LibraryItemKind | undefined {
  const kind = mediaKindFromPath(pathOrName);
  return kind === "video" || kind === "audio" || kind === "image" ? kind : undefined;
}
