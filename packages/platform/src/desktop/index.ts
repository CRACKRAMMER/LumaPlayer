/**
 * The Tauri backend (§ 一百零八: one place that knows it is a desktop app).
 *
 * `createDesktopPlatformAdapter` composes the pieces — storage, dialogs, drag
 * and drop, system integration, media tools, the two scanning ports — behind
 * `PlatformAdapter`, and owns their lifetime so `dispose()` releases everything.
 * It is the desktop mirror of `web/index.ts`, and the mirrored shape is the
 * point: an app's entry point differs by one import and the rest of the app
 * cannot tell which backend it was given.
 *
 * ## Why it is `async`, when the web one is not
 *
 * `PlatformCapabilities` is synchronous by contract, because the UI branches on
 * it during its first render. Two of its fields are facts about *this machine*
 * that only Rust knows: whether ffprobe exists (`probeEngine`) and what the OS
 * is (`info`, which decides how `~` is expanded and whether a folder is
 * case-insensitive). Both are read once here, before anything renders, so every
 * field of the capability record is a fact rather than an assumption corrected a
 * frame later — which is the difference between a "Convert" button that appears
 * and fails and one that never appears on a machine that could not have run it.
 *
 * ## Storage is IndexedDB, and `storage.kind` says so
 *
 * `adapter.ts`'s fifth obligation asks for `kind: "sqlite"` and a `LibraryRepository`
 * over a database in Rust. That layer does not exist, and this is the one place
 * where the honest thing is to report what *is* there rather than to satisfy the
 * letter of the obligation: `createWebStorage` over `IndexedDbLibraryRepository`
 * is a real, tested repository, and `kind: "indexeddb"` is the truth about it.
 * A `"sqlite"` label on an IndexedDB store would be a lie a bug report repeats.
 *
 * The consequence a user can meet: the library lives in the WebView's own
 * storage, so clearing site data removes it, and the desktop app cannot open a
 * library a *browser* tab wrote even though both are on the same machine. It is
 * recorded in `docs/KNOWN_LIMITATIONS.md` under known limitations.
 *
 * When IndexedDB is missing entirely, the adapter falls back to the in-memory
 * repository and reports `persistentStorage: false` — the capability the UI is
 * supposed to read before it offers to add a folder. A library that silently
 * evaporated on restart would be worse than one the UI warned about.
 */

import { IndexedDbLibraryRepository } from "../web/indexeddb/repository";
import { createWebStorage } from "../web/storage";
import { extensionsForKind } from "@luma/media-core";
import type {
  FolderAccessState,
  GrantedFolderStatus,
  LocalFolderAccessContract,
  PlatformAdapter,
  PlatformCapabilities,
  PlatformDiagnostics,
  ScanningPorts,
} from "../adapter";
import type { MediaToolName } from "../contracts/media-tools";
import type { StorageContract } from "../contracts/storage";
import { createMemoryPlatformAdapter } from "../memory";
import { estimateOrNothing } from "../internal/diagnostics";
import { desktopCapabilities } from "./capabilities";
import { createBridge, type BridgeOptions } from "./bridge";
import { DesktopDialogAdapter } from "./dialogs";
import { DesktopDragDropAdapter } from "./drag-drop";
import { DesktopDirectoryEnumerator } from "./enumerator";
import { DesktopMediaTools } from "./media-tools";
import { DesktopMpvAdapter } from "./mpv";
import { DesktopProber } from "./prober";
import { DesktopSystemAdapter, readPlatformInfo } from "./system";

// The one thing a desktop app needs that is not on `PlatformAdapter`, because it
// is a `player-core` seam rather than a platform capability. `protocol.rs`'s
// `SCHEME` doc points at this export by name; the pair is what makes a
// `luma://media/<id>` URL mean the same thing on both sides of the boundary.
export { MEDIA_SCHEME, createLocalSourceResolver, mediaUrl } from "./media-url";

export interface DesktopPlatformOptions extends BridgeOptions {
  /** Overridden in tests. Defaults to `indexedDB in globalThis`. */
  readonly hasIndexedDb?: boolean;
}

