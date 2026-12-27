/**
 * `WebDirectoryEnumerator` — the browser's `EnumeratorPort` (§ 五十).
 *
 * ## What it is
 *
 * A depth-first walk of a `FileSystemDirectoryHandle`, yielding one `ScannedFile`
 * per media file. Everything downstream — the fingerprint, the missing marks,
 * the probe — is `library-core`'s, so this file's whole job is to enumerate
 * without lying about what it found.
 *
 * ## Three guards, and what each is for
 *
 * A directory tree is input. The names are reported by a handle implementation
 * this package does not own, and the tree's shape is not bounded by anything the
 * user agreed to, so:
 *
 *  1. **Every name is joined as a single path component** (`joinLibraryLocation`,
 *     which refuses `.`, `..`, separators and embedded NULs). A walk that
 *     concatenated names would let an entry called `..` produce a location above
 *     the root the user granted — and that location becomes an item's *identity*,
 *     so the damage is not a bad string but a library row pointing outside the
 *     folder it claims to belong to.
 *  2. **Depth is capped.** The walk is iterative (an explicit stack, not
 *     recursion), so a deep tree cannot overflow the stack — but it can still
 *     mean a stat call per level on a hostile tree, and "how deep should this go"
 *     deserves an answer rather than an implicit one. 32 is past any media
 *     library (a season inside a series inside a genre inside a library, times
 *     four) and short of anything that would take minutes to climb.
 *  3. **The entry count is capped.** A directory that keeps yielding entries is
 *     a loop this walk cannot detect, and the scan's own cancellation is only
 *     checked per entry — so a source that never stops yielding would keep the
 *     scan alive forever. The cap is the backstop; cancellation is the mechanism.
 *
 * Both caps throw a `SecurityRefusal` rather than stopping quietly. A walk that
 * silently returns half a directory is indistinguishable, to the diff, from a
 * directory whose other half was deleted — and `diffScan` would then mark those
 * items missing, which is the exact false conclusion its header spends a page
 * arguing against.
 *
 * ## What is deliberately not done here
 *
 * **No canonicalisation.** `caseInsensitive` arrives in the options and is
 * unused: the folder's case rule reaches `diffScan`, which canonicalises every
 * location before it becomes an identity. Applying it here as well would be a
 * second place that decides what a file *is*, and the two would disagree the
 * first time somebody changed only one of them.
 *
 * **No size or timestamp guessing.** `getFile()` is called per entry because the
 * `(size, modifiedAt)` fingerprint is what makes the *next* scan cheap: without
 * it every scan would re-probe every file, which § 二十九 forbids. It is the one
 * unavoidable cost of an incremental scan in a browser, and it is one metadata
 * round trip per file, not a read of the file.
 */

import { MediaError } from "@luma/media-core";
import { CancelledError } from "@luma/shared";
import type { EnumeratorPort, ScannedFile } from "@luma/library-core";
import { libraryKindOf } from "../internal/media-kind";
import { SecurityRefusal } from "../security/refusal";
import { joinLibraryLocation } from "../security/paths";
import type { DirectoryHandleLike, DirectoryRoots } from "./roots";

/** Deepest directory nesting a walk will descend. See the header. */
export const MAX_WALK_DEPTH = 32;

/** Most entries a walk will visit in one scan. See the header. */
export const MAX_WALK_ENTRIES = 500_000;

export interface WebEnumeratorOptions {
  /** Where `walk(root)` finds the handle it was given, and where picks register. */
  readonly roots: DirectoryRoots;
  readonly maxDepth?: number;
  readonly maxEntries?: number;
}

export class WebDirectoryEnumerator implements EnumeratorPort {
  private readonly roots: DirectoryRoots;
  private readonly maxDepth: number;
  private readonly maxEntries: number;

  constructor(options: WebEnumeratorOptions) {
    this.roots = options.roots;
    this.maxDepth = options.maxDepth ?? MAX_WALK_DEPTH;
    this.maxEntries = options.maxEntries ?? MAX_WALK_ENTRIES;
  }

  walk(
    root: string,
    options: { readonly signal: AbortSignal; readonly caseInsensitive: boolean },
  ): AsyncIterable<ScannedFile> {
    return this.walkRoot(root, options.signal);
  }

  private async *walkRoot(root: string, signal: AbortSignal): AsyncGenerator<ScannedFile> {
    await this.roots.ready();
    const handle = this.roots.rootFor(root);
    if (handle === undefined) {
      // Not registered means the folder was added in another session, or the
      // caller invented a root. Both are bugs rather than user errors, and a
      // silent empty walk would be read by the diff as "every file is gone".
      throw new SecurityRefusal(
        "malformed",
        "This library folder is not available in this session; add it again to scan it.",
      );
    }

    const access = await this.roots.permissionState(root);
    if (access === "prompt" || access === "denied") {
      throw new MediaError(
        "permission",
        "Folder read permission needs to be granted again before scanning.",
        {
          details: {
            reason:
              access === "prompt" ? "folder-permission-prompt" : "folder-permission-denied",
            location: root,
          },
        },
      );
    }

    const stack: Frame[] = [{ handle, prefix: root, depth: 0 }];
    let visited = 0;

    let frame = stack.pop();
    while (frame !== undefined) {
      if (frame.depth > this.maxDepth) {
        throw new SecurityRefusal(
          "oversize",
          `This folder nests deeper than ${this.maxDepth} levels, which Luma does not walk.`,
        );
      }

      for await (const entry of frame.handle.values()) {
        if (signal.aborted) throw new CancelledError("The scan was cancelled.");

        visited += 1;
        if (visited > this.maxEntries) {
          throw new SecurityRefusal(
            "oversize",
            `This folder holds more than ${this.maxEntries} entries, which Luma does not scan in one pass.`,
          );
        }

        // Throws on a name that is not a single path component — see the header.
        const location = joinLibraryLocation(frame.prefix, entry.name);

        if (entry.kind === "directory") {
          stack.push({ handle: entry, prefix: location, depth: frame.depth + 1 });
          continue;
        }

        const kind = libraryKindOf(entry.name);
        // Not media, not an image, not anything the library stores: a `.nfo`, a
        // `.srt` beside a film, a `.part` file being downloaded. `diffScan`
        // would report each one as skipped, which would bury the locations it
        // *cannot* store (a `blob:` URL, a non-absolute path) in noise.
        if (kind === undefined) continue;

        const file = await entry.getFile();
        yield { location, size: file.size, modifiedAt: file.lastModified, kind };
      }

      frame = stack.pop();
    }
  }
}

interface Frame {
  readonly handle: DirectoryHandleLike;
  readonly prefix: string;
  readonly depth: number;
}
