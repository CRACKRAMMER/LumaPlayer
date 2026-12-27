/**
 * Persistent storage for File System Access API directory and single-file handles
 * (`luma-web-handles`).
 *
 * Kept in a dedicated IndexedDB database separate from `luma-library` so that:
 *  - browsers that do not support structured-cloning File System handles degrade
 *    cleanly to session-only handles without affecting library storage;
 *  - detaching a folder or clearing all data removes stored handles immediately.
 */

import type { FileSystemFileHandleLike } from "@luma/media-core";
import type { DirectoryHandleLike } from "./roots";

export const HANDLE_DB_NAME = "luma-web-handles";
export const HANDLE_DB_VERSION = 2;
export const HANDLE_STORE_NAME = "roots";
export const FILE_HANDLE_STORE_NAME = "files";

export interface PersistedDirectoryRoot {
  readonly location: string;
  readonly handle: DirectoryHandleLike;
  readonly savedAt: number;
}

export interface PersistedFileHandle {
  readonly id: string;
  readonly handle: FileSystemFileHandleLike;
  readonly savedAt: number;
}

export interface WebHandleStoreOptions {
  readonly factory?: IDBFactory | null;
  readonly name?: string;
}

export class WebHandleStore {
  private readonly factory: IDBFactory | null | undefined;
  private readonly dbName: string;
  private connection: Promise<IDBDatabase> | undefined;
  private closed = false;
  private cloneSupported = true;

  constructor(options: WebHandleStoreOptions = {}) {
    this.factory = "factory" in options ? options.factory : globalThis.indexedDB;
    this.dbName = options.name ?? HANDLE_DB_NAME;
  }

  /** True when IndexedDB is present and handle structured cloning has not failed. */
  get supported(): boolean {
    return this.factory !== undefined && this.factory !== null && this.cloneSupported;
  }

