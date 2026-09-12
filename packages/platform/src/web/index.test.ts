/**
 * `createWebPlatformAdapter` — the composition, and the lifetime it owns.
 *
 * The pieces are tested where they live; what is asserted here is the wiring
 * between them, because that is the part no single unit test can see:
 *
 *  - **One root registry.** A folder picked through `dialogs` is walkable through
 *    `scanning.enumerator`. If the two ever held their own registries, a scan of
 *    a folder the user just chose would report an unknown root and the library
 *    would look empty.
 *  - **Lazy storage, released storage.** Constructing the adapter does not open
 *    IndexedDB (a private window can refuse even that), and `dispose()` closes it
 *    (an open connection blocks the next schema upgrade in every other tab).
 *  - **`dispose` really detaches.** The drop listeners are bound at construction,
 *    so nothing else will ever remove them.
 *
 * The database here is a real one: `fake-indexeddb` is installed for this project
 * and the tests use it through a counting wrapper rather than a mock, so "the
 * connection was not opened yet" is asserted against a factory that would have
 * been called, not against a stub that cannot answer either way.
 */

import { describe, expect, it, vi } from "vitest";
import { librarySourceFromLocation } from "@luma/library-core";
import { StorageError } from "../contracts/storage";
import type { DropPayload } from "../contracts/drag-drop";
import { isSecurityRefusal } from "../security/refusal";
import { createWebPlatformAdapter, createWebMediaTools, type WebPlatformOptions } from "./index";
import { FakeDirectory, file, folder } from "./testing/handles";
import type { DropTargetElement } from "./drag-drop";

/** An `IDBFactory` that records how many times it was asked to open something. */
function countingFactory(): IDBFactory & { readonly opens: number } {
  const real = globalThis.indexedDB;
  let opens = 0;
  const wrapper = {
    get opens() {
      return opens;
    },
    open: (...args: Parameters<IDBFactory["open"]>) => {
      opens += 1;
      return real.open(...args);
    },
    deleteDatabase: (name: string) => real.deleteDatabase(name),
    databases: () => real.databases(),
    cmp: (first: unknown, second: unknown) => real.cmp(first as never, second as never),
  };
  // A fresh name per test, so nothing is inherited from a previous run's database
  // and two adapters in one file never share a connection.
  return wrapper as unknown as IDBFactory & { readonly opens: number };
}

/** A stable, unique database name per test, since `fake-indexeddb` keeps state. */
function options(extra: WebPlatformOptions = {}): WebPlatformOptions {
  return {
    database: { name: `luma-index-${Math.random().toString(36).slice(2)}` },
    ...extra,
  };
}

/** An element that records its listeners, so "detached" is observable. */
function recordingTarget(): DropTargetElement & {
  fire(type: string, event: unknown): void;
  readonly bound: readonly string[];
} {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type, event) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    get bound() {
      return [...listeners.entries()]
        .filter(([, set]) => set.size > 0)
        .map(([type]) => type)
        .sort();
    },
  };
}

/** A `DataTransfer` carrying one media file, as a `drop` event would. */
function transferWithFile(name: string): unknown {
  const dropped = new File(["bytes"], name);
  return {
    dataTransfer: {
      files: [dropped],
      types: [] as readonly string[],
      getData: () => "",
    },
  };
}

describe("composition", () => {
  it("reports itself as the web adapter, with capabilities from the environment", () => {
    const adapter = createWebPlatformAdapter(
      options({ environment: { indexedDB: {}, showDirectoryPicker: () => undefined } }),
    );
    expect(adapter.kind).toBe("web");
    expect(adapter.capabilities.directoryScanning).toBe(true);
    // The pieces are all present, because the contract is a record rather than a
    // set of optional fields: a caller never has to ask which half exists.
    expect(adapter.storage.kind).toBe("indexeddb");
    expect(adapter.dialogs).toBeDefined();
    expect(adapter.dragDrop).toBeDefined();
    expect(adapter.system).toBeDefined();
    expect(adapter.scanning.enumerator).toBeDefined();
    expect(adapter.scanning.prober).toBeDefined();
    adapter.dispose();
  });

  it("shares one root registry between the picker and the walk", async () => {
    // The wiring that makes a freshly picked folder scannable. It is asserted
    // end to end — pick, then walk — rather than by reaching into the adapter,
    // because the reachable-from-outside behaviour is the whole claim.
    const pickedHandle = folder("Videos", folder("Season 1", file("Episode 1.mkv")));
    const adapter = createWebPlatformAdapter(
      options({
        dialogs: { fs: { showDirectoryPicker: () => Promise.resolve(pickedHandle) } },
      }),
    );

    const picked = await adapter.dialogs.pickDirectory();
    expect(picked?.name).toBe("Videos");

    const found: string[] = [];
    for await (const entry of adapter.scanning.enumerator.walk(picked?.root ?? "", {
      signal: new AbortController().signal,
      caseInsensitive: false,
    })) {
      found.push(entry.location);
    }
    expect(found).toEqual([`${picked?.root}/Season 1/Episode 1.mkv`]);
    adapter.dispose();
  });

  it("passes the app's media reader down to the prober", async () => {
    // The seam only `player-core` can fill; an adapter that dropped it would make
    // every scan in the browser report no duration, silently. The source is built
    // through the library's own constructor rather than as an object literal, so
    // the identity fields the domain requires are the domain's business.
    const source = librarySourceFromLocation("/home/ana/Videos/a.mkv", { origin: "library" });
    if (source === undefined) throw new Error("the fixture is not a library source");

    const adapter = createWebPlatformAdapter(
      options({ mediaReader: { read: () => Promise.resolve({ duration: 42 }) } }),
    );
    const result = await adapter.scanning.prober.probe(source, {
      signal: new AbortController().signal,
    });
    expect(result.info.file.duration).toBe(42);
    adapter.dispose();
  });
});

