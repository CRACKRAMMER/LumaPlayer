/**
 * The comparators a backend needs that `library-core` does not export.
 *
 * Almost every order in this package comes from the domain — `compareItems`,
 * `compareProgress`, `compareHistory`, `comparePlaylists`. They live there
 * because they *are* domain rules, and re-deriving one here would be the
 * second opinion that drifts.
 *
 * `listFolders` is the exception: it promises "by path" and the reference
 * implementation writes the comparison inline (`memory.ts`). Two backends that
 * each wrote their own would agree today, on ASCII paths, and disagree the
 * first time a folder name needed locale collation — so the tie-break is
 * spelled out once, here, and both use it. Byte order rather than
 * `localeCompare`, because this is an ordering *within* a library that the user
 * reordered by choosing folders, not a list they read alphabetically, and byte
 * order is the one answer every backend can produce identically.
 */

import type { LibraryFolder } from "@luma/library-core";

export function compareFoldersByPath(a: LibraryFolder, b: LibraryFolder): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}
