/**
 * The IndexedDB connection, the schema, and the thunk contract.
 *
 * `scripts/platform-test-setup.ts` installs `fake-indexeddb` — a real
 * implementation of the storage API, not a test double — and these tests depend
 * on that rather than working around it. The first test below is the premise the
 * whole of this backend is built on: **a transaction ends when its request queue
 * drains, not when the code using it is finished**. It is asserted against the
 * platform API directly, with no code of ours in the way, because it is the fact
 * a hand-written double would quietly get wrong, and a double that permitted the
 * await would let exactly the bug this module's shape exists to prevent pass
 * review.
 *
 * That test was once written as "yield one macrotask, then expect a throw", and
 * it was flaky: it raced `fake-indexeddb`'s commit task against a real timer, so
 * a loaded event loop could lose. It now waits for the commit itself, which is
 * what the contract is about. Nothing else in the file yields mid-transaction.
 *
 * One test stubs the API, and says so at the call site: `fake-indexeddb` enforces
 * no quota, so a `QuotaExceededError` cannot be produced honestly in-process. The
 * stub is placed at the DOM boundary — `IDBObjectStore.prototype.put` — so what
 * is exercised is still our error handling, not our code replaced by a mock.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { isStorageError, toStorageError, type StorageError } from "../../contracts/storage";
import {
  ALL_STORES,
  DATABASE_NAME,
  DATABASE_VERSION,
  FOLDERS_STORE,
  HISTORY_PLAYED_AT_INDEX,
  HISTORY_STORE,
  ITEMS_STORE,
  PLAYLISTS_STORE,
  PROGRESS_STORE,
  SETTINGS_STORE,
  openLibraryDatabase,
  readTransaction,
  writeTransaction,
} from "./database";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A factory per test: `fake-indexeddb`'s `IDBFactory` is a class, so this is a private namespace. */
function freshFactory(): IDBFactory {
  return new IDBFactory();
}

/** A factory whose `open` throws synchronously, which is how a browser in private mode behaves. */
function factoryThatThrows(open: () => never): IDBFactory {
  return { open } as unknown as IDBFactory;
}

/** The failure a call rejects with, so the taxonomy can be asserted rather than the fact. */
async function failureFrom(run: Promise<unknown>): Promise<StorageError> {
  try {
    await run;
  } catch (error) {
    if (!isStorageError(error)) throw error;
    return error;
  }
  throw new Error("The test expected a storage failure, and the call resolved.");
}

/** Write one item through a write transaction, keyed by `id`. */
function putItem(db: IDBDatabase, id: string): Promise<void> {
  return writeTransaction(db, [ITEMS_STORE], (scope) => {
    scope.put(ITEMS_STORE, { id, title: id });
    return () => undefined;
  });
}

/** Every key in a store, in the store's own order. */
function keysOf(db: IDBDatabase, store: string): Promise<IDBValidKey[]> {
  return readTransaction(db, [store], (scope) => {
    const keys: IDBValidKey[] = [];
    scope.values<{ id: string }>(store, (value) => {
      keys.push(value.id);
    });
    return () => keys;
  });
}

