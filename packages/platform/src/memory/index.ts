/**
 * The in-memory backend: every capability implemented against state that lives
 * in a `Map`.
 *
 * This is what other packages' tests and the showcase app use, so it is a
 * *platform*, not a mock: `createMemoryPlatformAdapter` returns a real
 * `PlatformAdapter` whose parts do real work — a real walk over a real tree, a
 * real probe through `media-core`'s own ffprobe mapper, a real repository
 * (`library-core`'s reference implementation), real guards. What it does not have
 * is an operating system, which is the only thing it fakes.
 *
 * ## What it is for
 *
 *  - **A test for a screen** that must render on a platform with a file manager,
 *    media keys and a second launch: set `capabilities`, drive
 *    `mediaControls.press("next")`, `launch.deliver([...])`, `dragDrop.drop(...)`
 *    and assert on what the app did. No DOM, no permissions, no timing.
 *  - **A test for a scan**: put files in the tree, add a folder, run
 *    `LibraryScanner` against `scanning`, then change the tree and scan again.
 *    `probedLocations` is how an incremental-scan test proves nothing was
 *    re-probed (§ 二十九).
 *  - **The showcase app**, which needs a library with content on first paint. The
 *    same fixture that seeds a test seeds the showcase.
 *
 * ## What it deliberately is not
 *
 * Not a fake *browser*: there is no `FileSystemDirectoryHandle`, no `Blob` and no
 * DOM here, because the memory backend is reached through the same contract as
 * the other two and nothing above it should be able to tell which one it has.
 * A test of the browser's own behaviour belongs with `web/*` and the objects it
 * actually reads.
 */

import type { PlatformAdapter, PlatformCapabilities, PlatformDiagnostics } from "../adapter";
import type { StorageContract } from "../contracts/storage";
import { MemoryDialogAdapter } from "./dialogs";
import { MemoryDragDropAdapter } from "./drag-drop";
import { MemoryFileTree } from "./library";
import {
  MemoryEnumerator,
  MemoryProber,
  type MemoryEnumeratorOptions,
  type MemoryProberOptions,
} from "./scan";
import { createMemoryStorage } from "./storage";
import {
  MEMORY_CAPABILITIES,
  MemorySystemAdapter,
  type MemorySystemOptions,
} from "./system";

export { dropPayload, MemoryDragDropAdapter, type DropPayloadInit } from "./drag-drop";
export { MemoryDialogAdapter, type DialogCall, type MemoryDialogScript } from "./dialogs";
export {
  MEMORY_DEFAULT_MODIFIED_AT,
  MEMORY_DEFAULT_SIZE,
  MemoryFileTree,
  compareLocations,
  type MemoryFileOptions,
  type MemoryNode,
  type MemoryNodeKind,
} from "./library";
export {
  MemoryEnumerator,
  MemoryProber,
  videoFixture,
  type MemoryEnumeratorOptions,
  type MemoryProbeFixture,
  type MemoryProberOptions,
} from "./scan";
export { createMemoryStorage, type MemoryStorageOptions } from "./storage";
export {
  MEMORY_CAPABILITIES,
  MemoryLaunch,
  MemoryMediaControls,
  MemorySystemAdapter,
  MemoryWindow,
  type MemorySystemOptions,
} from "./system";

export interface MemoryPlatformOptions {
  /** Overrides for the fake's capability record. See `MEMORY_CAPABILITIES`. */
  readonly capabilities?: Partial<PlatformCapabilities>;
  /** The filesystem a scan walks. Defaults to an empty tree. */
  readonly tree?: MemoryFileTree;
  readonly enumerator?: Omit<MemoryEnumeratorOptions, "tree">;
  readonly prober?: Omit<MemoryProberOptions, "tree">;
  readonly system?: MemorySystemOptions;
  /** A repository to wrap, already populated. Defaults to a fresh one. */
  readonly storage?: StorageContract;
}

export function createMemoryPlatformAdapter(
  options: MemoryPlatformOptions = {},
): PlatformAdapter {
  const tree = options.tree ?? new MemoryFileTree();
  const capabilities: PlatformCapabilities = {
    ...MEMORY_CAPABILITIES,
    ...options.capabilities,
  };

  const storage = options.storage ?? createMemoryStorage();
  const dialogs = new MemoryDialogAdapter();
  const dragDrop = new MemoryDragDropAdapter();
  const system = new MemorySystemAdapter({
    ...options.system,
    // After the spread, deliberately: the record the *app* reads is the record
    // the system enforces, so the adapter's merged capabilities win over any
    // partial one handed to the system directly. A fake whose methods ignored
    // the capability record would let a UI that ignores it pass its tests.
    capabilities,
  });
  const enumerator = new MemoryEnumerator({ tree, ...options.enumerator });
  const prober = new MemoryProber({ tree, ...options.prober });

  let disposed = false;

  return {
    kind: "memory",
    capabilities,
    storage,
    dialogs,
    dragDrop,
    system,
    mediaTools: {
      probeEngine: capabilities.probeEngine,
      // A fake can *produce* a probe result from a fixture, but nothing here
      // runs ffmpeg, so the inventory is empty — the same honest answer the
      // browser gives, for the same reason.
      available: [],
      async versions(): Promise<Record<never, string>> {
        return {};
      },
    },
    scanning: { enumerator, prober },
    async diagnostics(): Promise<PlatformDiagnostics> {
      return {
        platform: "memory",
        info: system.info,
        capabilities,
        // No estimate: `createMemoryStorage` argues why an in-memory store must
        // not invent one.
        storage: { kind: storage.kind },
        toolVersions: {},
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dragDrop.dispose();
      // The tree is deliberately *not* cleared: a test that disposes an adapter
      // mid-suite and then asserts on the fixture it built would otherwise be
      // asserting against an empty tree, and the fixture outlives the adapter
      // that walked it. A caller that wants it gone calls `tree.clear()`.
    },
  };
}
