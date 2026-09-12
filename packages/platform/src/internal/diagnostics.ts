/**
 * The two readings diagnostics needs and must never fail on.
 *
 * Both backends build a `PlatformDiagnostics` record (§ 八十五) and both hit the
 * same two problems: `estimate()` is optional and may reject, and `versions()`
 * is an IPC round trip on one side and a constant on the other. Diagnostics are
 * what a user pastes into a bug report, so the rule for both is that a failure
 * degrades to an *absent* value rather than to an error — a diagnostics panel
 * that refuses to open is a bug report with nothing in it.
 *
 * Shared rather than written twice because the subtle part is the shape of the
 * success case: `{ estimate: undefined }` and `{}` are the same object to a `?.`
 * read and *different* objects to a serialiser, and only the second renders as
 * "not reported" rather than as a zero somebody will read as "empty".
 */

import type { PlatformDiagnostics } from "../adapter";
import type { StorageContract } from "../contracts/storage";

/** The storage reading, or an object with no `estimate` field at all. */
export async function estimateOrNothing(
  storage: StorageContract,
): Promise<{ estimate?: PlatformDiagnostics["storage"]["estimate"] }> {
  try {
    const estimate = await storage.estimate();
    return estimate === undefined ? {} : { estimate };
  } catch {
    return {};
  }
}
