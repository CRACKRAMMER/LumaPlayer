/**
 * Directory roots, and the location vocabulary the web library uses.
 *
 * ## The problem this file solves
 *
 * The library is built on *locations*: `LibraryFolder.path` is one, every item's
 * identity is derived from one, and `librarySourceFromLocation` decides from its
 * shape whether a row can be stored at all. The File System Access API gives us
 * a `FileSystemDirectoryHandle` — an object, not a location.
 *
 * So a web library needs two things: a stable location to hang the handle on,
 * and a way back from a location to the handle.
 *
 * ## Why the root looks like a path
 *
 * A location that is a URL cannot be stored by `librarySourceFromLocation` — it
 * accepts only `file:`, `http:` and `https:` — so a pseudo-root such as
 * `fsa:/Videos` would make *every file under it* unstorable, and the scan would
 * report the whole folder as skipped. The root is therefore path-shaped:
 *
 *     /@luma-fsa/Videos/Season 1/Episode 2.mkv
 *
 * This is not an OS path, and the comments in this file are the only thing
 * saying so, so here it is plainly: **a location under this prefix names a
 * handle in this session's registry, and nothing else.** It is never handed to
 * the operating system and never expanded into something that could be:
 *
 *  - the desktop's `revealInFolder` is not reachable from a web adapter at all
 *    (the capability is `false` and the method throws `UnsupportedOperationError`),
 *  - `security/paths.ts` refuses anything that is not absolute and scheme-less,
 *    which these are, so its guard is *shape*, not provenance — see the note
 *    there about why provenance is the adapter's job.
 *
 * The `@luma-fsa` segment is deliberately not a plausible real directory name at
 * a filesystem root. That is not a security boundary — it is a collision
 * avoidance measure for the one case a real path *could* end up here, which is a
 * library profile synced between the web build and the desktop one.
 *
 * ## Handles do not survive a reload
 *
 * Nothing here persists a handle: IndexedDB can clone one, but the permission
 * attached to it does not travel, and a library full of rows that cannot be
 * opened is worse than a library that asks the user to re-pick the folder. The
 * registry is per-session, `clear()` exists for `dispose()`, and the folder
 * record a scan writes stays usable on the next visit *once the user re-adds the
 * folder* — at which point the root may be re-minted under a different suffix.
 * Persisting handles (and re-requesting permission on load) is a feature with
 * its own UI, and it is not implemented here.
 */

import type { FileSystemFileHandleLike } from "@luma/media-core";
import { isSinglePathSegment } from "../security/paths";

/**
 * The prefix every web root starts with. See the header.
 *
 * Exported so that a caller can *recognise* one — the one legitimate use is a
 * UI that explains "this folder lives in your browser" — and never so that one
 * can be constructed by hand.
 */
export const WEB_ROOT_PREFIX = "/@luma-fsa";

/** The subset of `FileSystemDirectoryHandle` this package relies on. */
export interface DirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  /**
   * The entries in this directory.
   *
   * `AsyncIterableIterator` rather than `FileSystemDirectoryHandle.values()`'s
   * exact type so a test — and any implementation that yields the same shape —
   * can supply one without the DOM.
   */
  values(): AsyncIterableIterator<FileSystemFileHandleLike | DirectoryHandleLike>;
}

/** A name to fall back to when a handle reports one that cannot be a path segment. */
const FALLBACK_NAME = "folder";

export class DirectoryRoots {
  private readonly handles = new Map<string, DirectoryHandleLike>();
  private minted = 0;

  /** The roots currently registered, in the order they were added. */
  get locations(): readonly string[] {
    return [...this.handles.keys()];
  }

  /**
   * Register a handle and mint its root location.
   *
   * The name is validated as a single path segment before it becomes a
   * location: a handle implementation that reported `../` as a directory name
   * would otherwise produce a root that escapes its own tree, and every location
   * joined under it would inherit the problem. A name that fails is replaced
   * with a fixed one rather than refused, because the *user* did nothing wrong —
   * they picked a folder, and the walk still has to run.
   */
  register(handle: DirectoryHandleLike): string {
    const name = isSinglePathSegment(handle.name) ? handle.name : FALLBACK_NAME;
    let location = `${WEB_ROOT_PREFIX}/${name}`;
    // Two folders can share a name (`~/Videos` and `~/Backup/Videos`). Merging
    // them would merge two folder identities — and `isInsideFolder` would then
    // scope a scan to the wrong tree — so the second one gets a suffix.
    while (this.handles.has(location)) {
      this.minted += 1;
      location = `${WEB_ROOT_PREFIX}/${name} (${this.minted})`;
    }
    this.handles.set(location, handle);
    return location;
  }

  /** The handle a `walk(root)` call was given, or `undefined` if it is not registered. */
  rootFor(root: string): DirectoryHandleLike | undefined {
    return this.handles.get(root);
  }

  /**
   * Walk a location back to the handle that holds it.
   *
   * This is what playback needs: an item row carries a location, and to read the
   * bytes something has to turn it into a handle again. `undefined` means the
   * root is not registered in this session — the user has not re-granted the
   * folder, or the file was moved — and callers report it rather than retrying.
   *
   * The lookup descends one segment at a time, so it can only ever return an
   * entry *under* a registered root: a location that escapes the root's tree
   * cannot be constructed here even if one were somehow stored, because every
   * segment is checked by `joinLibraryLocation`'s rule as it is read.
   */
  async resolve(location: string): Promise<FileSystemFileHandleLike | DirectoryHandleLike | undefined> {
    const root = this.longestRootFor(location);
    if (root === undefined) return undefined;

    const handle = this.handles.get(root);
    if (handle === undefined) return undefined;

    const rest = location.slice(root.length).split("/").filter((segment) => segment !== "");
    let current: FileSystemFileHandleLike | DirectoryHandleLike = handle;
    for (const segment of rest) {
      if (current.kind !== "directory") return undefined;
      const next = await findEntry(current, segment);
      if (next === undefined) return undefined;
      current = next;
    }
    return current;
  }

  /** Forget every handle. Called by the adapter's `dispose`. */
  clear(): void {
    this.handles.clear();
  }

  /** The longest registered root that contains a location, segment-aware. */
  private longestRootFor(location: string): string | undefined {
    let best: string | undefined;
    for (const root of this.handles.keys()) {
      if (location !== root && !location.startsWith(`${root}/`)) continue;
      if (best === undefined || root.length > best.length) best = root;
    }
    return best;
  }
}

/** One entry by name, or `undefined` when the directory has no such entry. */
async function findEntry(
  directory: DirectoryHandleLike,
  name: string,
): Promise<FileSystemFileHandleLike | DirectoryHandleLike | undefined> {
  for await (const entry of directory.values()) {
    if (entry.name === name) return entry;
  }
  return undefined;
}