describe("openLibraryDatabase", () => {
  it("creates every store, and the one index that exists to make retention cheap", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });

    for (const store of ALL_STORES) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
    // Length as well as containment: a store created under a name this list does
    // not know about is a schema change nobody reviewed.
    expect(db.objectStoreNames.length).toBe(ALL_STORES.length);
    expect(db.name).toBe(DATABASE_NAME);
    expect(db.version).toBe(DATABASE_VERSION);

    // The key paths are the contract `library-core`'s rows are stored under, and
    // two of them are not `id` on purpose: a progress row *is* the media id's
    // progress, and the settings store holds exactly one row. They are copied out
    // inside the transaction and asserted after it, because asserting *in* the
    // body would end the transaction at the first await.
    const shape = await readTransaction(db, ALL_STORES, (scope) => {
      const history = scope.store(HISTORY_STORE).index(HISTORY_PLAYED_AT_INDEX);
      const paths = {
        items: scope.store(ITEMS_STORE).keyPath,
        progress: scope.store(PROGRESS_STORE).keyPath,
        history: scope.store(HISTORY_STORE).keyPath,
        playlists: scope.store(PLAYLISTS_STORE).keyPath,
        folders: scope.store(FOLDERS_STORE).keyPath,
        settings: scope.store(SETTINGS_STORE).keyPath,
        indexOn: history.keyPath,
        indexUnique: history.unique,
      };
      return () => paths;
    });

    expect(shape).toEqual({
      items: "id",
      progress: "mediaId",
      history: "id",
      playlists: "id",
      folders: "id",
      settings: "key",
      indexOn: "playedAt",
      // Not unique: two entries played in the same millisecond are normal, and a
      // unique index would refuse the second one.
      indexUnique: false,
    });

    // A closed database cannot start a transaction, so this also proves the
    // connection is live rather than resolved-then-closed.
    const keys = await keysOf(db, ITEMS_STORE);
    expect(keys).toEqual([]);
    db.close();
  });

  it("opens an existing database without disturbing what is already in it", async () => {
    const factory = freshFactory();
    const first = await openLibraryDatabase({ factory });
    await putItem(first, "a.mkv");

    // The second connection is a different connection to the same database: the
    // schema is not re-created (which a version bump would make throw) and the
    // row written through the first is visible through it.
    const second = await openLibraryDatabase({ factory });
    expect(second).not.toBe(first);
    expect(second.version).toBe(DATABASE_VERSION);
    expect(await keysOf(second, ITEMS_STORE)).toEqual(["a.mkv"]);

    first.close();
    second.close();
  });

  it("refuses with `unsupported` when the runtime has no IndexedDB at all", async () => {
    vi.stubGlobal("indexedDB", undefined);

    const failure = await failureFrom(openLibraryDatabase());
    expect(failure.kind).toBe("unsupported");
    // § 五十五: there is nothing to retry — the remedy is a different browser or
    // a different backend, and the UI must not offer "try again" for it.
    expect(failure.retryable).toBe(false);
    expect(failure.message).toContain("IndexedDB");
  });

  it("classifies a factory that throws synchronously instead of letting it escape", async () => {
    const factory = factoryThatThrows(() => {
      throw new Error("Private browsing forbids storing anything.");
    });

    const failure = await failureFrom(openLibraryDatabase({ factory }));
    // Unclassified on purpose: a synchronous throw from `open` is not one of the
    // shapes the DOM documents, so inventing a kind for it would be a guess. What
    // matters is that it arrives as a `StorageError` rather than a raw throw from
    // somewhere inside a promise executor.
    expect(failure.kind).toBe("unknown");
    expect(failure.message).toContain("Private browsing");
  });

  it("reports a database written by a newer build as `version`, not as corruption", async () => {
    const factory = freshFactory();
    const older = await openLibraryDatabase({ factory });
    older.close();

    // A newer build has since opened the same database at a higher version.
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME, DATABASE_VERSION + 1);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    const failure = await failureFrom(openLibraryDatabase({ factory }));
    expect(failure.kind).toBe("version");
    // The distinction that matters to the user: the data is intact and a newer
    // build will read it. "Corrupt" would send them to delete their library.
    expect(failure.message).toContain("newer version");
    expect(failure.details.domName).toBe("VersionError");
    expect(failure.retryable).toBe(false);
  });

  it("closes its own connection when another context upgrades, so the upgrade is not blocked", async () => {
    const factory = freshFactory();
    const held = await openLibraryDatabase({ factory });

    let blocked = false;
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE_NAME, DATABASE_VERSION + 1);
      request.onblocked = () => {
        blocked = true;
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });

    // The failure this prevents: the versionchange handler that ignores the event
    // leaves the other tab's upgrade stuck on `blocked` forever, which is an app
    // that works until its first schema change and then shows a blank screen.
    expect(blocked).toBe(false);
    expect(upgraded.version).toBe(DATABASE_VERSION + 1);
    // Closing had to be real: a connection that merely stopped being used would
    // still start a transaction.
    expect(() => held.transaction([ITEMS_STORE])).toThrow();

    upgraded.close();
  });
});

