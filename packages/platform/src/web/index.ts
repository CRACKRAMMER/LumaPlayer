/**
 * The browser backend (§ 一百零八: one place that knows it is a browser).
 *
 * `createWebPlatformAdapter` is the whole public surface of this directory: it
 * composes the pieces — storage, dialogs, drag and drop, system integration,
 * media tools, the two scanning ports — behind `PlatformAdapter`, and owns their
 * lifetime so that `dispose()` actually releases everything.
 *
 * ## What the app has to hand in, and why
 *
 * Two things cannot be discovered: *which element* a drop is bound to, and
 * whether the app can read media files at all (`WebProber`'s reader seam, which
 * `player-core` fills because this package must not own a media element). Both
 * are options. Everything else has a working default, so
 * `createWebPlatformAdapter()` with no arguments is a valid — if minimal —
 * browser adapter, and that is what a test gets.
 *
 * ## The database is opened lazily and closed here
 *
 * `IndexedDbLibraryRepository` opens its connection on first use, so creating an
 * adapter does not touch IndexedDB — which matters in a private window, where
 * merely *opening* a database can fail. `dispose()` closes it, because an open
 * connection blocks a schema upgrade in every other tab of the same origin, and
 * a closed Luma that blocks a migration is a bug the user sees as a blank screen
 * in the *other* window.
 */

import type { BrowserMediaReader } from "./prober";
import type { SystemEnvironment } from "./system";
import type { WebDialogOptions } from "./dialogs";
import type { WebStorageOptions } from "./storage";
import type {
  LocalFolderAccessContract,
  PlatformAdapter,
  PlatformCapabilities,
  PlatformDiagnostics,
  ScanningPorts,
} from "../adapter";
import type { MediaToolName, MediaToolsContract } from "../contracts/media-tools";
import type { StorageContract } from "../contracts/storage";
import { WebHandleStore, type WebHandleStoreOptions } from "./handle-store";
import { DirectoryRoots } from "./roots";
import { estimateOrNothing } from "../internal/diagnostics";
import { IndexedDbLibraryRepository } from "./indexeddb/repository";
import type { OpenDatabaseOptions } from "./indexeddb/database";
import { WEB_MEDIA_TOOLS, detectCapabilities, type CapabilityEnvironment } from "./capabilities";
import { WebDialogAdapter } from "./dialogs";
import { WebDragDropAdapter, type DropTargetElement } from "./drag-drop";
import { WebDirectoryEnumerator } from "./enumerator";
import { WebProber } from "./prober";
import { createWebStorage, type StorageManagerLike } from "./storage";
import { WebSystemAdapter } from "./system";

export interface WebPlatformOptions {
  /** What this runtime can do. Defaults to detecting it from the globals. */
  readonly capabilities?: PlatformCapabilities;
  /** Where capability detection looks. Defaults to the globals. */
  readonly environment?: CapabilityEnvironment;
  /** The database. Defaults to the app's own library database. */
  readonly database?: OpenDatabaseOptions;
  /** `navigator.storage`. Defaults to reading it. */
  readonly storageManager?: StorageManagerLike;
  /** The element drops are bound to. `undefined` binds to the window. */
  readonly dropTarget?: DropTargetElement;
  /** The dialog backend's injected globals; see `WebDialogOptions`. */
  readonly dialogs?: Pick<WebDialogOptions, "fs" | "doc" | "confirm">;
  /** System integration's injected globals; see `SystemEnvironment`. */
  readonly system?: SystemEnvironment;
  /** How a scan reads a media file. Absent until `player-core` fills the seam. */
  readonly mediaReader?: BrowserMediaReader;
  /** Optional handle store overrides (or `false` to disable handle persistence). */
  readonly handleStore?: WebHandleStoreOptions | false;
}

