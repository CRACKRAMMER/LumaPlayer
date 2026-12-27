/**
 * `WebProber` — the browser's `ProberPort` (§ 十三).
 *
 * ## Why this is mostly an absence
 *
 * A browser cannot read a media file's codecs, bitrates or embedded subtitle
 * tracks. There is no API for it: the only thing that knows anything is an
 * `HTMLMediaElement`, and what it reports is a duration, a resolution and its
 * `textTracks`. `media-core` already models exactly that, marks the result
 * `partial: true`, and has a `partialResult` for when even that is unavailable —
 * so there is nothing here to invent. Reimplementing the taxonomy, or cooking up
 * a "web probe" that pretends to know a codec, is the failure this file exists
 * to avoid.
 *
 * ## The reader seam, and who fills it
 *
 * `BrowserProbeInput` is produced by something that owns a media element, and
 * that is `player-core` — which this package must not import (playback is not
 * its business, and the media element belongs to the engine). So the shape
 * arrives as an injected `BrowserMediaReader`, and the default is to return a
 * partial result immediately. When the player fills the seam, a scan in the
 * browser starts reporting durations and resolutions; until then the library
 * stores items with the facts the *walk* knows, which is exactly what the
 * scanner does for a file whose probe failed.
 *
 * ## Failures are not swallowed
 *
 * A reader that throws propagates, and the scanner records a per-file failure
 * and stores a fallback item (`scanner.ts` argues why an unprobeable file still
 * becomes a row). Returning a partial result instead would make a permission
 * refusal look like a successful probe of a file with no metadata — the silent
 * failure the brief forbids. The one exception is cancellation, which is not a
 * failure and is re-thrown as itself.
 */

import {
  partialResult,
  probeFromBrowser,
  toMediaError,
  type BrowserProbeInput,
  type ProbeResult,
} from "@luma/media-core";
import { titleFromFilename, CancelledError } from "@luma/shared";
import type { LibrarySource, ProberPort } from "@luma/library-core";

/**
 * What a scan in the browser can learn about one source.
 *
 * Implemented above this seam by whatever owns a media element. It receives the
 * scan's `AbortSignal` because probing a network source can hang, and a scan that
 * was cancelled must not keep the probe running — see `ProberPort`.
 */
export interface BrowserMediaReader {
  read(source: LibrarySource, options: { readonly signal: AbortSignal }): Promise<BrowserProbeInput>;
}

export interface WebProberOptions {
  /** Absent until the player fills the seam; see the header. */
  readonly read?: BrowserMediaReader;
}

export class WebProber implements ProberPort {
  private readonly read: BrowserMediaReader | undefined;

  constructor(options: WebProberOptions = {}) {
    this.read = options.read;
  }

  async probe(
    source: LibrarySource,
    options: { readonly signal: AbortSignal },
  ): Promise<ProbeResult> {
    if (options.signal.aborted) throw new CancelledError("The probe was cancelled.");

    const filename = source.displayName;
    const partial = { fallbackTitle: titleFromFilename(filename) };

    if (this.read === undefined) {
      return withSourceFileFacts(
        partialResult(filename, partial, [
          "This browser reports a file's duration and resolution only while it is playing, so the library stores what the file listing knows.",
        ]),
        source,
      );
    }

    let input: BrowserProbeInput;
    try {
      input = await this.read.read(source, options);
    } catch (error) {
      if (error instanceof CancelledError) throw error;
      // Classified rather than re-thrown raw, so the scan's failure record is in
      // media-core's taxonomy — the same one every other failure in Luma uses.
      throw toMediaError(error, "metadata", "The browser could not read this file.");
    }

    // No explicit container hint: `probeFromBrowser` derives it from the
    // filename itself, and passing our own would be a second answer to the same
    // question if the two ever drifted.
    return withSourceFileFacts(probeFromBrowser(input, filename, partial), source);
  }
}

function withSourceFileFacts(result: ProbeResult, source: LibrarySource): ProbeResult {
  const size = result.info.file.size ?? source.size;
  const modifiedAt = result.info.file.modifiedAt ?? source.modifiedAt;
  if (size === result.info.file.size && modifiedAt === result.info.file.modifiedAt) {
    return result;
  }
  return {
    ...result,
    info: {
      ...result.info,
      file: {
        ...result.info.file,
        ...(size === undefined ? {} : { size }),
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
      },
    },
  };
}
