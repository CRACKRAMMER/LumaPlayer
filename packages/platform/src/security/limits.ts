/**
 * Size limits on everything this package reads from a source it does not
 * control (§ 66 "oversized files", § 69 "限制：文件大小").
 *
 * A dropped file, a picked file and a downloaded playlist are all input the
 * user chose and the app did not author. Reading one whole into memory is the
 * cheapest way to make the tab fall over, and it is what the naive version of
 * every one of these paths does first.
 *
 * ## Two limits, and why the byte cap is the one that matters
 *
 * The `Blob.size` check refuses an oversized file *before* reading it, which is
 * what a user notices. The `slice` cap is the one that actually holds: `size`
 * is a number a synthetic `Blob` (or a compromised renderer) can report as
 * small while the bytes behind it are not. Both are applied, and the comment
 * saying so is here because a reviewer who sees only the `size` check will
 * delete the slice as redundant.
 *
 * ## What is not bounded here
 *
 * Parsing. A playlist's line length, entry count and scheme rules are
 * media-core's (`parsePlaylist`, `MAX_PLAYLIST_BYTES`), and a subtitle's parse
 * limits belong to `@luma/subtitles`. Bounding the *read* here and the *parse*
 * there keeps one rule in one place; this module deliberately has no opinion
 * about what the bytes mean.
 */

import { MAX_PLAYLIST_BYTES } from "@luma/media-core";
import { SecurityRefusal } from "./refusal";

/**
 * Bytes of a file prefix handed to `media-core`'s `classifyBytes`.
 *
 * That function reads at most 2 KiB ("enough for every container signature
 * below and for the HLS/playlist distinction"), so the read is bounded by the
 * consumer's own documented requirement rather than by a number invented here.
 */
export const SNIFF_BYTES = 2 * 1024;

/**
 * Largest subtitle file this package will read.
 *
 * Subtitles are text, and the largest real-world case — a full-season
 * multi-language SDH set merged into one file — is a few hundred kilobytes.
 * 16 MiB is far past any real file and still small enough that a hostile one
 * cannot exhaust memory before `@luma/subtitles` gets to apply its own limits.
 */
export const MAX_SUBTITLE_BYTES = 16 * 1024 * 1024;

export { MAX_PLAYLIST_BYTES };

/**
 * The part of `File`/`Blob` these readers need.
 *
 * Structural rather than the DOM type so that a test — and the desktop's IPC
 * payload — can supply something that satisfies it without constructing a real
 * `Blob`. `media-core` does the same with `FileSystemFileHandleLike`.
 */
export interface ByteSource {
  readonly name?: string;
  readonly size: number;
  slice(start?: number, end?: number): Blob;
}

/** Read at most `maxBytes` of a source, refusing one that is larger. */
export async function readBytesCapped(
  source: ByteSource,
  maxBytes: number,
  subject: string,
): Promise<Uint8Array> {
  if (source.size > maxBytes) {
    throw new SecurityRefusal("oversize", `${subject} is larger than the ${maxBytes} byte limit.`, {
      redacted: source.name,
    });
  }
  const buffer = await source.slice(0, maxBytes).arrayBuffer();
  return new Uint8Array(buffer);
}

/** Read a text source with the same limit; see the header for why both checks exist. */
export async function readTextCapped(
  source: ByteSource,
  maxBytes: number,
  subject: string,
): Promise<string> {
  if (source.size > maxBytes) {
    throw new SecurityRefusal("oversize", `${subject} is larger than the ${maxBytes} byte limit.`, {
      redacted: source.name,
    });
  }
  return source.slice(0, maxBytes).text();
}