export function createWebPlatformAdapter(
  options: WebPlatformOptions = {},
): PlatformAdapter {
  const environment = options.environment ?? (globalThis as CapabilityEnvironment);
  const capabilities = options.capabilities ?? detectCapabilities(environment);

  const handleStore =
    options.handleStore === false
      ? undefined
      : new WebHandleStore(
          options.handleStore ??
            (options.database?.factory === undefined ? {} : { factory: options.database.factory }),
        );
  const roots = new DirectoryRoots(handleStore === undefined ? {} : { store: handleStore });

  const localFolders: LocalFolderAccessContract = {
    get persistsHandles(): boolean {
      return roots.persistsHandles;
    },
    ready: () => roots.ready(),
    accessState: (location) => roots.permissionState(location),
    requestAccess: (location) => roots.requestPermission(location),
    resolveFile: (location) => roots.resolveFile(location),
    forget: (location) => roots.forget(location),
    clearAll: () => roots.clearAll(),
    rememberFileHandle: (handle) => roots.registerFileHandle(handle),
    resolveFileHandle: (id) => roots.resolveFileHandle(id),
    fileHandleAccessState: (id) => roots.fileHandlePermissionState(id),
    requestFileHandleAccess: (id) => roots.requestFileHandlePermission(id),
  };

  const repository = new IndexedDbLibraryRepository(options.database);
  const storage: StorageContract = createWebStorage({
    repository,
    manager: options.storageManager ?? readStorageManager(environment),
  });

  const dialogs = new WebDialogAdapter({
    ...options.dialogs,
    // The same registry the enumerator reads, so a folder the user picked is
    // immediately walkable — and one adapter's `dispose` cannot leave a handle
    // registered in another's registry.
    roots,
  });

  const dragDrop = new WebDragDropAdapter({ roots });
  const detachDrop = dragDrop.attach(options.dropTarget, "window");

  const system = new WebSystemAdapter({ environment: options.system });
  const mediaTools = createWebMediaTools(capabilities);

  const scanning: ScanningPorts = {
    enumerator: new WebDirectoryEnumerator({ roots }),
    prober: new WebProber(
      options.mediaReader === undefined ? {} : { read: options.mediaReader },
    ),
  };

  let disposed = false;

  return {
    kind: "web",
    capabilities,
    storage,
    dialogs,
    dragDrop,
    system,
    mediaTools,
    scanning,
    localFolders,
    async diagnostics(): Promise<PlatformDiagnostics> {
      return {
        platform: "web",
        info: system.info,
        capabilities,
        storage: {
          kind: storage.kind,
          ...(await estimateOrNothing(storage)),
        },
        // No ffmpeg family in a browser, so there is nothing to ask a version of
        // — and `versions()` is not called, because the honest empty record is
        // already known here.
        toolVersions: {},
      };
    },
    dispose(): void {
      // Idempotent, like everything a teardown path calls: a React strict-mode
      // effect runs its cleanup twice, and the second call must not throw or
      // close someone else's connection.
      if (disposed) return;
      disposed = true;
      detachDrop();
      dragDrop.dispose();
      roots.clear();
      handleStore?.close();
      repository.close();
    },
  };
}

/**
 * What the browser can run: nothing.
 *
 * A `MediaToolsContract` whose inventory is empty and whose `versions()` is an
 * empty record — not a function that throws. An empty inventory is *true here*,
 * and a feature that reads `available.includes("ffmpeg")` gets the same answer
 * it would from a desktop with no ffmpeg installed. The alternative, a stub that
 * rejects, would make "which build am I on?" a question with an error for an
 * answer.
 */
export function createWebMediaTools(capabilities: PlatformCapabilities): MediaToolsContract {
  return {
    probeEngine: capabilities.probeEngine,
    available: WEB_MEDIA_TOOLS,
    async versions(): Promise<Partial<Record<MediaToolName, string>>> {
      return {};
    },
  };
}

/** `navigator.storage`, when the runtime has one. */
function readStorageManager(environment: CapabilityEnvironment): StorageManagerLike | undefined {
  const storage = environment.navigator?.storage;
  return storage === undefined || storage === null ? undefined : (storage as StorageManagerLike);
}

