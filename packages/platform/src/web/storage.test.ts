/**
 * The web `StorageContract` (§ 三十).
 *
 * The shape of this half of the contract is "best effort, and honest about it",
 * so the assertions are about the *absences* as much as the values:
 *
 *  - `undefined` where the runtime did not answer, rather than `{ usage: 0 }` —
 *    a UI that renders "0 B" for a browser that refused to estimate is showing a
 *    number it was never given, and a user who acts on it evicts a library that
 *    was never full;
 *  - `false` for a refusal to persist, which is the ordinary answer for a site
 *    nobody has bookmarked, not an error;
 *  - an `estimate()` that throws is the same as one that is absent, because a
 *    runtime that refuses the question has not answered it differently.
 *
 * What jsdom cannot exercise, and what is therefore not asserted: a real quota.
 * jsdom has no `StorageManager` at all, so every test here injects one; the
 * refusal paths are driven by a manager that throws or returns partial data,
 * which is the same shape the browser produces. Nothing here proves that
 * Chrome reports what Chrome reports.
 */

import { describe, expect, it } from "vitest";
import { MemoryLibraryRepository } from "@luma/library-core";
import { createWebStorage, type StorageManagerLike } from "./storage";

function storageWith(manager: StorageManagerLike | undefined) {
  const repository = new MemoryLibraryRepository();
  return {
    repository,
    storage: createWebStorage(
      manager === undefined ? { repository } : { repository, manager },
    ),
  };
}

describe("the storage record", () => {
  it("hands back the repository it was given, unchanged", () => {
    // The contract carries the repository rather than wrapping it: the domain
    // must not be handed a platform dialect, and a wrapper here would be exactly
    // that, one method at a time, until the two disagreed.
    const { repository, storage } = storageWith(undefined);
    expect(storage.repository).toBe(repository);
    expect(storage.kind).toBe("indexeddb");
  });
});

describe("estimate", () => {
  it("reports the rounded byte counts the runtime gave", async () => {
    const { storage } = storageWith({
      estimate: () => Promise.resolve({ usage: 4_200_000, quota: 100_000_000 }),
      persisted: () => Promise.resolve(true),
    });
    expect(await storage.estimate()).toEqual({
      usageBytes: 4_200_000,
      quotaBytes: 100_000_000,
      persisted: true,
    });
  });

  it("leaves a field absent when the runtime did not report it", async () => {
    // `usage` without `quota` happens, and a runtime with no `persisted()` is
    // simply a runtime that has not said. Both are absent rather than zero,
    // because `0` is a claim and absence is not.
    const { storage } = storageWith({ estimate: () => Promise.resolve({ usage: 10 }) });
    const estimate = await storage.estimate();
    expect(estimate).toEqual({ usageBytes: 10, persisted: false });
    expect(estimate !== undefined && "quotaBytes" in estimate).toBe(false);
  });

  it("is undefined where there is no StorageManager at all", async () => {
    // jsdom, and any WebView with the API removed. Not an error: a caller that
    // gets `undefined` simply does not show a storage meter.
    expect(await storageWith(undefined).storage.estimate()).toBeUndefined();
    expect(await storageWith({}).storage.estimate()).toBeUndefined();
  });

  it("is undefined when the runtime refuses to estimate", async () => {
    // An opaque origin, a permissions policy, a private window: the API rejects.
    // There is no partial answer worth inventing and nothing the caller could do
    // with the failure, so it does not become an exception the UI has to catch.
    const { storage } = storageWith({
      estimate: () => Promise.reject(new DOMException("Nope.", "SecurityError")),
    });
    await expect(storage.estimate()).resolves.toBeUndefined();
  });

  it("still reports the estimate when only the persistence query failed", async () => {
    // The two are separate questions. A runtime that cannot answer "is this
    // persisted?" has still answered "how full is this?".
    const { storage } = storageWith({
      estimate: () => Promise.resolve({ usage: 1, quota: 2 }),
      persisted: () => Promise.reject(new Error("unsupported")),
    });
    expect(await storage.estimate()).toEqual({ usageBytes: 1, quotaBytes: 2, persisted: false });
  });
});

describe("requestPersistence", () => {
  it("reports what the runtime granted", async () => {
    const { storage } = storageWith({ persist: () => Promise.resolve(true) });
    await expect(storage.requestPersistence()).resolves.toBe(true);
  });

  it("reports a refusal as false, not as an error", async () => {
    // The common answer, and not a failure: the library works, it is simply
    // first in line for eviction. Throwing here would make a UI treat a normal
    // browser policy decision as a storage fault.
    const { storage } = storageWith({ persist: () => Promise.resolve(false) });
    await expect(storage.requestPersistence()).resolves.toBe(false);
  });

  it("reports a throwing persist() as false", async () => {
    const { storage } = storageWith({
      persist: () => Promise.reject(new DOMException("Blocked.", "SecurityError")),
    });
    await expect(storage.requestPersistence()).resolves.toBe(false);
  });

  it("reports false where there is nothing to ask", async () => {
    expect(await storageWith({ estimate: () => Promise.resolve({}) }).storage.requestPersistence()).toBe(
      false,
    );
  });
});