describe("the transaction model", () => {
  it("ends the transaction when its queue drains, which is why the scope takes callbacks", async () => {
    // The premise, asserted against the platform API with none of our code
    // involved. Everything about this module's shape follows from it: a promise
    // returned from `get()` would be awaited, and the continuation would run
    // after the transaction had already committed.
    const db = await openLibraryDatabase({ factory: freshFactory() });
    const tx = db.transaction([ITEMS_STORE], "readwrite");
    const store = tx.objectStore(ITEMS_STORE);
    store.put({ id: "a.mkv" });

    // Wait for the commit to actually happen rather than yielding a fixed number
    // of ticks and hoping one was enough.
    //
    // This test used to `await setTimeout(0)` and then assert the store threw.
    // That asserts `fake-indexeddb`'s scheduler rather than the contract: it
    // schedules its commit on its own task, and under a loaded event loop our
    // timer can win the race. It *did* fail that way once in a full-repository
    // run — the store was still usable and nothing was thrown — and passed every
    // time in isolation, which is the worst shape a flake can have. The contract
    // is what this file is about, and the contract holds however long the drain
    // takes: once the queue is empty the window is shut.
    const completed = await new Promise<boolean>((resolve) => {
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
    });
    expect(completed).toBe(true);

    // What a continuation that had awaited something would attempt, and what the
    // user loses when it does. The second write is refused — and the row silently
    // never exists, which is the failure this module's shape exists to prevent.
    // A `get()` would throw here too; the write is asserted because losing it is
    // the consequence a user can actually meet.
    let lateWrite: unknown;
    try {
      store.put({ id: "b.mkv" });
    } catch (error) {
      lateWrite = error;
    }
    expect((lateWrite as DOMException).name).toBe("TransactionInactiveError");

    // The write before the drain did commit — a transaction is not a unit of
    // rollback, it is a window that closes.
    expect(await keysOf(db, ITEMS_STORE)).toEqual(["a.mkv"]);
    db.close();
  });

  it("hands the values over in the thunk, resolved on commit", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    await putItem(db, "a.mkv");

    const title = await readTransaction(db, [ITEMS_STORE], (scope) => {
      let found = "";
      scope.get<{ id: string; title: string }>(ITEMS_STORE, "a.mkv", (value) => {
        found = value?.title ?? "";
      });
      // Returning the value, not the scope: reading after the transaction is safe
      // by construction, and reading *during* it is what cannot be done.
      return () => found;
    });
    expect(title).toBe("a.mkv");
    db.close();
  });

  it("resolves with what the thunk returns, which is how a write reports the row it wrote", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });

    const written = await writeTransaction(db, [ITEMS_STORE], (scope) => {
      const record = { id: "a.mkv", title: "A", favourite: true };
      scope.put(ITEMS_STORE, record);
      return () => record;
    });
    expect(written).toEqual({ id: "a.mkv", title: "A", favourite: true });
    db.close();
  });

  it("applies its mutations as one unit and reports what is left", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    await putItem(db, "a");
    await putItem(db, "b");

    const remaining = await writeTransaction(db, [ITEMS_STORE], (scope) => {
      scope.put(ITEMS_STORE, { id: "c" });
      scope.remove(ITEMS_STORE, "a");
      return () => undefined;
    });
    expect(remaining).toBeUndefined();

    expect(await keysOf(db, ITEMS_STORE)).toEqual(["b", "c"]);
    db.close();
  });

  it("discards every write of a body that throws, and reports what threw", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    await putItem(db, "kept");

    const failure = await failureFrom(
      writeTransaction(db, [ITEMS_STORE], (scope) => {
        scope.put(ITEMS_STORE, { id: "discarded" });
        throw new Error("the caller's own mistake");
      }),
    );

    // The caller's error is preserved rather than replaced by the abort it
    // caused — a bare "the operation was cancelled" would lose the only
    // information that says what to fix.
    expect(failure.message).toBe("the caller's own mistake");
    expect(await keysOf(db, ITEMS_STORE)).toEqual(["kept"]);
    db.close();
  });

  it("rejects a thunk that touches the scope after the transaction has finished", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });

    const failure = await failureFrom(
      readTransaction(db, [ITEMS_STORE], (scope) => {
        scope.count(ITEMS_STORE, () => undefined);
        // Exactly the mistake the thunk contract exists to make impossible to
        // write by accident — and it must fail loudly rather than silently
        // return `undefined` for a store that has rows.
        return () => scope.store(ITEMS_STORE);
      }),
    );
    expect(failure.kind).toBe("unavailable");
    expect(failure.details.domName).toBe("InvalidStateError");
  });

  it("classifies a transaction over a store this schema does not have", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });

    const failure = await failureFrom(
      readTransaction(db, ["no-such-store"], () => () => undefined),
    );
    expect(failure.kind).toBe("unavailable");
    expect(failure.message).toContain("no-such-store");
    db.close();
  });

  it("reports an unclonable value as `clone`, and rolls the transaction back", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });

    const failure = await failureFrom(
      writeTransaction(db, [ITEMS_STORE], (scope) => {
        // A function cannot be structurally cloned, and `put` says so
        // synchronously — before any request is queued.
        scope.put(ITEMS_STORE, { id: "a", play: () => undefined });
        return () => undefined;
      }),
    );
    // `clone` rather than `unknown`, which is what this was until the taxonomy
    // learned to recognise a DOM error that crossed a realm boundary: this
    // `DOMException` comes from whichever realm owns `structuredClone`, and it is
    // not an instance of the global `DOMException` in every environment.
    expect(failure.kind).toBe("clone");
    expect(failure.message).toContain("cannot copy");
    expect(failure.retryable).toBe(false);
    expect(await keysOf(db, ITEMS_STORE)).toEqual([]);
    db.close();
  });

  it("reports a quota refusal as `quota`, not as the abort that follows it", async () => {
    // The one stub in this file, and it is at the DOM boundary rather than inside
    // our code: `fake-indexeddb` enforces no quota, so an honest in-process
    // `QuotaExceededError` cannot be produced. `put` failing this way is what a
    // full origin does.
    const quota = new DOMException("The quota has been exceeded.", "QuotaExceededError");
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw quota;
    });

    const db = await openLibraryDatabase({ factory: freshFactory() });
    const failure = await failureFrom(putItem(db, "a.mkv"));

    expect(failure.kind).toBe("quota");
    // § 五十五: a full origin refuses the same write forever, so this is the one
    // kind that must never be retried — the UI offers eviction instead.
    expect(failure.retryable).toBe(false);
    expect(failure.message).toContain("Free some space");
    expect((failure.cause as DOMException).name).toBe("QuotaExceededError");
    db.close();
  });

  it("would tell the user the operation was cancelled if the abort were reported instead", () => {
    // What the `scope.error ?? tx.error` fallback would produce, since that
    // branch cannot be reached from a test — every request this package issues
    // has a bound error handler, so by the time a transaction aborts a cause has
    // always been recorded. The point is what the fallback *costs*: an abort is
    // reported as a cancellation, which for a full disk sends the user looking
    // for a cancel button, and for an unclonable value says nothing at all.
    const fallback = toStorageError(new DOMException("The transaction was aborted.", "AbortError"));
    expect(fallback.kind).toBe("aborted");
    expect(fallback.message).toBe("The storage operation was cancelled.");
  });
});

