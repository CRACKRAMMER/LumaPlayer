/**
 * The mutation vocabulary, and the single applier every write goes through.
 *
 * ## Why one applier
 *
 * `MemoryLibraryRepository` makes this argument in its own header and it holds
 * identically here: a direct mutation and a buffered transaction must be the
 * *same* code path, or the two drift, and the drift only shows up in the
 * transaction case — the one nobody exercises by hand. So every mutating method
 * on the repository builds a `Mutation[]` and hands it to `applyMutations`,
 * exactly as `transaction` does with its buffer.
 *
 * ## Why the buffer is a separate object from the applier
 *
 * `transaction(work)` cannot hold a transaction open across `work` — `work` is
 * async and an `await` inside an IndexedDB transaction ends it. The session it
 * hands the caller therefore only appends to an array (which is why the
 * contract made it write-only and synchronous), and the array is applied in one
 * transaction *after* `work` resolves. A throw never reaches the applier, so
 * nothing is written — the same guarantee the reference implementation gets
 * from having no try/catch there either.
 */

import {
  DEFAULT_HISTORY_POLICY,
  applySettingsPatch,
  mergeFavourite,
  type HistoryEntry,
  type LibraryFolder,
  type LibraryItem,
  type LibrarySettingsPatch,
  type LibraryTransaction,
  type PlaybackProgress,
  type PlaylistDocument,
  type SettingsRecord,
} from "@luma/library-core";
import {
  FOLDERS_STORE,
  HISTORY_PLAYED_AT_INDEX,
  HISTORY_STORE,
  ITEMS_STORE,
  PLAYLISTS_STORE,
  PROGRESS_STORE,
  SETTINGS_RECORD_KEY,
  SETTINGS_STORE,
  type TransactionScope,
} from "./database";

export type Mutation =
  | { readonly kind: "upsert-items"; readonly items: readonly LibraryItem[] }
  | { readonly kind: "delete-items"; readonly ids: readonly string[] }
  | {
      readonly kind: "set-favourite";
      readonly ids: readonly string[];
      readonly favourite: boolean;
      readonly at: number;
    }
  | { readonly kind: "put-progress"; readonly entries: readonly PlaybackProgress[] }
  | { readonly kind: "delete-progress"; readonly mediaIds: readonly string[] }
  | {
      readonly kind: "append-history";
      readonly entries: readonly HistoryEntry[];
      readonly retain: number;
    }
  | { readonly kind: "delete-history-entry"; readonly id: string }
  | { readonly kind: "clear-history" }
  | { readonly kind: "put-playlist"; readonly playlist: PlaylistDocument }
  | { readonly kind: "delete-playlist"; readonly id: string }
  | { readonly kind: "put-folder"; readonly folder: LibraryFolder }
  | { readonly kind: "delete-folder"; readonly id: string }
  | { readonly kind: "write-settings"; readonly patch: LibrarySettingsPatch };

/** Which stores a set of mutations touches, so a write never locks a store it does not use. */
export function storesFor(mutations: readonly Mutation[]): readonly string[] {
  const stores = new Set<string>();
  for (const mutation of mutations) {
    switch (mutation.kind) {
      case "upsert-items":
      case "delete-items":
      case "set-favourite":
        stores.add(ITEMS_STORE);
        break;
      case "put-progress":
      case "delete-progress":
        stores.add(PROGRESS_STORE);
        break;
      case "append-history":
      case "delete-history-entry":
      case "clear-history":
        stores.add(HISTORY_STORE);
        break;
      case "put-playlist":
      case "delete-playlist":
        stores.add(PLAYLISTS_STORE);
        break;
      case "put-folder":
      case "delete-folder":
        stores.add(FOLDERS_STORE);
        break;
      case "write-settings":
        stores.add(SETTINGS_STORE);
        break;
    }
  }
  return [...stores];
}

/**
 * One favourite mutation, until its read answers.
 *
 * Mutable, and read from a callback, because a later mutation in the same write
 * may still cancel it — see `applyMutations`.
 */
interface FavouriteDecision {
  favourite: boolean;
  at: number;
  /** Set when a later mutation in this same write writes the row. */
  cancelled: boolean;
}

