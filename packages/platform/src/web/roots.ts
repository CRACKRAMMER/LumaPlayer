/**
 * Directory roots and persisted single-file handles for the browser File System
 * Access API.
 */

import type { FileSystemFileHandleLike } from "@luma/media-core";
import { contentId } from "@luma/shared";
import type { FolderAccessState } from "../adapter";
import { isSinglePathSegment } from "../security/paths";
import type { WebHandleStore } from "./handle-store";

export const WEB_ROOT_PREFIX = "/@luma-fsa";

/** Optional permission & lookup methods present on real FSA handles. */
interface HandlePermissionMethods {
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
  isSameEntry?(other: unknown): Promise<boolean>;
}

/** The subset of `FileSystemDirectoryHandle` this package relies on. */
export interface DirectoryHandleLike extends HandlePermissionMethods {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterableIterator<FileSystemFileHandleLike | DirectoryHandleLike>;
  getDirectoryHandle?(name: string): Promise<DirectoryHandleLike>;
  getFileHandle?(name: string): Promise<FileSystemFileHandleLike>;
}

type ExtendedFileHandle = FileSystemFileHandleLike & HandlePermissionMethods;

const FALLBACK_NAME = "folder";
const MAX_PERSISTED_FILE_HANDLES = 200;

export interface DirectoryRootsOptions {
  /** Optional IndexedDB handle store so granted folders & files survive page reloads. */
  readonly store?: WebHandleStore;
}

export class DirectoryRoots {
  private readonly handles = new Map<string, DirectoryHandleLike>();
  private readonly fileHandles = new Map<string, ExtendedFileHandle>();
  private readonly store: WebHandleStore | undefined;
  private minted = 0;
  private fileMinted = 0;
  private hydratePromise: Promise<void> | undefined;

  constructor(options: DirectoryRootsOptions = {}) {
    this.store = options.store;
  }

  /** Whether a backing handle store is configured and supports handle cloning. */
  get persistsHandles(): boolean {
    return this.store?.supported === true;
  }

  /** The roots currently registered, in the order they were added. */
  get locations(): readonly string[] {
    return [...this.handles.keys()];
  }

  /** Hydrate any persisted directory and file handles once at startup. Idempotent. */
  ready(): Promise<void> {
    if (this.store === undefined) return Promise.resolve();
    if (this.hydratePromise !== undefined) return this.hydratePromise;
    const loadFiles =
      typeof this.store.loadAllFiles === "function"
        ? this.store.loadAllFiles()
        : Promise.resolve([]);
    this.hydratePromise ??= Promise.all([this.store.loadAll(), loadFiles])
      .then(([roots, files]) => {
        for (const row of roots) {
          if (!this.handles.has(row.location)) {
            this.handles.set(row.location, row.handle);
          }
        }
        for (const row of files) {
          if (!this.fileHandles.has(row.id)) {
            this.fileHandles.set(row.id, row.handle as ExtendedFileHandle);
          }
        }
      })
      .catch(() => undefined);
    return this.hydratePromise;
  }

  /**
   * Synchronously register a handle (kept for existing synchronous callers/tests).
   * Prefer `registerAsync()` in UI flows so hydration completes and `isSameEntry`
   * deduplicates re-added folders cleanly.
   */
  register(handle: DirectoryHandleLike): string {
    const location = this.allocateRootLocation(handle.name);
    this.handles.set(location, handle);
    if (this.store !== undefined) {
      void this.store.save(location, handle).catch(() => undefined);
    }
    return location;
  }

