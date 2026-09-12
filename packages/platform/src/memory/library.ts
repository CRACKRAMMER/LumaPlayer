/**
 * The memory backend's file tree (§ 五十).
 *
 * A `Map` from absolute location to a node, with children derived by prefix.
 * It is the whole "filesystem" the in-memory adapter has, and it exists so that
 * every layer above it — the scanner, the diff, the library service, the
 * showcase — can run a real walk with no filesystem, no mocks and no async
 * timing.
 *
 * ## Locations, and why the tree takes them literally
 *
 * A location is a `/`-separated absolute path, and this tree neither canonicalises
 * nor expands anything: `library-core` owns canonicalisation, and a fake that
 * quietly normalised `~/x` would hide the caller bug it is there to expose.
 * `librarySourceFromLocation` accepts `file:`, `http:` and `https:` as well, so a
 * tree may hold URL entries — a scan of a "remote" folder is a thing tests do.
 *
 * ## Deterministic by default
 *
 * `addFile` fills in a size and a modification time, and both are *fixed*
 * constants. That is the one design decision here worth stating: `diffScan`
 * decides "changed" from `(size, modifiedAt)`, so a default that read
 * `Date.now()` would make every file look rewritten on every scan, and a test
 * about incremental scanning would fail for a reason that has nothing to do with
 * the code under test. A caller that *wants* a change passes one.
 *
 * ## Removal, and the unmounted drive
 *
 * Removing a file's entry is how "the file is gone" is simulated; removing a
 * folder's *root* entry makes `walk` yield nothing at all, which is the unmounted
 * drive — the case where a scan must mark files missing rather than delete them.
 */

/** What a node in the tree is. */
export type MemoryNodeKind = "file" | "directory";

export interface MemoryNode {
  readonly kind: MemoryNodeKind;
  /** Absolute, `/`-separated. Stored exactly as given. */
  readonly location: string;
  /** Files only. Always present for a file — see the header on determinism. */
  readonly size?: number;
  readonly modifiedAt?: number;
}

export interface MemoryFileOptions {
  readonly size?: number;
  readonly modifiedAt?: number;
}

/**
 * The size a file gets when the caller does not care.
 *
 * Not zero: `diffScan` treats a `size` of `undefined` as "the walk could not
 * tell", and a *zero* is a legitimate size for an empty file. 1 MiB is just an
 * ordinary non-empty file, which is what a fixture usually means.
 */
export const MEMORY_DEFAULT_SIZE = 1024 * 1024;

/**
 * The modification time a file gets when the caller does not care.
 *
 * The epoch, deliberately: it is before any plausible `probedAt`, so the
 * "written after the last probe" rule in `scan-diff.ts` never fires for a
 * fixture, and it is the same value on every run.
 */
export const MEMORY_DEFAULT_MODIFIED_AT = 0;

export class MemoryFileTree {
  private readonly nodes = new Map<string, MemoryNode>();

  /** How many nodes the tree holds. Directories included. */
  get size(): number {
    return this.nodes.size;
  }

  /** Every location in the tree, sorted, files and directories alike. */
  get locations(): readonly string[] {
    return [...this.nodes.keys()].sort(compareLocations);
  }

  addFile(location: string, options: MemoryFileOptions = {}): MemoryNode {
    const node: MemoryNode = {
      kind: "file",
      location: normalise(location),
      size: options.size ?? MEMORY_DEFAULT_SIZE,
      modifiedAt: options.modifiedAt ?? MEMORY_DEFAULT_MODIFIED_AT,
    };
    this.nodes.set(node.location, node);
    return node;
  }

  addDirectory(location: string): MemoryNode {
    const node: MemoryNode = { kind: "directory", location: normalise(location) };
    this.nodes.set(node.location, node);
    return node;
  }

  /**
   * Add a file, creating every directory above it.
   *
   * The convenience a fixture wants: a test that says "there is a file here"
   * should not also have to list the folders on the way, and a walk that starts
   * at a root with no directory entry of its own still works — the roots
   * `MemoryEnumerator` is given are locations, not necessarily nodes.
   */
  addPath(location: string, options: MemoryFileOptions = {}): MemoryNode {
    const normalised = normalise(location);
    for (const directory of ancestorsOf(normalised)) {
      if (!this.nodes.has(directory)) this.addDirectory(directory);
    }
    return this.addFile(normalised, options);
  }

  /** Remove a node, and everything under it when it is a directory. */
  remove(location: string): number {
    const normalised = normalise(location);
    let removed = 0;
    for (const key of [...this.nodes.keys()]) {
      if (key === normalised || key.startsWith(`${normalised}/`)) {
        this.nodes.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  has(location: string): boolean {
    return this.nodes.has(normalise(location));
  }

  get(location: string): MemoryNode | undefined {
    return this.nodes.get(normalise(location));
  }

  /** The direct children of a directory, sorted. Files and subdirectories alike. */
  childrenOf(directory: string): readonly MemoryNode[] {
    const prefix = `${normalise(directory)}/`;
    const children: MemoryNode[] = [];
    for (const [location, node] of this.nodes) {
      if (!location.startsWith(prefix)) continue;
      // Direct only: a grandchild's remainder contains a separator.
      if (location.slice(prefix.length).includes("/")) continue;
      children.push(node);
    }
    return children.sort((left, right) => compareLocations(left.location, right.location));
  }

  /** Every *file* under a directory, at any depth, sorted. */
  filesUnder(directory: string): readonly MemoryNode[] {
    const prefix = `${normalise(directory)}/`;
    const files: MemoryNode[] = [];
    for (const [location, node] of this.nodes) {
      if (node.kind !== "file") continue;
      if (location !== normalise(directory) && !location.startsWith(prefix)) continue;
      files.push(node);
    }
    return files.sort((left, right) => compareLocations(left.location, right.location));
  }

  /** Every file in the tree, sorted. */
  files(): readonly MemoryNode[] {
    return [...this.nodes.values()]
      .filter((node) => node.kind === "file")
      .sort((left, right) => compareLocations(left.location, right.location));
  }

  clear(): void {
    this.nodes.clear();
  }
}

/**
 * Order two locations.
 *
 * Byte order, not `localeCompare`: this is the order a walk yields and a test
 * asserts, and a locale-dependent order would make the same fixture produce
 * different sequences on two machines. The same reasoning as
 * `internal/ordering.ts`.
 */
export function compareLocations(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Trailing separators are stripped; nothing else is touched. See the header. */
function normalise(location: string): string {
  const trimmed = location.trim();
  if (trimmed === "") {
    throw new Error("A memory file tree location cannot be empty.");
  }
  return trimmed.replace(/\/+$/, "") || "/";
}

/** Every directory above a location, outermost first. `"/a/b/c"` → `"/a", "/a/b"`. */
function ancestorsOf(location: string): readonly string[] {
  const segments = location.split("/").filter((segment) => segment !== "");
  const ancestors: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    ancestors.push(`/${segments.slice(0, index).join("/")}`);
  }
  return ancestors;
}