/**
 * One row's queued favourite decisions, and which of them is in flight.
 *
 * The head is an index rather than a `shift` for one reason: the decision being
 * applied has *not been written yet* when the walk moves on, so it is still
 * cancellable, and `shift` would take it out of the array that cancel walks —
 * leaving exactly the decision most able to undo a later write as the one that
 * cannot be cancelled.
 */
interface FavouriteQueue {
  readonly decisions: FavouriteDecision[];
  head: number;
}

/**
 * Apply every mutation inside one already-open transaction. Synchronous by design.
 *
 * ## Why the two read-modify-write cases keep state
 *
 * A plain write is position-faithful: requests are executed in the order they
 * were made, so issuing them in the mutation's order *is* applying the mutations
 * in that order. A **read-modify-write is not**: its write is queued only once
 * its read has answered, which is after every request issued during this walk.
 * Two divergences follow from that, and both are the kind that shows up as a
 * user's write silently not happening:
 *
 *  - Two read-modify-writes on the same row, issued together, would both read
 *    the value from *before* either was written — so two settings patches in one
 *    transaction would keep only the last, which is the losing-write bug the
 *    buffered transaction exists to prevent, one level down.
 *  - A read-modify-write followed by a write to the same row would apply its
 *    write *after* that write, undoing it: a favourite set before a delete would
 *    put the row back, an item the user removed still sitting in their library.
 *
 * So neither is issued blind. A row's read-modify-writes are queued and applied
 * one at a time, each issued from the previous one's completion — the only point
 * at which reading the current value means what it says. And a mutation that
 * writes a row *cancels* the decisions queued before it for that row, because
 * applying them afterwards would overwrite it. The whole walk below finishes
 * before any of those callbacks runs, which is what makes "a later mutation" a
 * fact this code can act on.
 */
export function applyMutations(scope: TransactionScope, mutations: readonly Mutation[]): void {
  const favourites = new Map<string, FavouriteQueue>();
  const settings: LibrarySettingsPatch[] = [];
  // The settings row has one queue for the whole write, and this is what keeps a
  // second patch from starting a second one: the first patch's write and the
  // second patch's read would then race, and the read would win.
  let settingsStarted = false;
  // Defer history trimming until all history mutations in this transaction have
  // been issued, so multiple `append-history` calls or a trailing `clear-history`
  // never race cursor deletions against subsequent puts.
  let deferredHistoryRetain: number | undefined;

  for (const mutation of mutations) {
    switch (mutation.kind) {
      case "upsert-items":
        for (const item of mutation.items) {
          cancelQueuedFavourites(favourites, item.id);
          scope.put(ITEMS_STORE, item);
        }
        break;

      case "delete-items":
        for (const id of mutation.ids) {
          cancelQueuedFavourites(favourites, id);
          scope.remove(ITEMS_STORE, id);
        }
        break;

      case "set-favourite":
        for (const id of mutation.ids) {
          const decision: FavouriteDecision = {
            favourite: mutation.favourite,
            at: mutation.at,
            cancelled: false,
          };
          const queued = favourites.get(id);
          if (queued !== undefined) {
            queued.decisions.push(decision);
            continue;
          }
          // The queue is created and driven once, at the row's first mutation,
          // so anything queued later is applied after it rather than beside it.
          const queue: FavouriteQueue = { decisions: [decision], head: 0 };
          favourites.set(id, queue);
          applyFavourite(scope, id, queue);
        }
        break;

      case "put-progress":
        for (const entry of mutation.entries) scope.put(PROGRESS_STORE, entry);
        break;

      case "delete-progress":
        for (const mediaId of mutation.mediaIds) scope.remove(PROGRESS_STORE, mediaId);
        break;

      case "append-history":
        for (const entry of mutation.entries) scope.put(HISTORY_STORE, entry);
        deferredHistoryRetain =
          deferredHistoryRetain === undefined
            ? mutation.retain
            : Math.min(deferredHistoryRetain, mutation.retain);
        break;

      case "delete-history-entry":
        scope.remove(HISTORY_STORE, mutation.id);
        break;

      case "clear-history":
        scope.clear(HISTORY_STORE);
        deferredHistoryRetain = undefined;
        break;

      case "put-playlist":
        scope.put(PLAYLISTS_STORE, mutation.playlist);
        break;

      case "delete-playlist":
        scope.remove(PLAYLISTS_STORE, mutation.id);
        break;

      case "put-folder":
        scope.put(FOLDERS_STORE, mutation.folder);
        break;

      case "delete-folder":
        scope.remove(FOLDERS_STORE, mutation.id);
        break;

      case "write-settings":
        // One row, so one queue: the first patch issues the read and each later
        // patch is applied after the one before it has been written.
        //
        // The flag rather than `settings.length === 1`, because the queue is
        // consumed synchronously: `applySettings` hands the patch straight to
        // `writeSettingsPatch`, so by the time a second patch is pushed the
        // queue is empty again and a length check would start a *second* read —
        // the racing read this queue exists to prevent.
        settings.push(mutation.patch);
        if (!settingsStarted) {
          settingsStarted = true;
          applySettings(scope, settings);
        }
        break;
    }
  }

  if (deferredHistoryRetain !== undefined) {
    trimHistory(scope, deferredHistoryRetain);
  }
}