/**
 * Build the desktop adapter.
 *
 * Asynchronous because the capability record cannot be completed without asking
 * the shell — see the module header.
 */
export async function createDesktopPlatformAdapter(
  options: DesktopPlatformOptions = {},
): Promise<PlatformAdapter> {
  const bridge = createBridge(options);

  // Asked concurrently: independent IPC round trips before first render.
  const [info, mediaTools, mpv, storage] = await Promise.all([
    readPlatformInfo(bridge),
    DesktopMediaTools.create(bridge),
    DesktopMpvAdapter.create(bridge),
    openStorage(options.hasIndexedDb ?? hasIndexedDb()),
  ]);

  const system = new DesktopSystemAdapter({ bridge, info });
  const capabilities = desktopCapabilities({
    mediaControls: system.mediaControls !== undefined,
    probeEngine: mediaTools.probeEngine,
    persistentStorage: storage.persistent,
  });

  const dialogs = new DesktopDialogAdapter({
    bridge,
    // Read from media-core's table rather than written here: a second copy is
    // how a format gets added to the parser and forgotten in the picker.
    mediaExtensions: [
      ...extensionsForKind("video"),
      ...extensionsForKind("audio"),
      ...extensionsForKind("image"),
    ],
    os: info.os,
  });

  const dragDrop = new DesktopDragDropAdapter({ bridge });

  const scanning: ScanningPorts = {
    enumerator: new DesktopDirectoryEnumerator({
      bridge,
      extensions: [
        ...extensionsForKind("video"),
        ...extensionsForKind("audio"),
        ...extensionsForKind("image"),
      ],
    }),
    prober: new DesktopProber({ bridge }),
  };

  interface RustGrantedPathStatus {
    readonly path: string;
    readonly name: string;
    readonly available: boolean;
  }
  interface RustGrantedStateReport {
    readonly persistGrants: boolean;
    readonly folders: readonly RustGrantedPathStatus[];
    readonly files: readonly RustGrantedPathStatus[];
  }

  let persistGrantsCached = false;
  let grantRevision = 0;
  const readGrantedState = async (): Promise<RustGrantedStateReport | undefined> => {
    const revision = grantRevision;
    try {
      const report = await bridge.call<RustGrantedStateReport>(
        "granted_state",
        undefined,
        "unknown",
      );
      if (revision === grantRevision) persistGrantsCached = report.persistGrants;
      return report;
    } catch {
      return undefined;
    }
  };

  const normaliseComparePath = (p: string): string => {
    const path = info.os === "windows" ? p.toLowerCase().replaceAll("\\", "/") : p;
    return path.replace(/\/+$/, "");
  };

  const localFolders: LocalFolderAccessContract = {
    get persistsHandles(): boolean {
      return persistGrantsCached;
    },
    async ready(): Promise<void> {
      await readGrantedState();
    },
    async accessState(location: string): Promise<FolderAccessState> {
      const report = await readGrantedState();
      if (report === undefined) return "prompt";
      const target = normaliseComparePath(location);
      const available = report.folders.some((folder) => {
        const root = normaliseComparePath(folder.path);
        return folder.available && (target === root || target.startsWith(`${root}/`));
      }) || report.files.some((file) => file.available && normaliseComparePath(file.path) === target);
      return available ? "granted" : "missing";
    },
    async requestAccess(location: string): Promise<boolean> {
      const picked = await bridge.call<{ readonly path: string } | null>(
        "pick_and_grant_folder",
        { request: { required: location } },
        "permission",
      );
      if (picked === null) return false;
      const target = normaliseComparePath(location);
      const root = normaliseComparePath(picked.path);
      return target === root || target.startsWith(`${root}/`);
    },
    async resolveFile(): Promise<File | undefined> {
      return undefined;
    },
    async forget(location: string): Promise<void> {
      await bridge.call<boolean>(
        "revoke_granted_folder",
        { request: { path: location } },
        "permission",
      );
    },
    async clearAll(): Promise<void> {
      await bridge.call<void>(
        "clear_persisted_grants",
        { request: { revokeActive: true } },
        "permission",
      );
    },
    async listGranted(): Promise<readonly GrantedFolderStatus[]> {
      const report = await readGrantedState();
      if (report === undefined) return [];
      return report.folders.map((folder) => ({
        path: folder.path,
        name: folder.name,
        available: folder.available,
      }));
    },
    async persistEnabled(): Promise<boolean> {
      const report = await readGrantedState();
      if (report === undefined) throw new Error("Could not read grant persistence.");
      return persistGrantsCached;
    },
    async setPersistEnabled(enabled: boolean): Promise<boolean> {
      const report = await bridge.call<RustGrantedStateReport>(
        "set_persist_grants",
        { request: { enabled } },
        "permission",
      );
      grantRevision += 1;
      persistGrantsCached = report.persistGrants;
      return report.persistGrants;
    },
  };

  let disposed = false;

  return {
    kind: "desktop",
    capabilities,
    storage: storage.contract,
    dialogs,
    dragDrop,
    system,
    mediaTools,
    scanning,
    mpv,
    localFolders,
    async diagnostics(): Promise<PlatformDiagnostics> {
      const [toolVersions, mpvStatus] = await Promise.all([
        versionsOrNothing(mediaTools),
        mpv.status(),
      ]);
      return {
        platform: "desktop",
        info: system.info,
        capabilities,
        storage: {
          kind: storage.contract.kind,
          ...(await estimateOrNothing(storage.contract)),
        },
        toolVersions,
        nativeEngine: {
          kind: "libmpv",
          available: mpvStatus.available,
          ...(mpvStatus.version === undefined ? {} : { version: mpvStatus.version }),
          ...(mpvStatus.apiVersion === undefined ? {} : { apiVersion: mpvStatus.apiVersion }),
          renderReady: mpvStatus.renderReady,
        },
      };
    },
    dispose(): void {
      // Idempotent, like everything a teardown path calls: a React strict-mode
      // effect runs its cleanup twice, and the second call must not throw.
      if (disposed) return;
      disposed = true;
      dragDrop.dispose();
      // `system` holds the launch subscription, which is attached lazily and
      // released with its last subscriber — `DesktopLaunch` has no `dispose` of
      // its own because there is nothing to force: a subscriber that did not
      // unsubscribe is a caller bug, and the process is ending anyway.
      storage.close();
    },
  };
}

