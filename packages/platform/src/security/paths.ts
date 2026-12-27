/**
 * Path guards (§ 66 "Path traversal").
 *
 * ## Where traversal can actually happen in this package
 *
 * The web enumerator builds a location for every file it walks by appending the
 * entries a `FileSystemDirectoryHandle` reports to the root the user picked.
 * That is a join of *directories the browser gave us* with *names they report*,
 * and the only reason it is not obviously safe is that the names come from a
 * handle implementation this package does not own. A real filesystem cannot
 * produce a name containing `/` or a NUL, so a handle that does is either
 * broken or hostile — and both mean the walk must stop rather than produce a
 * location that leaves the root.
 *
 * The rule is therefore: **a segment is refused if it is not a single path
 * component**, and the refusal is loud. Skipping the entry instead would make a
 * file that exists look like a file that does not, which is the failure mode
 * `diffScan` spends its whole header arguing against.
 *
 * ## What is deliberately not here
 *
 * No symlink resolution and no `realpath`. `library-core`'s canonicalisation is
 * lexical on purpose (see `media-item.ts`), and a platform layer that resolved
 * links would produce identities that disagree with the library's. This module
 * only ever answers "is this string shaped like a thing we can join onto a
 * root", never "where does this actually point".
 */

import { schemeOf } from "@luma/media-core";
import { redactPath } from "@luma/shared";
import { SecurityRefusal } from "./refusal";

/** Characters that end a path component wherever the filesystem is. */
const SEPARATORS = /[/\\]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Whether a string is a single path component.
 *
 * `.` and `..` are refused as well as separators and ASCII control characters:
 * they are the traversal, not an accident. So is a leading or trailing space,
 * which the Windows API strips and therefore turns `"a.mkv "` into a
 * *different* file than the one named.
 */
export function isSinglePathSegment(segment: string): boolean {
  if (segment === "" || segment === "." || segment === "..") return false;
  if (SEPARATORS.test(segment)) return false;
  if (CONTROL_CHARS.test(segment)) return false;
  if (segment.trim() !== segment) return false;
  return true;
}

/**
 * Join a location under a root, refusing anything that is not a component.
 *
 * The root is not re-validated: it came from a picker and was canonicalised
 * when the folder was added. The segments did not — they arrive one directory
 * entry at a time — so they are the ones checked.
 */
export function joinLibraryLocation(root: string, ...segments: readonly string[]): string {
  const trimmedRoot = root.replace(/[/\\]+$/, "");
  if (trimmedRoot === "") {
    throw new SecurityRefusal("malformed", "A library location was joined onto an empty root.");
  }

  let location = trimmedRoot;
  for (const segment of segments) {
    if (!isSinglePathSegment(segment)) {
      throw new SecurityRefusal(
        "traversal",
        "A directory entry reported a name that is not a single path component, so the walk was stopped.",
        { redacted: redactPath(segment) },
      );
    }
    location += `/${segment}`;
  }
  return location;
}

/**
 * Whether a location is an absolute filesystem path.
 *
 * Scheme-less and rooted: `/x`, `//server/share/x` (a UNC path) or `C:\x`. A
 * `file:` URL is *not* one — callers that hold one run it through
 * `canonicalFilePath` first, which is media-core's job and already handles the
 * `file:///C:/x` and `file://server/share/x` spellings correctly.
 */
export function isAbsoluteFilesystemPath(location: string): boolean {
  const value = location.trim();
  if (value === "" || CONTROL_CHARS.test(value) || schemeOf(value) !== undefined) return false;
  if (value.startsWith("/")) return true;
  if (value.startsWith("\\\\")) {
    const rest = value.slice(2).split(/[\\/]/).filter(Boolean);
    return rest.length >= 2;
  }
  return /^[a-zA-Z]:[/\\]/.test(value);
}

/**
 * Validate a path that is about to be handed to the operating system.
 *
 * Used by `revealInFolder`, which passes the string to a shell that will
 * happily open *anything* — including a URL, which is how "reveal in folder"
 * becomes "open an attacker's page". Only absolute, scheme-less paths pass.
 *
 * ## What this guard is, and is not
 *
 * It guards *shape*: absolute, no scheme, not empty. It cannot guard
 * *provenance* — it cannot tell a real path from a string that merely looks like
 * one — and the web backend is where that distinction lives. A browser library's
 * locations are path-shaped by construction (`web/roots.ts` explains why they
 * have to be: a location with a scheme cannot be stored by the library at all).
 * What keeps them away from the operating system is that the web adapter has no
 * `revealInFolder` to call: the capability is `false` and the method throws
 * `UnsupportedOperationError`. A guard here that tried to recognise the pseudo
 * root by its prefix would be a prefix check standing in for a capability check,
 * which is weaker and easier to defeat.
 */
export function assertRevealablePath(location: string): string {
  const value = location.trim();
  if (value === "") {
    throw new SecurityRefusal("malformed", "There is no path to reveal.");
  }
  if (CONTROL_CHARS.test(value)) {
    throw new SecurityRefusal("malformed", "The path contains invalid control characters.", {
      redacted: redactPath(value),
    });
  }
  if (schemeOf(value) !== undefined) {
    throw new SecurityRefusal(
      "scheme",
      "Only a local path can be revealed in the file manager; a URL or a browser handle cannot.",
      { redacted: redactPath(value) },
    );
  }
  if (!isAbsoluteFilesystemPath(value)) {
    throw new SecurityRefusal(
      "relative",
      "Only an absolute path can be revealed in the file manager.",
      { redacted: redactPath(value) },
    );
  }
  if (value.split(SEPARATORS).includes("..")) {
    throw new SecurityRefusal(
      "traversal",
      "A path containing parent-directory segments cannot be revealed.",
      { redacted: redactPath(value) },
    );
  }
  return value;
}