/** Drop every favourite decision queued for a row a later mutation now writes. */
function cancelQueuedFavourites(favourites: ReadonlyMap<string, FavouriteQueue>, id: string): void {
  const queue = favourites.get(id);
  if (queue === undefined) return;
  // From the head, so the in-flight decision is cancelled too: it has not been
  // written yet, and it is the one that would land *after* the write that
  // cancelled it.
  for (const [index, decision] of queue.decisions.entries()) {
    if (index >= queue.head) decision.cancelled = true;
  }
}

/**
 * Apply one row's favourite toggles in the order they were made.
 *
 * Each read is issued from the previous write's completion rather than up front,
 * because a read issued before that write is executed answers from the state
 * before it — see `applyMutations`.
 */
function applyFavourite(scope: TransactionScope, id: string, queue: FavouriteQueue): void {
  const decision = queue.decisions[queue.head];
  if (decision === undefined) return;

  scope.get<LibraryItem>(ITEMS_STORE, id, (item) => {
    // Advanced before anything is acted on, so a decision is never applied twice
    // and the next one is the head however this one turns out. The decision
    // itself is still reachable from the queue while its own read is out, which
    // is what lets a later mutation in the same write cancel it.
    queue.head += 1;

    // A favourite toggle for an item that is gone is not an error: the user
    // clicked a row a concurrent scan removed. Skip it, as the reference
    // implementation does — and skip a cancelled one, which a later mutation in
    // this write has superseded.
    if (item === undefined || decision.cancelled) {
      applyFavourite(scope, id, queue);
      return;
    }
    scope.put(ITEMS_STORE, mergeFavourite(item, decision.favourite, decision.at), () => {
      applyFavourite(scope, id, queue);
    });
  });
}

/** Apply the settings patches in the order they were made, one after the other. */
function applySettings(scope: TransactionScope, queue: LibrarySettingsPatch[]): void {
  const patch = queue.shift();
  if (patch === undefined) return;
  writeSettingsPatch(scope, patch, () => applySettings(scope, queue));
}

/**
 * Keep only the newest `retain` history entries, without reading them.
 *
 * The index cursor walks in `playedAt` order and the deletions use the primary
 * key, so no entry value is ever deserialised — which is the cost
 * `appendHistory`'s `retain` parameter exists to avoid, and the reason the
 * index exists at all.
 *
 * ## The one place this differs from the reference implementation, on purpose
 *
 * `MemoryLibraryRepository` trims by sorting with `compareHistory`, whose
 * tie-break is `id` ascending. The cursor yields `(playedAt desc, id desc)`
 * because that is the only order an IndexedDB key cursor can walk. The two
 * differ *only* when entries share the exact boundary millisecond, and then
 * only in which of two simultaneous plays survives — the set kept is still the
 * newest `retain` by `playedAt`, which is what the contract fixes ("the backend
 * drops the oldest entries beyond it"). Loading every entry value to sort it
 * exactly is the cost this parameter exists to avoid, so the cheaper rule wins
 * and the difference is written down here rather than discovered later.
 */
function trimHistory(scope: TransactionScope, retain: number): void {
  let remaining = retain;
  scope.keyCursor(
    HISTORY_STORE,
    { index: HISTORY_PLAYED_AT_INDEX, direction: "prev" },
    (entry) => {
      if (remaining > 0) {
        // `advance` skips the kept entries in one step rather than iterating
        // them, and skips without reading them. It throws on 0, which is why a
        // retention of zero falls through to the delete below instead.
        const skip = remaining;
        remaining = 0;
        return skip;
      }
      scope.remove(HISTORY_STORE, entry.primaryKey);
      return "next";
    },
  );
}