/**
 * Open the library store, or the memory one.
 *
 * The fallback is not a convenience. A WebView without IndexedDB — a locked-down
 * webview runtime, a private session with storage blocked — would otherwise
 * throw during construction, and the app would not start at all. Falling back
 * means it starts, tells the user through `capabilities.persistentStorage` that
 * the library will not survive a restart, and works.
 *
 * The *detection* is a feature test on the global rather than a `try`/`catch`
 * around the repository's first use: `IndexedDbLibraryRepository` opens lazily,
 * so a failure would arrive long after construction and be attributed to
 * whatever operation happened to touch the database first.
 */
async function openStorage(
  available: boolean,
): Promise<{ contract: StorageContract; persistent: boolean; close(): void }> {
  if (!available) {
    const memory = createMemoryPlatformAdapter();
    return {
      contract: memory.storage,
      persistent: false,
      close: () => {
        memory.dispose();
      },
    };
  }

  const repository = new IndexedDbLibraryRepository();
  return {
    contract: createWebStorage({ repository }),
    persistent: true,
    close: () => {
      repository.close();
    },
  };
}

function hasIndexedDb(): boolean {
  return typeof globalThis.indexedDB !== "undefined" && globalThis.indexedDB !== null;
}

/**
 * Tool versions, or an empty record.
 *
 * Two process spawns inside Rust, so this is the one field of a diagnostics
 * record that can fail for a reason the user would not understand — a missing
 * ffmpeg, a sandbox that forbids `exec`. Diagnostics are what a bug report is
 * judged on, and a panel that will not open because a version string could not
 * be read is worse than one that says "not reported". `bridge` has already
 * logged nothing here; the absence of the entries is the report.
 */
async function versionsOrNothing(
  mediaTools: DesktopMediaTools,
): Promise<Partial<Record<MediaToolName, string>>> {
  try {
    return await mediaTools.versions();
  } catch {
    return {};
  }
}
