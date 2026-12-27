/**
 * The IndexedDB connection, the schema, and the one rule that makes this
 * backend hard: **an `await` inside a transaction ends it.**
 *
 * ## The rule, and why it is enforced by shape rather than by care
 *
 * An IndexedDB transaction auto-commits as soon as the microtask queue drains.
 * `await something()` inside a transaction yields to the microtask queue, so by
 * the time the continuation runs the transaction is finished and every
 * subsequent request throws `TransactionInactiveError`. This is not a
 * documented quirk to work around; it is the model, and the whole read-modify-
 * write discipline below exists because of it.
 *
 * So `body` callbacks here are **synchronous** and return a *thunk* that is
 * called once the transaction completes. `TransactionScope`'s methods take
 * callbacks rather than returning promises for the same reason: a promise-typed
 * `get()` is an invitation to `await` it, and the resulting bug ("the write
 * silently did nothing", "the read returned undefined for a row that exists")
 * appears only under load, on the transaction that happened to interleave.
 *
 * Two consequences worth stating plainly, since they are what a reviewer should
 * check this file for:
 *
 *  - A read-modify-write (favourite toggle, settings patch) issues its read and
 *    its write in the same transaction, chained through callbacks. If it were
 *    split across two transactions, two concurrent toggles could lose one.
 *  - `LibraryRepository.transaction` therefore does **not** hold a transaction
 *    open while the caller's callback runs. The caller's callback only appends
 *    to a buffer (the contract made the session write-only for exactly that
 *    reason), and the buffered mutations are applied in a fresh transaction
 *    afterwards.
 *
 * ## Why the schema is this small
 *
 * Five object stores, one secondary index. The index is on `history.playedAt`
 * and exists because retention trimming can then walk the log in age order and
 * delete by primary key without ever deserialising an entry — which is the cost
 * `appendHistory`'s `retain` parameter exists to avoid.
 *
 * There are deliberately no indexes on items, progress or playlists. A read has
 * to count its matches anyway (`Page.total` is required on every page) and the
 * matcher is a domain rule no key range can express, so an index would not
 * remove the pass it is meant to speed up. The ordering half is worse than
 * useless: IndexedDB cannot express `localeCompare` with numeric collation, and
 * it cannot express "descending primary key, ascending id", so an index-ordered
 * read would silently disagree with the reference implementation about the
 * order of rows that tie — the one bug the contract's total comparators exist
 * to prevent.
 */

import { toStorageError, storageUnsupported } from "../../contracts/storage";

export const DATABASE_NAME = "luma-library";

/**
 * Bumped only for an incompatible schema change.
 *
 * A *lower* version in a running build (a downgrade) fails to open, and the
 * failure is classified as `version` rather than as corruption: the data is
 * intact and a newer build reads it fine, which is what the message tells the
 * user.
 */
export const DATABASE_VERSION = 2;

export const ITEMS_STORE = "items";
export const ITEMS_FOLDER_ID_INDEX = "by-folderId";
export const PROGRESS_STORE = "progress";
export const HISTORY_STORE = "history";
export const HISTORY_PLAYED_AT_INDEX = "by-playedAt";
export const PLAYLISTS_STORE = "playlists";
export const FOLDERS_STORE = "folders";
export const SETTINGS_STORE = "settings";

/** The single settings row's key. One row, so a patch is a read-modify-write of one record. */
export const SETTINGS_RECORD_KEY = "library";

export const ALL_STORES: readonly string[] = [
  ITEMS_STORE,
  PROGRESS_STORE,
  HISTORY_STORE,
  PLAYLISTS_STORE,
  FOLDERS_STORE,
  SETTINGS_STORE,
];

export interface OpenDatabaseOptions {
  /** Injected so tests can use a fresh, isolated factory. Defaults to the global. */
  readonly factory?: IDBFactory;
  readonly name?: string;
  /** Called when another tab triggers a schema upgrade and closes this handle. */
  readonly onVersionChange?: () => void;
}

/**
 * Open the library database, creating the schema on first use.
 *
 * Resolves with a live connection. Every failure is mapped onto the storage
 * taxonomy first — including the one that has no `error` event:
 * `blocked`, which fires when another tab holds an older version open and no
 * `error` follows until it closes.
 */
export function openLibraryDatabase(options: OpenDatabaseOptions = {}): Promise<IDBDatabase> {
  const factory = options.factory ?? globalThis.indexedDB;
  if (factory === undefined || factory === null) {
    return Promise.reject(
      storageUnsupported(
        "This browser does not provide IndexedDB, so Luma cannot store a library here.",
      ),
    );
  }

  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(options.name ?? DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      reject(toStorageError(error));
      return;
    }

    request.onupgradeneeded = () => {
      createSchema(request.result, request.transaction);
    };

    request.onsuccess = () => {
      const db = request.result;
      // Another context wants to upgrade: close so it is not blocked forever.
      // The alternative is an app that works until the first schema change and
      // then hangs on a blank screen in whichever tab was open at the time.
      db.onversionchange = () => {
        options.onVersionChange?.();
        db.close();
      };
      resolve(db);
    };

    request.onerror = () => {
      reject(toStorageError(request.error));
    };

    request.onblocked = () => {
      reject(
        toStorageError(
          new DOMException(
            "Another Luma window is holding an older version of the database open.",
            "BlockedError",
          ),
        ),
      );
    };
  });
}