  /**
   * Race-free async registration: awaits store hydration, reuses an existing
   * root when `isSameEntry()` matches, and awaits persistence before returning.
   */
  async registerAsync(handle: DirectoryHandleLike): Promise<string> {
    await this.ready();
    for (const [existingLocation, existingHandle] of this.handles) {
      try {
        if (
          typeof existingHandle.isSameEntry === "function" &&
          (await existingHandle.isSameEntry(handle))
        ) {
          this.handles.set(existingLocation, handle);
          if (this.store !== undefined) {
            await this.store.save(existingLocation, handle);
          }
          return existingLocation;
        }
      } catch {
        // Ignore broken handle comparisons and continue.
      }
    }
    const location = this.allocateRootLocation(handle.name);
    this.handles.set(location, handle);
    if (this.store !== undefined) {
      await this.store.save(location, handle);
    }
    return location;
  }

  private allocateRootLocation(rawName: string): string {
    const name = isSinglePathSegment(rawName) ? rawName : FALLBACK_NAME;
    let location = `${WEB_ROOT_PREFIX}/${name}`;
    while (this.handles.has(location)) {
      this.minted += 1;
      location = `${WEB_ROOT_PREFIX}/${name} (${this.minted})`;
    }
    return location;
  }

  /** Remove one root from memory and from the backing handle store. */
  async forget(location: string): Promise<void> {
    await this.ready();
    await this.store?.remove(location);
    this.handles.delete(location);
  }

  /** Clear every directory and file handle from both memory and persistence. */
  async clearAll(): Promise<void> {
    await this.ready();
    await this.store?.clear();
    this.handles.clear();
    this.fileHandles.clear();
  }

  /** The handle a `walk(root)` call was given, or `undefined` if it is not registered. */
  rootFor(root: string): DirectoryHandleLike | undefined {
    return this.handles.get(root);
  }

  /** Report the permission state for a folder root or a file inside it. */
  async permissionState(location: string): Promise<FolderAccessState> {
    await this.ready();
    const root = this.longestRootFor(location);
    if (root === undefined) return "missing";
    const handle = this.handles.get(root);
    if (handle === undefined) return "missing";
    return queryHandlePermission(handle);
  }

  /** Ask the browser to re-grant read access for a persisted folder handle. */
  async requestPermission(location: string): Promise<boolean> {
    await this.ready();
    const root = this.longestRootFor(location);
    if (root === undefined) return false;
    const handle = this.handles.get(root);
    if (handle === undefined) return false;
    return requestHandlePermission(handle);
  }

  /**
   * Walk a location back to the handle that holds it.
   *
   * Returns `undefined` (never throws `NotAllowedError`) when permission has
   * lapsed to `"prompt"` or `"denied"`, allowing callers to inspect
   * `permissionState()` and present one-click re-grant recovery.
   */
  async resolve(
    location: string,
  ): Promise<FileSystemFileHandleLike | DirectoryHandleLike | undefined> {
    await this.ready();
    const root = this.longestRootFor(location);
    if (root === undefined) return undefined;

    const handle = this.handles.get(root);
    if (handle === undefined) return undefined;

    const rest = location
      .slice(root.length)
      .split("/")
      .filter((segment) => segment !== "");
    if (rest.length === 0) return handle;

    let current: FileSystemFileHandleLike | DirectoryHandleLike = handle;
    for (let i = 0; i < rest.length; i += 1) {
      const segment = rest[i]!;
      const isLast = i === rest.length - 1;
      if (current.kind !== "directory") return undefined;
      try {
        const next = await findEntry(current, segment, isLast);
        if (next === undefined) return undefined;
        current = next;
      } catch {
        // `NotAllowedError` / `NotFoundError` — return undefined cleanly.
        return undefined;
      }
    }
    return current;
  }

  /** Resolve a location under a granted folder straight to a readable `File`. */
  async resolveFile(location: string): Promise<File | undefined> {
    const entry = await this.resolve(location);
    if (entry === undefined || entry.kind !== "file") return undefined;
    try {
      return await entry.getFile();
    } catch {
      return undefined;
    }
  }

  // --- Persisted single-file handles (picker + drag-and-drop) --------------

