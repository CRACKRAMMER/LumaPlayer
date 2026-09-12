/**
 * `DesktopDirectoryEnumerator` — the desktop's `EnumeratorPort` (§ 五十).
 *
 * ## The walk happens in Rust, and that is the point
 *
 * A JavaScript walk over a real filesystem needs a way to list a directory, and
 * every one of them — `plugin-fs`'s `readDir`, an `fs` shim — turns a library
 * root into an arbitrary file-listing capability. This adapter has none: it asks
 * [`list_media_files`] for one folder, and Rust refuses unless that folder is
 * inside a root the user picked in a **native dialog** whose picker also runs in
 * Rust (`commands/library.rs`). The renderer never has a "list this directory"
 * primitive to abuse, so there is no path-traversal surface here to get wrong.
 *
 * ## Why this yields rather than returns
 *
 * `walk` is an `AsyncIterable`, and the contract says why: a folder with 200 000
 * entries must not be materialised before the scanner can start counting, and
 * the progress bar has to move while the walk runs. Rust's answer arrives as one
 * `WalkResult`, so the iterable is produced by yielding from it — which means
 * the *memory* argument is honoured on this side and the *progress* argument is
 * only partly: the bar advances as the scanner probes, not as the walk proceeds.
 * That is a real difference from the web backend and it is stated here rather
 * than left for someone to discover.
 *
 * ## The caps are Rust's, and this does not repeat them
 *
 * `MAX_WALK_ENTRIES` and `MAX_WALK_DEPTH` live in `commands/library.rs` and are
 * enforced there. This file deliberately has no second copy: a cap applied twice
 * is a cap that will be changed in one place, and the walk that stops at 20 000
 * entries reports `truncated` so the scanner's diff can say so.
 *
 * ## Cancellation is checked between files, and cannot stop the walk
 *
 * `list_media_files` is a synchronous command that runs to completion. An
 * `abort()` therefore stops the *iteration* — no further files are yielded, the
 * scanner stops probing — but the Rust walk has already finished by then. That
 * is a weaker guarantee than the web backend's, it is the honest description of
 * this one, and it is why the cancellation check is before every yield rather
 * than after: a scan cancelled while 20 000 files are being walked stops
 * producing work immediately rather than after the next batch.
 */

import { CancelledError, createLogger } from "@luma/shared";
import type { EnumeratorPort, ScannedFile } from "@luma/library-core";
import { libraryKindOf } from "../internal/media-kind";
import { SecurityRefusal } from "../security/refusal";
import type { Bridge } from "./bridge";

const logger = createLogger("luma:platform:desktop");

/** One file, as `commands/library.rs`'s `FoundFile` serialises it. */
interface FoundFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly modifiedMs?: number;
}

interface WalkResult {
  readonly files: readonly FoundFile[];
  readonly truncated: boolean;
  readonly unreadable: readonly string[];
}

export interface DesktopEnumeratorOptions {
  readonly bridge: Bridge;
  /**
   * Which extensions count as media, sent to Rust.
   *
   * Passed in because the authoritative list is `@luma/media-core`'s and is
   * shared with the web build; `commands/library.rs` says the same thing about
   * why it does not hard-code one. A second list in Rust would be a second
   * answer to "what can Luma play", drifting from the first one extension at a
   * time.
   */
  readonly extensions: readonly string[];
}

export class DesktopDirectoryEnumerator implements EnumeratorPort {
  private readonly bridge: Bridge;
  private readonly extensions: readonly string[];

  constructor(options: DesktopEnumeratorOptions) {
    this.bridge = options.bridge;
    this.extensions = options.extensions;
  }

  walk(
    root: string,
    options: { readonly signal: AbortSignal; readonly caseInsensitive: boolean },
  ): AsyncIterable<ScannedFile> {
    // `caseInsensitive` is unused here for the same reason the web enumerator
    // does not apply it: `diffScan` canonicalises every location before it
    // becomes an identity, and applying the folder's rule in two places is how
    // the two come to disagree.
    return this.walkRoot(root, options.signal);
  }

  private async *walkRoot(root: string, signal: AbortSignal): AsyncGenerator<ScannedFile> {
    if (signal.aborted) throw new CancelledError("The scan was cancelled.");

    const result = await this.bridge.call<WalkResult>(
      "list_media_files",
      { request: { root, extensions: [...this.extensions], recursive: true } },
      // A walk that fails is not a media failure: the message is about a folder,
      // and Rust has already written it to be safe to show.
      "permission",
    );

    if (result.truncated) {
      // Loud, for the reason the web enumerator is loud about its own cap: a
      // walk that quietly returned part of a folder is indistinguishable, to the
      // diff, from a folder whose other half was deleted — and `diffScan` would
      // mark those items missing. The remedy is one the user can act on, which
      // is what makes refusing the whole walk better than truncating it.
      throw new SecurityRefusal(
        "oversize",
        "This folder holds more files than Luma scans in one pass. Add a folder inside it, or scan its subfolders separately.",
      );
    }

    if (result.unreadable.length > 0 && result.files.length === 0) {
      // Nothing at all could be read. This is the case that must not be allowed
      // through: an empty walk is what `diffScan` reads as "every file in this
      // folder is gone", and it would mark the whole library missing.
      throw new SecurityRefusal(
        "malformed",
        "None of this folder could be read. Check that you have permission to open it.",
      );
    }

    if (result.unreadable.length > 0) {
      // A *partial* read is deliberately allowed through, and the reasoning is
      // worth stating because the opposite choice is defensible.
      //
      // Throwing would refuse the whole folder because one subdirectory was
      // unreadable — a root-owned `.Trash-1000`, a mount that went away — and
      // "you cannot scan your Videos folder because one part of it is not
      // readable" is a worse outcome than a library that is missing a few rows.
      // The damage is also bounded and reversible: `library-core` never deletes a
      // row a scan did not see, it marks it `missingAt`, and a later scan that
      // can read the directory again reports those files as `restored`. Progress
      // and favourites survive throughout, because they are keyed by id.
      //
      // What is *not* acceptable is doing this silently (§ 81), so it is logged.
      // The count and no path: which directories were unreadable is a fact about
      // the user's disk and never leaves the device (§ 88).
      logger.warn("Some of a scanned folder could not be read.", {
        unreadableDirectories: result.unreadable.length,
        filesFound: result.files.length,
      });
    }

    for (const file of result.files) {
      if (signal.aborted) throw new CancelledError("The scan was cancelled.");
      const kind = libraryKindOf(file.name);
      // Rust filters by extension already; this is the second reading, and it is
      // the one that decides what the *library* stores — a `.srt` beside a film
      // is media-core's kind "subtitle" and deliberately not a library row.
      if (kind === undefined) continue;

      yield {
        location: file.path,
        size: file.size,
        ...(file.modifiedMs === undefined ? {} : { modifiedAt: file.modifiedMs }),
        kind,
      };
    }
  }
}