/**
 * Create the stores and indexes.
 *
 * Written idempotently (`if (!contains)`) because `onupgradeneeded` runs for
 * every version bump, including ones that only add a store — a migration block
 * that creates everything unconditionally fails on the second upgrade with
 * `ConstraintError`.
 */
function createSchema(db: IDBDatabase, upgradeTx: IDBTransaction | null): void {
  if (!db.objectStoreNames.contains(ITEMS_STORE)) {
    const items = db.createObjectStore(ITEMS_STORE, { keyPath: "id" });
    items.createIndex(ITEMS_FOLDER_ID_INDEX, "folderId", { unique: false });
  } else if (upgradeTx !== null) {
    const items = upgradeTx.objectStore(ITEMS_STORE);
    if (!items.indexNames.contains(ITEMS_FOLDER_ID_INDEX)) {
      items.createIndex(ITEMS_FOLDER_ID_INDEX, "folderId", { unique: false });
    }
  }

  for (const store of [PLAYLISTS_STORE, FOLDERS_STORE]) {
    if (!db.objectStoreNames.contains(store)) {
      db.createObjectStore(store, { keyPath: "id" });
    }
  }

  // Progress is keyed by media id, not by an `id` field: the row *is* the
  // media identity's progress, and a separate primary key would let two rows
  // exist for one media item. It is deliberately *not* in the loop above — a
  // store created there with `keyPath: "id"` would make this guard skip, and
  // every progress write would then fail with `DataError`, because
  // `PlaybackProgress` has no `id` for the key path to find.
  if (!db.objectStoreNames.contains(PROGRESS_STORE)) {
    db.createObjectStore(PROGRESS_STORE, { keyPath: "mediaId" });
  }

  if (!db.objectStoreNames.contains(HISTORY_STORE)) {
    const history = db.createObjectStore(HISTORY_STORE, { keyPath: "id" });
    history.createIndex(HISTORY_PLAYED_AT_INDEX, "playedAt", { unique: false });
  }

  if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
    db.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
  }
}

/**
 * A synchronous facade over one transaction.
 *
 * Every method takes a callback. See the header: none of them return a promise,
 * because a promise here is a trap.
 */
export class TransactionScope {
  private failure: unknown;

  constructor(private readonly tx: IDBTransaction) {}

  /** The first error this scope saw. What the abort is reported as. */
  get error(): unknown {
    return this.failure;
  }

  /** Record the first failure. Later errors are consequences of it, not causes. */
  recordFailure(error: unknown): void {
    this.failure ??= error;
  }

  store(name: string): IDBObjectStore {
    return this.tx.objectStore(name);
  }

  /**
   * Bind a request's handlers.
   *
   * The `onerror` handler is what preserves the *specific* error: an aborted
   * transaction reports `tx.error` as a bare `AbortError`, which loses the fact
   * that the cause was a quota refusal or an unclonable value. Nothing here
   * calls `preventDefault`, so the error still bubbles and still aborts the
   * transaction — which is what we want.
   */
  bind<T>(request: IDBRequest<T>, onValue: (value: T) => void): void {
    request.onsuccess = () => {
      onValue(request.result);
    };
    request.onerror = () => {
      this.recordFailure(request.error);
    };
  }

  get<T>(store: string, key: IDBValidKey, onValue: (value: T | undefined) => void): void {
    this.bind<T | undefined>(this.store(store).get(key), onValue);
  }

  /**
   * Read several rows by key, in the order they were asked for.
   *
   * IndexedDB has no multi-key read. `getAll` takes a key *range*, and an array
   * is a legal IndexedDB key in its own right — so `getAll(["a", "b"])` asks for
   * the row whose key *is the array* `["a", "b"]` and answers with nothing, with
   * no error to say so. It is issued as one request per key instead, which is
   * also what makes the result order the request order rather than the store's.
   */
  getAll<T>(store: string, keys: readonly IDBValidKey[], onValue: (values: T[]) => void): void {
    if (keys.length === 0) {
      onValue([]);
      return;
    }

    const found: T[] = [];
    let pending = keys.length;
    for (const key of keys) {
      this.get<T>(store, key, (value) => {
        if (value !== undefined) found.push(value);
        pending -= 1;
        // Every key is asked for before any answer arrives, so the callback runs
        // once, after the last one — the same contract as the single request.
        if (pending === 0) onValue(found);
      });
    }
  }

