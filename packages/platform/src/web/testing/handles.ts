/**
 * Fake `FileSystemDirectoryHandle`s, for the two web modules that walk them.
 *
 * This is test support, not adapter code, and it lives under `src` because both
 * the vitest project and the package's tsconfig are scoped to it — the same
 * reason `@luma/media-ui` keeps its harness in `src/testing/`.
 *
 * jsdom has no File System Access API and no way to grant it: `showDirectoryPicker`
 * is not implemented, and a real `FileSystemDirectoryHandle` cannot be
 * constructed. So the two modules whose *entire job* is to read a handle —
 * `web/roots.ts` (which turns one into a location and back) and
 * `web/enumerator.ts` (which walks one) — would otherwise be untestable, and the
 * traversal and depth guards they carry would be unverifiable assertions in a
 * comment.
 *
 * What is faked is the *handle*, not the rules: the values handed to those
 * modules are exactly the shape the API reports, including the hostile ones
 * (`..`, a name with a separator) a broken or malicious implementation could
 * report, because those are precisely what the guards exist for.
 */

import type { FileSystemFileHandleLike } from "@luma/media-core";
import type { DirectoryHandleLike } from "../roots";

/** A directory whose entries are given, in the order given. */
export class FakeDirectory implements DirectoryHandleLike {
  readonly kind = "directory" as const;
  readonly name: string;
  readonly entries: readonly (FakeDirectory | FakeFile)[];

  constructor(name: string, entries: readonly (FakeDirectory | FakeFile)[] = []) {
    this.name = name;
    this.entries = entries;
  }

  /**
   * The entries, as an async iterator.
   *
   * `values()` is what the real API returns, so this is what the walk consumes —
   * an array would let a test pass against a synchronous iteration the browser
   * does not have.
   */
  values(): AsyncIterableIterator<FileSystemFileHandleLike | DirectoryHandleLike> {
    return iterate(this.entries);
  }

  /** Find a direct child by name, the way `roots.resolve` does. */
  child(name: string): FakeDirectory | FakeFile | undefined {
    return this.entries.find((entry) => entry.name === name);
  }
}

/** A file whose `getFile()` answers the metadata the walk fingerprints. */
export class FakeFile implements FileSystemFileHandleLike {
  readonly kind = "file" as const;
  readonly name: string;
  readonly size: number;
  readonly modifiedAt: number;
  /** Whether `getFile()` refuses, as a revoked handle does. */
  readonly unreadable: boolean;

  constructor(
    name: string,
    options: { readonly size?: number; readonly modifiedAt?: number; readonly unreadable?: boolean } = {},
  ) {
    this.name = name;
    this.size = options.size ?? 1024;
    this.modifiedAt = options.modifiedAt ?? 0;
    this.unreadable = options.unreadable ?? false;
  }

  async getFile(): Promise<File> {
    if (this.unreadable) {
      throw new DOMException("The file could not be read.", "NotReadableError");
    }
    return new File([new Uint8Array(this.size)], this.name, { lastModified: this.modifiedAt });
  }

  queryPermission(): Promise<PermissionState> {
    return Promise.resolve(this.unreadable ? "denied" : "granted");
  }
}

/** Convenience for the common "a folder holding these" case. */
export function folder(name: string, ...entries: readonly (FakeDirectory | FakeFile)[]): FakeDirectory {
  return new FakeDirectory(name, entries);
}

/** Convenience for the common "a file here" case. */
export function file(name: string, size?: number, modifiedAt?: number): FakeFile {
  return new FakeFile(name, { size, modifiedAt });
}

/** A directory reporting entry names it was *given*, including impossible ones. */
export function hostileDirectory(name: string, entryNames: readonly string[]): FakeDirectory {
  return new FakeDirectory(
    name,
    entryNames.map((entry) => new FakeFile(entry)),
  );
}

async function* iterate(
  entries: readonly (FakeDirectory | FakeFile)[],
): AsyncIterableIterator<FileSystemFileHandleLike | DirectoryHandleLike> {
  for (const entry of entries) yield entry;
}