describe("the media tools record", () => {
  it("is empty on the web, and answers rather than throwing", () => {
    const tools = createWebMediaTools({ probeEngine: "browser" } as never);
    // The web half of "no arbitrary shell execution": there is no process to
    // spawn, so there is no tool to name — and `versions()` returns the empty
    // record instead of rejecting, because "no ffmpeg here" is an answer.
    expect(tools.available).toEqual([]);
    expect(tools.probeEngine).toBe("browser");
    return expect(tools.versions()).resolves.toEqual({});
  });
});

describe("storage lifetime", () => {
  it("does not open the database until something is read", async () => {
    // Opening a database in a private window can fail, so merely constructing the
    // adapter must not do it.
    const factory = countingFactory();
    const adapter = createWebPlatformAdapter({
      database: { factory, name: `luma-lazy-${Math.random().toString(36).slice(2)}` },
    });
    expect(factory.opens).toBe(0);

    // An empty request still must not open one: it would be a transaction to
    // learn that nothing was asked for.
    expect(await adapter.storage.repository.getItems([])).toEqual([]);
    expect(factory.opens).toBe(0);

    await adapter.storage.repository.getItem("missing");
    expect(factory.opens).toBe(1);
    adapter.dispose();
  });

  it("closes the connection on dispose, and refuses later reads through it", async () => {
    const factory = countingFactory();
    const adapter = createWebPlatformAdapter({
      database: { factory, name: `luma-close-${Math.random().toString(36).slice(2)}` },
    });
    await adapter.storage.repository.getItem("missing");

    adapter.dispose();
    let failure: unknown;
    try {
      await adapter.storage.repository.getItem("missing");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(StorageError);
    expect((failure as StorageError).kind).toBe("unavailable");
  });

  it("is idempotent, because a teardown path runs twice", async () => {
    // A React strict-mode effect runs its cleanup twice; the second call must not
    // throw, and must not disturb anything the first one left alone.
    const adapter = createWebPlatformAdapter(options());
    adapter.dispose();
    expect(() => adapter.dispose()).not.toThrow();
  });

  it("forgets the picked folders, so a walk of one refuses rather than reading an empty tree", async () => {
    // A stale root is a bug, and a silent empty walk is read by the diff as
    // "every file was deleted". After `dispose` the registry is empty, so the
    // walk says so.
    const adapter = createWebPlatformAdapter(
      options({
        dialogs: {
          fs: { showDirectoryPicker: () => Promise.resolve(folder("Videos", file("a.mkv"))) },
        },
      }),
    );
    const picked = await adapter.dialogs.pickDirectory();
    adapter.dispose();

    let failure: unknown;
    try {
      for await (const _entry of adapter.scanning.enumerator.walk(picked?.root ?? "", {
        signal: new AbortController().signal,
        caseInsensitive: false,
      })) {
        // nothing: the walk must refuse before it yields
      }
    } catch (error) {
      failure = error;
    }
    expect(isSecurityRefusal(failure)).toBe(true);
  });
});

describe("drag and drop", () => {
  it("binds the target it was given, and delivers through it", async () => {
    const target = recordingTarget();
    const adapter = createWebPlatformAdapter(options({ dropTarget: target }));
    const seen: DropPayload[] = [];
    const unsubscribe = adapter.dragDrop.subscribe((payload) => seen.push(payload));

    expect(target.bound).toEqual(["dragover", "drop"]);
    target.fire("drop", transferWithFile("Episode 1.mkv"));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.media[0]?.name).toBe("Episode 1.mkv");
    expect(seen[0]?.target).toBe("window");

    unsubscribe();
    adapter.dispose();
  });

  it("detaches its listeners on dispose, which nothing else can do", async () => {
    const target = recordingTarget();
    const adapter = createWebPlatformAdapter(options({ dropTarget: target }));
    adapter.dispose();

    // The listeners were bound at construction, so an adapter that did not remove
    // them would leave them holding the whole store alive after the app unmounted.
    expect(target.bound).toEqual([]);
    target.fire("drop", transferWithFile("Episode 1.mkv"));
  });
});

describe("diagnostics", () => {
  it("reports what a bug report needs, and nothing it should not", async () => {
    const adapter = createWebPlatformAdapter(
      options({
        environment: { indexedDB: {} },
        storageManager: {
          estimate: () => Promise.resolve({ usage: 1024, quota: 2048 }),
          persisted: () => Promise.resolve(false),
        },
      }),
    );

    const diagnostics = await adapter.diagnostics();
    expect(diagnostics.platform).toBe("web");
    expect(diagnostics.info.runtime).toBe("browser");
    expect(diagnostics.capabilities.probeEngine).toBe("browser");
    expect(diagnostics.storage).toEqual({
      kind: "indexeddb",
      estimate: { usageBytes: 1024, quotaBytes: 2048, persisted: false },
    });
    // No ffmpeg family in a browser, and the empty record is the honest answer
    // rather than an error from asking.
    expect(diagnostics.toolVersions).toEqual({});
    adapter.dispose();
  });

  it("omits the estimate rather than reporting zero", async () => {
    // § 八十五: this object is pasted into bug reports. `estimate: undefined`
    // serialises as a missing key and an absent one reads as "not reported";
    // a `0` would read as "empty", which is a claim about the user's disk.
    const adapter = createWebPlatformAdapter(options({ storageManager: {} }));
    const diagnostics = await adapter.diagnostics();
    expect("estimate" in diagnostics.storage).toBe(false);
    expect(diagnostics.storage.kind).toBe("indexeddb");
    adapter.dispose();
  });
});