  put(store: string, value: unknown, onValue?: () => void): void {
    const request = this.store(store).put(value);
    this.bind(request, () => onValue?.());
  }

  remove(store: string, key: IDBValidKey, onValue?: () => void): void {
    const request = this.store(store).delete(key);
    this.bind(request, () => onValue?.());
  }

  clear(store: string): void {
    this.bind(this.store(store).clear(), () => undefined);
  }

  count(store: string, onValue: (total: number) => void): void {
    this.bind<number>(this.store(store).count(), onValue);
  }

  /** Visit every record in the store, in primary-key order. */
  values<T>(store: string, visit: (value: T) => boolean | void): void {
    this.bind<IDBCursorWithValue | null>(this.store(store).openCursor(), (cursor) => {
      if (cursor === null) return;
      if (visit(cursor.value as T) === false) return;
      cursor.continue();
    });
  }

  /** Visit records matching an index key range without scanning the whole store. */
  indexValues<T>(
    store: string,
    index: string,
    range: IDBKeyRange | IDBValidKey,
    visit: (value: T) => boolean | void,
  ): void {
    const source = this.store(store).index(index);
    this.bind<IDBCursorWithValue | null>(source.openCursor(range), (cursor) => {
      if (cursor === null) return;
      if (visit(cursor.value as T) === false) return;
      cursor.continue();
    });
  }

  /**
   * Visit keys (and primary keys) without deserialising the values.
   *
   * `direction: "prev"` walks the index in descending order. The visitor returns
   * the *step*, not a cursor: moving the cursor is this method's job, because a
   * visitor that calls `continue()` itself and forgets it in one branch leaves a
   * walk that stops half way with no error. `"stop"` ends the walk, a number
   * advances by that many without reading what it skipped — which is what makes
   * retention trimming cheap.
   */
  keyCursor(
    store: string,
    options: { readonly index?: string; readonly direction?: IDBCursorDirection },
    visit: (entry: KeyEntry) => CursorStep,
  ): void {
    const source =
      options.index === undefined ? this.store(store) : this.store(store).index(options.index);
    const request = source.openKeyCursor(null, options.direction ?? "next");

    this.bind<IDBCursor | null>(request, (cursor) => {
      if (cursor === null) return;
      const step = visit({ key: cursor.key, primaryKey: cursor.primaryKey });
      if (step === "stop") return;
      // `advance(0)` throws, and 0 is also the natural spelling of "keep none" —
      // so it is translated into a plain step rather than left to throw.
      if (typeof step === "number" && step > 0) cursor.advance(step);
      else cursor.continue();
    });
  }
}

export interface KeyEntry {
  readonly key: IDBValidKey;
  readonly primaryKey: IDBValidKey;
}

/** What a key-cursor visitor asks for next. See `keyCursor`. */
export type CursorStep = "next" | "stop" | number;

/** Apply a bounded-scope transaction and resolve with what `body`'s thunk returns. */
function runTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  body: (scope: TransactionScope) => () => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([...stores], mode);
    } catch (error) {
      // A closed connection, or a store that does not exist in this schema.
      reject(toStorageError(error));
      return;
    }

    const scope = new TransactionScope(tx);
    let read: (() => T) | undefined;
    let settled = false;

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      if (read === undefined) {
        reject(toStorageError(new Error("The storage transaction completed without producing a result.")));
        return;
      }
      // Reading outside the transaction is safe by construction: the thunk
      // closes over values its callbacks already copied out.
      try {
        resolve(read());
      } catch (error) {
        reject(toStorageError(error));
      }
    };

    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(toStorageError(scope.error ?? tx.error));
    };

    tx.onerror = () => {
      // The abort follows; this only makes sure *some* cause is recorded even
      // if the failing request had no bound handler.
      scope.recordFailure(tx.error);
    };

    try {
      read = body(scope);
    } catch (error) {
      scope.recordFailure(error);
      try {
        tx.abort();
      } catch (abortError) {
        // Thrown when the transaction had already finished or was aborting.
        // The failure recorded above is the one worth reporting, so this only
        // keeps the second error from escaping as an unhandled rejection.
        scope.recordFailure(abortError);
      }
    }
  });
}

/** A read. The thunk is called on completion, when the values are settled. */
export function readTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  body: (scope: TransactionScope) => () => T,
): Promise<T> {
  return runTransaction(db, stores, "readonly", body);
}

/**
 * A write. Resolves when the transaction has committed.
 *
 * Same thunk contract as `readTransaction`, for the one write that has to
 * *return* what it wrote (`writeSettings` reports the merged record). A write
 * that needs no result returns `() => undefined`, which is how "nothing to
 * report" is spelled rather than by a second signature.
 */
export function writeTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  body: (scope: TransactionScope) => () => T,
): Promise<T> {
  return runTransaction(db, stores, "readwrite", body);
}
