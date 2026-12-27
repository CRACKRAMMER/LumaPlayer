import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { WebHandleStore } from "./handle-store";
import { DirectoryRoots, type DirectoryHandleLike } from "./roots";

function fakeDirectory(name: string): DirectoryHandleLike {
  return {
    kind: "directory",
    name,
    async *values() {
      // Empty directory handle for persistence & permission tests.
    },
    async queryPermission() {
      return "prompt" as const;
    },
    async requestPermission() {
      return "granted" as const;
    },
  };
}

describe("WebHandleStore & DirectoryRoots integration", () => {
  it("reports unsupported cleanly when no IndexedDB factory exists", async () => {
    const store = new WebHandleStore({ factory: null });
    expect(store.supported).toBe(false);
    expect(await store.loadAll()).toEqual([]);
    expect(await store.save("/@luma-fsa/Movies", fakeDirectory("Movies"))).toBe(false);
  });

  it("persists, removes, and clears handles cleanly with a custom fake store", async () => {
    const persisted = new Map<string, DirectoryHandleLike>();
    const fakeStore = {
      loadAll: async () =>
        [...persisted.entries()].map(([location, handle]) => ({
          location,
          handle,
          savedAt: 1,
        })),
      save: async (location: string, handle: DirectoryHandleLike) => {
        persisted.set(location, handle);
        return true;
      },
      remove: async (location: string) => {
        persisted.delete(location);
      },
      supported: true,
    } as unknown as WebHandleStore;

    const roots = new DirectoryRoots({ store: fakeStore });

    const handle = fakeDirectory("Cinema");
    const location = roots.register(handle);
    expect(location).toMatch(/^\/@luma-fsa\//);
    expect(persisted.get(location)).toBe(handle);
    expect(await roots.permissionState(location)).toBe("prompt");
    expect(await roots.requestPermission(location)).toBe(true);

    // A fresh DirectoryRoots instance re-hydrates persisted handles.
    const rehydrated = new DirectoryRoots({ store: fakeStore });
    await rehydrated.ready();
    expect(await rehydrated.permissionState(location)).toBe("prompt");

    await rehydrated.forget(location);
    expect(persisted.size).toBe(0);
    expect(await rehydrated.permissionState(location)).toBe("missing");
  });

  it("loads file handles only once and keeps a retry possible after a failed clear", async () => {
    let reads = 0;
    let fail = true;
    const store = {
      loadAll: async () => [],
      loadAllFiles: async () => { reads += 1; return []; },
      save: async () => true,
      clear: async () => { if (fail) throw new Error("quota"); },
      supported: true,
    } as unknown as WebHandleStore;
    const roots = new DirectoryRoots({ store });
    await roots.ready();
    const root = roots.register(fakeDirectory("Library"));
    await roots.permissionState(root);
    await expect(roots.clearAll()).rejects.toThrow("quota");
    expect(roots.locations).toEqual([root]);
    fail = false;
    await roots.clearAll();
    expect(roots.locations).toHaveLength(0);
    expect(reads).toBe(1);
  });

  it("handles DataCloneError by downgrading supported to false without throwing", async () => {
    const factory = new IDBFactory();
    const store = new WebHandleStore({ factory, name: `luma-handles-test-${Date.now()}` });
    expect(store.supported).toBe(true);
    // Functions on plain JS objects cannot be structured-cloned by fake-indexeddb.
    const saved = await store.save("/@luma-fsa/Demo", fakeDirectory("Demo"));
    expect(saved).toBe(false);
    expect(store.supported).toBe(false);
    store.close();
  });
});