  async loadAll(): Promise<readonly PersistedDirectoryRoot[]> {
    const db = await this.open();
    if (db === undefined) return [];
    return new Promise<readonly PersistedDirectoryRoot[]>((resolve) => {
      try {
        const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
        const store = tx.objectStore(HANDLE_STORE_NAME);
        const request = store.getAll();
        request.onsuccess = () => {
          const rows = Array.isArray(request.result) ? request.result : [];
          const valid: PersistedDirectoryRoot[] = [];
          for (const row of rows) {
            if (isPersistedRoot(row)) valid.push(row);
          }
          resolve(valid);
        };
        request.onerror = () => resolve([]);
        tx.onabort = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async loadAllFiles(): Promise<readonly PersistedFileHandle[]> {
    const db = await this.open();
    if (db === undefined || !db.objectStoreNames.contains(FILE_HANDLE_STORE_NAME)) return [];
    return new Promise<readonly PersistedFileHandle[]>((resolve) => {
      try {
        const tx = db.transaction(FILE_HANDLE_STORE_NAME, "readonly");
        const store = tx.objectStore(FILE_HANDLE_STORE_NAME);
        const request = store.getAll();
        request.onsuccess = () => {
          const rows = Array.isArray(request.result) ? request.result : [];
          const valid: PersistedFileHandle[] = [];
          for (const row of rows) {
            if (isPersistedFile(row)) valid.push(row);
          }
          resolve(valid);
        };
        request.onerror = () => resolve([]);
        tx.onabort = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  /** Persist one directory handle. Returns false when persistence is unavailable. */
  async save(location: string, handle: DirectoryHandleLike): Promise<boolean> {
    const db = await this.open();
    if (db === undefined) return false;
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
        const store = tx.objectStore(HANDLE_STORE_NAME);
        const record: PersistedDirectoryRoot = { location, handle, savedAt: Date.now() };
        const request = store.put(record);
        request.onerror = () => {
          if (request.error?.name === "DataCloneError") {
            this.cloneSupported = false;
          }
        };
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => resolve(false);
        tx.onerror = () => resolve(false);
      } catch (error) {
        if ((error as { name?: unknown } | null)?.name === "DataCloneError") {
          this.cloneSupported = false;
        }
        resolve(false);
      }
    });
  }

  /** Persist one single-file handle. Returns false when persistence is unavailable. */
  async saveFile(id: string, handle: FileSystemFileHandleLike): Promise<boolean> {
    const db = await this.open();
    if (db === undefined || !db.objectStoreNames.contains(FILE_HANDLE_STORE_NAME)) return false;
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(FILE_HANDLE_STORE_NAME, "readwrite");
        const store = tx.objectStore(FILE_HANDLE_STORE_NAME);
        const record: PersistedFileHandle = { id, handle, savedAt: Date.now() };
        const request = store.put(record);
        request.onerror = () => {
          if (request.error?.name === "DataCloneError") {
            this.cloneSupported = false;
          }
        };
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => resolve(false);
        tx.onerror = () => resolve(false);
      } catch (error) {
        if ((error as { name?: unknown } | null)?.name === "DataCloneError") {
          this.cloneSupported = false;
        }
        resolve(false);
      }
    });
  }

  async remove(location: string): Promise<void> {
    await this.erase([HANDLE_STORE_NAME], location);
  }

  async removeFile(id: string): Promise<void> {
    await this.erase([FILE_HANDLE_STORE_NAME], id);
  }

  async clear(): Promise<void> {
    await this.erase([HANDLE_STORE_NAME, FILE_HANDLE_STORE_NAME]);
  }

  private async erase(names: string[], key?: string): Promise<void> {
    if (this.factory == null) return;
    const db = await this.open();
    if (db === undefined) throw new Error("File access storage is unavailable.");
    const stores = names.filter((name) => db.objectStoreNames.contains(name));
    if (stores.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Could not remove saved file access."));
      for (const name of stores) {
        const store = tx.objectStore(name);
        if (key === undefined) store.clear();
        else store.delete(key);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const pending = this.connection;
    this.connection = undefined;
    if (pending === undefined) return;
    void pending.then(
      (db) => db.close(),
      () => undefined,
    );
  }

  private open(): Promise<IDBDatabase | undefined> {
    if (this.closed || this.factory === undefined || this.factory === null) {
      return Promise.resolve(undefined);
    }
    if (this.connection !== undefined) return this.connection.catch(() => undefined);

    const factory = this.factory;
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(this.dbName, HANDLE_DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
          db.createObjectStore(HANDLE_STORE_NAME, { keyPath: "location" });
        }
        if (!db.objectStoreNames.contains(FILE_HANDLE_STORE_NAME)) {
          db.createObjectStore(FILE_HANDLE_STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          if (this.connection === pending) this.connection = undefined;
          db.close();
        };
        if (this.closed || pending !== this.connection) {
          db.close();
          reject(new Error("Handle store closed"));
          return;
        }
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error("Handle store failed to open"));
      request.onblocked = () => reject(new Error("Handle store open blocked"));
    });

    this.connection = pending;
    return pending.catch(() => {
      if (this.connection === pending) this.connection = undefined;
      return undefined;
    });
  }
}

function isPersistedRoot(value: unknown): value is PersistedDirectoryRoot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { location?: unknown; handle?: unknown; savedAt?: unknown };
  if (typeof candidate.location !== "string" || candidate.location === "") return false;
  if (typeof candidate.handle !== "object" || candidate.handle === null) return false;
  const handle = candidate.handle as { kind?: unknown; name?: unknown; values?: unknown };
  return (
    handle.kind === "directory" &&
    typeof handle.name === "string" &&
    typeof handle.values === "function"
  );
}

function isPersistedFile(value: unknown): value is PersistedFileHandle {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { id?: unknown; handle?: unknown; savedAt?: unknown };
  if (typeof candidate.id !== "string" || candidate.id === "") return false;
  if (typeof candidate.handle !== "object" || candidate.handle === null) return false;
  const handle = candidate.handle as { kind?: unknown; name?: unknown; getFile?: unknown };
  return (
    handle.kind === "file" &&
    typeof handle.name === "string" &&
    typeof handle.getFile === "function"
  );
}
