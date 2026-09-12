/**
 * `createMemoryStorage` — the thinnest wrapper in the backend.
 *
 * It exists so the adapter is complete, and the two things it decides are both
 * "we do not know": there is no quota to report and nothing to persist. The test
 * asserts those as *absences* rather than as zeros, because that is the whole
 * distinction — `estimate()` returning `{ usageBytes: 0 }` would be a claim that
 * the store is empty, and the UI renders a quota bar from the number.
 *
 * The repository itself is `library-core`'s own `MemoryLibraryRepository`, so what
 * is asserted about it here is only that it is passed through rather than wrapped
 * in something the domain would not recognise.
 */

import { describe, expect, it } from "vitest";
import { MemoryLibraryRepository } from "@luma/library-core";
import { createMemoryStorage } from "./storage";

describe("createMemoryStorage", () => {
  it("reports itself as the memory backend, with a real repository", () => {
    const storage = createMemoryStorage();
    expect(storage.kind).toBe("memory");
    // A genuine `MemoryLibraryRepository`, not a stub: the adapter's storage has
    // to satisfy `LibraryRepository` for other packages' tests to run a scan
    // against it, and the class identity is what proves that.
    expect(storage.repository).toBeInstanceOf(MemoryLibraryRepository);
  });

  it("wraps a repository it was handed instead of making its own", () => {
    // How a test or the showcase starts from a populated library without going
    // through a scan: build the repository, wrap it, assert on what the app does
    // with what is already there.
    const repository = new MemoryLibraryRepository();
    expect(createMemoryStorage({ repository }).repository).toBe(repository);
  });

  it("reports no estimate at all, rather than a zero", async () => {
    // `undefined`, not `{ usageBytes: 0 }`: an in-memory store's usage is a number
    // nobody can act on, and a zero would be a claim about the user's disk that a
    // quota bar would then render.
    await expect(createMemoryStorage().estimate()).resolves.toBeUndefined();
  });

  it("reports persistence as 'not granted or not supported'", async () => {
    // `false` rather than a throw or a rejection: the contract defines it as an
    // optimisation, and there is no eviction for an in-memory `Map` to be exempt
    // from. A caller that treated `false` as fatal would break every memory-backed
    // test, which is itself a useful thing to be able to check.
    await expect(createMemoryStorage().requestPersistence()).resolves.toBe(false);
  });

  it("answers the same way every time, because nothing about it changes", async () => {
    const storage = createMemoryStorage();
    const answers = await Promise.all([storage.estimate(), storage.estimate(), storage.requestPersistence()]);
    expect(answers).toEqual([undefined, undefined, false]);
  });
});