  /** Persist a single `FileSystemFileHandle` and return its collision-free handle id. */
  async registerFileHandle(handle: FileSystemFileHandleLike): Promise<string | undefined> {
    await this.ready();
    const extHandle = handle as ExtendedFileHandle;
    for (const [existingId, existing] of this.fileHandles) {
      try {
        if (typeof existing.isSameEntry === "function" && (await existing.isSameEntry(extHandle))) {
          this.fileHandles.set(existingId, extHandle);
          if (this.store !== undefined && typeof this.store.saveFile === "function") {
            await this.store.saveFile(existingId, extHandle);
          }
          return existingId;
        }
      } catch {
        // Continue checking remaining handles.
      }
    }

    let id = `handle:${contentId(handle.name)}`;
    while (this.fileHandles.has(id)) {
      this.fileMinted += 1;
      id = `handle:${contentId(`${handle.name}#${this.fileMinted}:${Date.now()}`)}`;
    }

    this.fileHandles.set(id, extHandle);
    if (this.fileHandles.size > MAX_PERSISTED_FILE_HANDLES) {
      const oldestKey = this.fileHandles.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== id) {
        this.fileHandles.delete(oldestKey);
        if (this.store !== undefined && typeof this.store.removeFile === "function") {
          void this.store.removeFile(oldestKey).catch(() => undefined);
        }
      }
    }
    if (this.store !== undefined && typeof this.store.saveFile === "function") {
      await this.store.saveFile(id, extHandle);
    }
    return id;
  }

  async fileHandlePermissionState(id: string): Promise<FolderAccessState> {
    await this.ready();
    const handle = this.fileHandles.get(id);
    if (handle === undefined) return "missing";
    return queryHandlePermission(handle);
  }

  async requestFileHandlePermission(id: string): Promise<boolean> {
    await this.ready();
    const handle = this.fileHandles.get(id);
    if (handle === undefined) return false;
    return requestHandlePermission(handle);
  }

  async resolveFileHandle(id: string): Promise<File | undefined> {
    await this.ready();
    const handle = this.fileHandles.get(id);
    if (handle === undefined) return undefined;
    try {
      return await handle.getFile();
    } catch {
      return undefined;
    }
  }

  /** Forget every in-memory handle (preserving persisted handles across reloads). */
  clear(): void {
    this.handles.clear();
    this.fileHandles.clear();
    this.hydratePromise = undefined;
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

async function queryHandlePermission(handle: HandlePermissionMethods): Promise<FolderAccessState> {
  if (typeof handle.queryPermission !== "function") return "granted";
  try {
    const state = await handle.queryPermission({ mode: "read" });
    return state === "granted" || state === "prompt" || state === "denied" ? state : "prompt";
  } catch {
    return "prompt";
  }
}

async function requestHandlePermission(handle: HandlePermissionMethods): Promise<boolean> {
  if (typeof handle.requestPermission !== "function") return true;
  try {
    const state = await handle.requestPermission({ mode: "read" });
    return state === "granted";
  } catch {
    return false;
  }
}

/**
 * Look up one direct child entry by name.
 * Prefers O(1) `getFileHandle` / `getDirectoryHandle` when provided by the
 * browser's real `FileSystemDirectoryHandle`, falling back to `values()`.
 */
async function findEntry(
  directory: DirectoryHandleLike,
  name: string,
  preferFile: boolean,
): Promise<FileSystemFileHandleLike | DirectoryHandleLike | undefined> {
  if (preferFile && typeof directory.getFileHandle === "function") {
    try {
      return await directory.getFileHandle(name);
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === "NotAllowedError") {
        return undefined;
      }
      if (typeof directory.getDirectoryHandle === "function") {
        try {
          return await directory.getDirectoryHandle(name);
        } catch {
          return undefined;
        }
      }
      return undefined;
    }
  }
  if (!preferFile && typeof directory.getDirectoryHandle === "function") {
    try {
      return await directory.getDirectoryHandle(name);
    } catch {
      return undefined;
    }
  }
  for await (const entry of directory.values()) {
    if (entry.name === name) return entry;
  }
  return undefined;
}