/**
 * Merge a patch into the stored settings row.
 *
 * Read-modify-write in one transaction, for the same reason the favourite
 * toggle is: two patches must compose, and reading in one transaction and
 * writing in another loses whichever one arrived second.
 *
 * `onApplied` exists for `writeSettings`, which has to *return* the merged
 * record, and for `applySettings`, which applies the next patch of the same
 * write once this one has landed. Reporting the value from here rather than
 * having the repository merge a second time keeps `applySettingsPatch` (the
 * domain's rule) the only implementation of "merge a patch".
 *
 * `onApplied` runs inside the transaction, so the caller must stay inside it
 * too: assigning, or issuing the next request — never an `await`, which would
 * end the transaction before the write is committed.
 */
export function writeSettingsPatch(
  scope: TransactionScope,
  patch: LibrarySettingsPatch,
  onApplied?: (record: SettingsRecord) => void,
): void {
  scope.get<SettingsRow>(SETTINGS_STORE, SETTINGS_RECORD_KEY, (row) => {
    const next = applySettingsPatch(row?.value ?? {}, patch);
    scope.put(SETTINGS_STORE, { key: SETTINGS_RECORD_KEY, value: next } satisfies SettingsRow, () =>
      onApplied?.(next),
    );
  });
}

export interface SettingsRow {
  readonly key: string;
  readonly value: SettingsRecord;
}

/** Retention used when a caller does not name one; the domain's own default. */
export const DEFAULT_RETAIN = DEFAULT_HISTORY_POLICY.maxEntries;

export interface TransactionBuffer {
  readonly session: LibraryTransaction;
  readonly mutations: Mutation[];
}

/**
 * The write-only session `transaction` hands out.
 *
 * It is a plain object rather than the repository itself, which is what makes
 * the contract's "write-only" promise *structurally* true: there is no `getItem`
 * on it to call. A test asserts the shape, because the promise is worth more
 * than the comment that makes it.
 */
export function createTransactionBuffer(): TransactionBuffer {
  const mutations: Mutation[] = [];
  const session: LibraryTransaction = {
    upsertItems: (items) => {
      mutations.push({ kind: "upsert-items", items: [...items] });
    },
    deleteItems: (ids) => {
      mutations.push({ kind: "delete-items", ids: [...ids] });
    },
    setFavourite: (ids, favourite, at) => {
      mutations.push({ kind: "set-favourite", ids: [...ids], favourite, at });
    },
    putProgress: (entries) => {
      mutations.push({ kind: "put-progress", entries: [...entries] });
    },
    deleteProgress: (mediaIds) => {
      mutations.push({ kind: "delete-progress", mediaIds: [...mediaIds] });
    },
    appendHistory: (entries, options) => {
      mutations.push({
        kind: "append-history",
        entries: [...entries],
        retain: normaliseRetain(options?.retain),
      });
    },
    deleteHistoryEntry: (id) => {
      mutations.push({ kind: "delete-history-entry", id });
    },
    clearHistory: () => {
      mutations.push({ kind: "clear-history" });
    },
    putPlaylist: (playlist) => {
      mutations.push({ kind: "put-playlist", playlist });
    },
    deletePlaylist: (id) => {
      mutations.push({ kind: "delete-playlist", id });
    },
    putFolder: (folder) => {
      mutations.push({ kind: "put-folder", folder });
    },
    deleteFolder: (id) => {
      mutations.push({ kind: "delete-folder", id });
    },
    writeSettings: (patch) => {
      mutations.push({ kind: "write-settings", patch });
    },
  };
  return { session, mutations };
}

/**
 * A retention value that can be used as a cursor count.
 *
 * The reference implementation assigns straight into `Array.length`, where a
 * negative value throws a `RangeError` from inside the applier; here it would
 * reach `IDBCursor.advance` and throw a `TypeError`. Neither is a useful
 * failure for "trim to zero", so it is clamped once, here.
 */
export function normaliseRetain(retain: number | undefined): number {
  if (retain === undefined || !Number.isFinite(retain)) return DEFAULT_RETAIN;
  return Math.max(0, Math.floor(retain));
}
