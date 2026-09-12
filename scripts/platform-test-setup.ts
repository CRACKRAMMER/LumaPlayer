import "fake-indexeddb/auto";

/**
 * Extra setup for `@luma/platform`, on top of the shared jsdom setup.
 *
 * One line, and it is the line the package cannot do without. jsdom ships no
 * IndexedDB, and IndexedDB is what the web library repository is built on — the
 * default backend on every platform Luma runs in a browser.
 *
 * `fake-indexeddb/auto` installs a real implementation onto the globals, not a
 * mock: the same transaction model, the same auto-commit when the microtask
 * queue drains mid-transaction, the same structured-clone rules that reject a
 * function or a class instance stored as a value. That fidelity is the point.
 * The hardest thing about writing this repository is that an `await` inside a
 * transaction ends it, and a test double that quietly permitted that would let
 * exactly the bug this package must not have pass review.
 *
 * The desktop adapter needs none of this: its storage lives in Rust, behind the
 * command boundary, and its tests run against a stub of that boundary.
 */
