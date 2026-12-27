/**
 * A scanned library folder (§ 二十九 "Add Library Folder").
 *
 * The id is derived from the canonical path rather than allocated, for the same
 * reason item ids are: adding `~/Videos` twice must not produce two roots that
 * then scan the same files and disagree about `lastScanAt`. It also means the
 * folder's identity survives a settings export and re-import.
 *
 * `caseInsensitive` is recorded per folder rather than inferred. Only the
 * platform layer knows what a volume is — on Linux a path can live on a
 * case-sensitive ext4 root and a case-insensitive mounted share at the same time
 * — and getting it wrong either merges two real files or duplicates one. It is
 * therefore a property of the folder, decided when the folder is added, and it
 * flows into every path canonicalisation under that folder.
 */

import { contentId } from "@luma/shared";
import type { Clock } from "./clock";
import { canonicalFilePath } from "./media-item";

export interface LibraryFolder {
  readonly id: string;
  /** Canonical absolute path of the root. */
  readonly path: string;
  /** Display name; the basename by default, renameable by the user. */
  readonly name: string;
  readonly addedAt: number;
  /** When a scan of this folder last completed. Drives the incremental scan. */
  readonly lastScanAt?: number;
  /** Items the last scan found, for the folder row's subtitle. */
  readonly lastScanItemCount?: number;
  /** Whether paths under this root distinguish case. */
  readonly caseInsensitive: boolean;
}

export interface LibraryFolderInit {
  readonly name?: string;
  readonly caseInsensitive?: boolean;
  readonly lastScanAt?: number;
  readonly lastScanItemCount?: number;
}

/**
 * Build a folder root from a path.
 *
 * Returns `undefined` for an empty path rather than fabricating one: a folder
 * whose root is `""` would make every path look like it is inside it.
 */
export function libraryFolderFromPath(
  path: string,
  clock: Clock,
  init: LibraryFolderInit = {},
): LibraryFolder | undefined {
  const canonical = canonicalFilePath(path, { caseInsensitive: init.caseInsensitive ?? false });
  if (canonical === "" || canonical === "." || canonical === "..") return undefined;

  const name = init.name?.trim();
  return {
    id: `folder:${contentId(canonical)}`,
    path: canonical,
    name: name === undefined || name === "" ? folderNameFromPath(canonical) : name,
    addedAt: clock(),
    caseInsensitive: init.caseInsensitive ?? false,
    ...(init.lastScanAt === undefined ? {} : { lastScanAt: init.lastScanAt }),
    ...(init.lastScanItemCount === undefined ? {} : { lastScanItemCount: init.lastScanItemCount }),
  };
}

/**
 * The last path segment, or the whole path when there is none.
 *
 * A root (`/`) keeps its own path as the name: rendering an empty folder row in
 * the sidebar gives the user nothing to click on.
 */
export function folderNameFromPath(path: string): string {
  const trimmed = path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
  const segments = trimmed.split("/");
  const last = segments[segments.length - 1] ?? "";
  return last === "" ? path : last;
}

/** Record a completed scan. Called once per scan, at the end. */
export function markFolderScanned(
  folder: LibraryFolder,
  result: { at: number; itemCount: number },
): LibraryFolder {
  return {
    ...folder,
    lastScanAt: result.at,
    lastScanItemCount: result.itemCount,
  };
}

/**
 * Whether a path is inside a folder root.
 *
 * Segment-aware rather than a `startsWith`: `/media/videos-old` starts with
 * `/media/videos` as a string but is a different directory, and treating it as
 * inside would make a scan of the library rewrite items that do not belong to it.
 */
export function isInsideFolder(folder: LibraryFolder, path: string): boolean {
  const root = canonicalFilePath(folder.path, { caseInsensitive: folder.caseInsensitive });
  const candidate = canonicalFilePath(path, { caseInsensitive: folder.caseInsensitive });
  if (root === "" || candidate === "") return false;
  if (candidate === root) return true;
  // A root of `/` or `C:/` already ends in the separator, and `//x` would match nothing.
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return candidate.startsWith(prefix);
}
