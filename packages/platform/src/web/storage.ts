/**
 * The web `StorageContract` (§ 三十).
 *
 * Two questions the library domain deliberately does not ask, both answered by
 * the browser's `StorageManager` and both optional by design:
 *
 *  - **`estimate()`** — how full the origin is. Best-effort, and the type says
 *    so: browsers round, some report `usage` without a `quota`, and jsdom has no
 *    `StorageManager` at all. It backs a warning ("Luma's storage is 92% full"),
 *    never a pre-flight check that refuses a write.
 *  - **`requestPersistence()`** — whether the library is exempt from eviction.
 *    `false` means "not granted", which is the common answer for a site nobody
 *    has bookmarked, and it is not an error: the library works, it is simply
 *    first in line when the browser needs space. The UI is expected to say so
 *    once rather than to nag.
 */

import type { LibraryRepository } from "@luma/library-core";
import type { StorageContract, StorageEstimate } from "../contracts/storage";

/** The `StorageManager` surface this module uses. */
export interface StorageManagerLike {
  estimate?(): Promise<{ usage?: number; quota?: number }>;
  persist?(): Promise<boolean>;
  persisted?(): Promise<boolean>;
}

export interface WebStorageOptions {
  readonly repository: LibraryRepository;
  /** Defaults to `navigator.storage`. Injected so a test can supply one. */
  readonly manager?: StorageManagerLike;
}

export function createWebStorage(options: WebStorageOptions): StorageContract {
  return {
    kind: "indexeddb",
    repository: options.repository,
    async estimate(): Promise<StorageEstimate | undefined> {
      const manager = options.manager;
      if (manager?.estimate === undefined) return undefined;
      try {
        const estimate = await manager.estimate();
        return {
          // Absent, not zero — and absent, not a key holding `undefined`. A
          // runtime that reports usage without a quota is not a runtime with an
          // empty quota, and a UI that renders `0 B` would be lying about a
          // number it was never given. The `undefined`-valued key is the same
          // lie one step later: it survives `Object.keys`, an Inspector and a
          // spread, and reads as "reported, no value". These estimates are
          // pasted into bug reports, where the distinction is the whole point
          // (see `estimateOrNothing` in `index.ts`).
          ...(estimate.usage === undefined ? {} : { usageBytes: estimate.usage }),
          ...(estimate.quota === undefined ? {} : { quotaBytes: estimate.quota }),
          persisted: await persisted(manager),
        };
      } catch {
        // A browser that refuses `estimate()` (an opaque origin, a policy) has
        // simply not answered the question. There is no partial answer worth
        // inventing and nothing the caller could do with the failure.
        return undefined;
      }
    },
    async requestPersistence(): Promise<boolean> {
      const manager = options.manager;
      if (manager?.persist === undefined) return false;
      try {
        return await manager.persist();
      } catch {
        // Denied, or refused for a reason the API does not report. Both mean
        // the same thing to the caller.
        return false;
      }
    },
  };
}

async function persisted(manager: StorageManagerLike): Promise<boolean> {
  if (manager.persisted === undefined) return false;
  try {
    return await manager.persisted();
  } catch {
    return false;
  }
}
