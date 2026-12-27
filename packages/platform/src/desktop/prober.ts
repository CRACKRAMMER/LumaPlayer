/**
 * `DesktopProber` — the desktop's `ProberPort`, backed by real ffprobe (§ 十三).
 *
 * ## It sends the file, and nothing else
 *
 * `probe_media` returns ffprobe's JSON *unchanged*. Being unchanged is the whole
 * design: `@luma/media-core` already owns `probeFromFfprobe`, which turns that
 * document into `MediaInfo` and `MediaTracks`, and it is the same function the
 * web build's `MediaCapabilities` path feeds. Re-mapping the shape here would be
 * a second implementation of a mapping that has tests, drifting from them one
 * field at a time (§ 104) — and the drift would be invisible, because both
 * versions would produce a `ProbeResult` that type-checks.
 *
 * ## Why the source becomes a path, and how that is allowed
 *
 * A scan holds `LibrarySource`s that came from a walk, so they are file paths. A
 * *playback* probe holds whatever the user opened, which may be a URL. Both go
 * to `probe_media`, and Rust decides which rule applies:
 *
 *  - a path is refused unless it is inside a folder the user granted
 *    (`MediaSource::Path`),
 *  - a URL is refused unless its scheme is http or https
 *    (`luma_media::url::assert_fetchable_source`).
 *
 * Neither rule is *stated* here, because stating it here would be a second
 * opinion that can disagree with the one that is enforced. This file's job is to
 * pick which field to send.
 *
 * ## Cancellation
 *
 * The signal is checked before the call and the abort does not stop the running
 * ffprobe — `probe_media` has its own deadline and Rust owns the process
 * lifetime. So a cancelled scan stops *awaiting* rather than stops *probing*,
 * and the abandoned probe is bounded by `PROBE_TIMEOUT_SECS`. The alternative
 * would be a cancellation channel per probe, which is a second cancellation
 * mechanism next to the job table's — and two mechanisms is how a Cancel button
 * comes to work for one operation and not another.
 */

import { CancelledError, titleFromFilename } from "@luma/shared";
import { probeFromFfprobe, toMediaError, type ProbeResult } from "@luma/media-core";
import type { LibrarySource, ProberPort } from "@luma/library-core";
import type { Bridge } from "./bridge";

export interface DesktopProberOptions {
  readonly bridge: Bridge;
}

export class DesktopProber implements ProberPort {
  private readonly bridge: Bridge;

  constructor(options: DesktopProberOptions) {
    this.bridge = options.bridge;
  }

  async probe(
    source: LibrarySource,
    options: { readonly signal: AbortSignal },
  ): Promise<ProbeResult> {
    if (options.signal.aborted) throw new CancelledError("The probe was cancelled.");

    const filename = source.displayName;
    const partial = { fallbackTitle: titleFromFilename(filename) };

    let raw: unknown;
    try {
      raw = await this.bridge.call<unknown>(
        "probe_media",
        { request: { source: sourceFieldOf(source) } },
        // ffprobe failed to read a file's headers: that is media-core's
        // `metadata`, not `transcode`. `bridge.ts` explains why the caller has
        // to say which — Rust's `RefusalKind::Tool` covers both.
        "metadata",
      );
    } catch (error) {
      // Cancellation is not a failure and is re-thrown as itself, which is what
      // `library-core`'s scanner checks for when it decides between
      // "cancelled" and "failed". Everything else is already a `MediaError`
      // (the bridge translated it), so this is a pass-through that exists only
      // for the one case.
      if (error instanceof CancelledError) throw error;
      throw toMediaError(error, "metadata", "This file could not be read.");
    }

    // No container hint: `probeFromFfprobe` derives it, and passing one from
    // here would be a second answer to the same question. Preserve the walk's
    // `size` and `modifiedAt` fingerprint so incremental scanning can recognise
    // unchanged files on subsequent passes.
    return withSourceFileFacts(probeFromFfprobe(raw, filename, partial), source);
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

/**
 * The `{ path }` or `{ url }` field `MediaSource` matches on, and nothing else.
 *
 * `MediaSource` is untagged and resolves by declaration order, so sending both
 * fields would silently take the same branch as sending the id — and sending an
 * extra field at all is how a request that should have been refused becomes a
 * request that succeeded.
 */
function sourceFieldOf(source: LibrarySource): Record<string, string> {
  return source.kind === "file" ? { path: source.path } : { url: source.url };
}
