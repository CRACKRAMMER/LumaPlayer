/**
 * The memory backend's storage (§ 三十).
 *
 * The repository is `library-core`'s own `MemoryLibraryRepository` — the
 * reference implementation, not a second one written here. The platform layer
 * adds only the two questions the contract asks beyond storage, and the honest
 * answers are "there is no quota" and "there is nothing to persist":
 *
 *  - `estimate()` returns `undefined`. An in-memory store's usage is a number
 *    nobody can act on, and the UI renders a quota bar from it — so a made-up
 *    figure is worse than no figure. `contracts/storage.ts`'s header says the
 *    same thing about the field.
 *  - `requestPersistence()` returns `false`: there is no eviction to be exempt
 *    from, and `false` is the answer the contract defines as "not granted, or
 *    not supported" rather than an error.
 *
 * A caller that needs a `LibraryRepository` and nothing else should use
 * `MemoryLibraryRepository` directly; this wrapper exists so the *adapter* is
 * complete, and so a test that swaps the adapter's storage for a populated
 * repository exercises the same shape as the browser.
 */

import { MemoryLibraryRepository, type LibraryRepository } from "@luma/library-core";
import type { StorageContract } from "../contracts/storage";

export interface MemoryStorageOptions {
  /** A repository to wrap, already populated. Defaults to a fresh one. */
  readonly repository?: LibraryRepository;
}

export function createMemoryStorage(options: MemoryStorageOptions = {}): StorageContract {
  return {
    kind: "memory",
    repository: options.repository ?? new MemoryLibraryRepository(),
    async estimate(): Promise<undefined> {
      return undefined;
    },
    async requestPersistence(): Promise<boolean> {
      return false;
    },
  };
}