describe("TransactionScope", () => {
  it("walks a key cursor in the direction it was given", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    for (const id of ["a", "b", "c", "d", "e"]) await putItem(db, id);

    const descending = await readTransaction(db, [ITEMS_STORE], (scope) => {
      const seen: IDBValidKey[] = [];
      scope.keyCursor(ITEMS_STORE, { direction: "prev" }, (entry) => {
        seen.push(entry.key);
        expect(entry.primaryKey).toEqual(entry.key);
        return "next";
      });
      return () => seen;
    });
    expect(descending).toEqual(["e", "d", "c", "b", "a"]);
    db.close();
  });

  it("skips by number without reading what it skipped, and treats 0 as a plain step", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    for (const id of ["a", "b", "c", "d", "e"]) await putItem(db, id);

    const everyOther = await readTransaction(db, [ITEMS_STORE], (scope) => {
      const seen: IDBValidKey[] = [];
      scope.keyCursor(ITEMS_STORE, { direction: "prev" }, (entry) => {
        seen.push(entry.key);
        return 2;
      });
      return () => seen;
    });
    expect(everyOther).toEqual(["e", "c", "a"]);

    const stopped = await readTransaction(db, [ITEMS_STORE], (scope) => {
      const seen: IDBValidKey[] = [];
      scope.keyCursor(ITEMS_STORE, { direction: "prev" }, (entry) => {
        seen.push(entry.key);
        return "stop";
      });
      return () => seen;
    });
    expect(stopped).toEqual(["e"]);

    // `advance(0)` throws, and 0 is the natural spelling of "keep none" — so it
    // is translated into a plain step rather than left to throw. Retention
    // trimming is a caller that can compute a step of zero.
    const zero = await readTransaction(db, [ITEMS_STORE], (scope) => {
      const seen: IDBValidKey[] = [];
      scope.keyCursor(ITEMS_STORE, {}, (entry) => {
        seen.push(entry.key);
        return 0;
      });
      return () => seen;
    });
    expect(zero).toEqual(["a", "b", "c", "d", "e"]);
    db.close();
  });

  it("stops a value walk when the visitor says so", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    for (const id of ["a", "b", "c"]) await putItem(db, id);

    const seen = await readTransaction(db, [ITEMS_STORE], (scope) => {
      const visited: string[] = [];
      scope.values<{ id: string }>(ITEMS_STORE, (value) => {
        visited.push(value.id);
        // Moving the cursor is the scope's job, so a visitor that wants to stop
        // says so instead of holding a cursor it might forget to continue.
        return value.id !== "b" ? undefined : false;
      });
      return () => visited;
    });
    expect(seen).toEqual(["a", "b"]);
    db.close();
  });

  it("keeps the first failure it saw, because later ones are consequences", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    const failure = await failureFrom(
      writeTransaction(db, [ITEMS_STORE], (scope) => {
        scope.recordFailure(new Error("first"));
        scope.recordFailure(new Error("second"));
        throw new Error("third");
      }),
    );
    expect(failure.message).toBe("first");
    db.close();
  });

  it("clears a store and counts what is in it", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    await putItem(db, "a");
    await putItem(db, "b");

    const total = await readTransaction(db, [ITEMS_STORE], (scope) => {
      let counted = -1;
      scope.count(ITEMS_STORE, (value) => {
        counted = value;
      });
      return () => counted;
    });
    expect(total).toBe(2);

    await writeTransaction(db, [ITEMS_STORE], (scope) => {
      scope.clear(ITEMS_STORE);
      return () => undefined;
    });
    expect(await keysOf(db, ITEMS_STORE)).toEqual([]);
    db.close();
  });

  it("reads several rows by key, in the order they were asked for", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    for (const id of ["a", "b", "c"]) await putItem(db, id);

    const found = await readTransaction(db, [ITEMS_STORE], (scope) => {
      let values: { id: string }[] = [];
      scope.getAll<{ id: string }>(ITEMS_STORE, ["c", "missing", "a"], (result) => {
        values = result;
      });
      return () => values;
    });
    // Request order, and a missing key drops out rather than leaving a hole. The
    // platform's own `getAll` cannot do this at all: it takes a key *range*, and
    // an array is itself a valid IndexedDB key — so the obvious
    // `getAll(["c", "missing", "a"])` asks for one row keyed by that array and
    // returns nothing, silently. The scope issues one request per key instead.
    expect(found.map((value) => value.id)).toEqual(["c", "a"]);
    db.close();
  });

  it("answers an empty key list without issuing a request", async () => {
    const db = await openLibraryDatabase({ factory: freshFactory() });
    const found = await readTransaction(db, [ITEMS_STORE], (scope) => {
      let values: unknown[] = [];
      let called = 0;
      scope.getAll(ITEMS_STORE, [], (result) => {
        values = result;
        called += 1;
      });
      return () => ({ values, called });
    });
    // The callback is called exactly once whatever the request: a caller that
    // waits for it is not left waiting, and one that counts results is not given
    // two answers.
    expect(found.called).toBe(1);
    expect(found.values).toEqual([]);
    db.close();
  });
});
