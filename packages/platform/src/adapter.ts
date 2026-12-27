/**
 * `PlatformAdapter` — the only thing in Luma that knows whether it is running
 * in a browser or inside Tauri.
 *
 * ## The shape of the thing
 *
 * One object, handed in at the app's entry point, holding six capabilities and
 * a capability record that says which of them are real. Nothing else in the app
 * may ask that question: no `if (isTauri)`, no `if (window.__TAURI__)`, no
 * `navigator.userAgent` sniffing outside `web/capabilities.ts`. § 一百零八 lists
 * "platform if 判断散落" — platform checks scattered across the code — as an
 * architecture audit failure, and this interface is the reason it cannot
 * happen: there is one seam, and it is injected.
 *
 * ```
 *                    app (apps/web, apps/desktop)
 *                              │ injects
 *                              ▼
 *                      PlatformAdapter            ← this file
 *            ┌──────────┬──────┴──────┬───────────┬────────────┐
 *         storage    dialogs     dragDrop      system     scanning
 *      (Library-   (files,     (drop →      (paths,    (Enumerator/
 *      Repository) folders)    payload)     shell,     Prober ports
 *                                           media keys) from library-core)
 * ```
 *
 * ## Capabilities are data, not questions
 *
 * `capabilities` is a flat record of booleans and one enum. The alternative —
 * a `kind` field the UI switches on — is how a web build ends up with a "Show
 * in folder" button that is merely disabled, or a desktop build that hides a
 * feature nobody remembered to enable. A UI asks `capabilities.revealInFolder`
 * and renders accordingly; the *implementation* throws
 * `UnsupportedOperationError` if it is called anyway, so a capability that was
 * ignored fails loudly instead of doing nothing.
 *
 * ## What the desktop backend must provide
 *
 * `src/desktop/` is not written here — the Rust commands do not exist yet — but
 * this contract is what it will implement, and the obligations are worth
 * stating where the contract is rather than leaving them to be rediscovered:
 *
 *  1. **A `LibraryRepository` over SQLite**, reached through named commands with
 *     structured parameters. It must satisfy the same paging, ordering and
 *     transaction semantics as the web backend — the ordering half is why
 *     `library-core` exports total comparators instead of a sentence.
 *  2. **An `EnumeratorPort` and a `ProberPort`.** The walk and the probe run in
 *     Rust; the ports are the seam, and both must honour the `AbortSignal` they
 *     are given, because a cancelled scan that keeps a 200 000-file walk going
 *     is a Cancel button that does not work.
 *  3. **Path validation in Rust, on every command.** A compromised WebView is
 *     the threat this package's guards cannot see. Rust canonicalises, checks
 *     containment against the roots the user granted, and re-validates; the
 *     guards here are the first line, not the only one.
 *  4. **No file URL exposure and no localhost streaming server without a
 *     token** (§ 66). If the shell proxies network fetches, it is the shell that
 *     must contend with SSRF (§ 67) — which is what `proxiedNetwork` announces
 *     to the rest of the app.
 *  5. **A `storage.kind` of `"sqlite"`** and the same failure taxonomy: map the
 *     Rust error payload through `toStorageError`, which already accepts a
 *     structured `{ kind }` record for exactly this reason.
 */

import type { EnumeratorPort, ProberPort } from "@luma/library-core";
import type { DialogContract } from "./contracts/dialogs";
import type { DragDropContract } from "./contracts/drag-drop";
import type { MediaToolName, MediaToolsContract, ProbeEngine } from "./contracts/media-tools";
import type { MpvContract } from "./contracts/mpv";
import type { StorageContract, StorageEstimate, StorageKind } from "./contracts/storage";
import type { PlatformInfo, SystemContract } from "./contracts/system";

/** Which backend is in use. For diagnostics and tests; UI should use `capabilities`. */
export type PlatformKind = "web" | "desktop" | "memory";

/**
 * What this runtime can actually do.
 *
 * Every field answers a question some screen asks, and the comment says which.
 * A field nobody branches on is a field nobody keeps correct, so the list is
 * deliberately short.
 */
export interface PlatformCapabilities {
  /** Can the user grant Luma a folder to scan? Backs "Add Library Folder" (§ 二十九). */
  readonly directoryScanning: boolean;
  /** Does the library survive a reload? False for a private session; the UI must warn. */
  readonly persistentStorage: boolean;
  /** Are dialogs the operating system's, or the browser's pickers? Affects the copy. */
  readonly nativeDialogs: boolean;
  /** Is there a file manager to reveal a file in? (§ 四十三) */
  readonly revealInFolder: boolean;
  /** Can the OS show notifications? (§ 四十四) */
  readonly notifications: boolean;
  /** Are there media keys / MPRIS / SMTC to publish to? (§ 四十三) */
  readonly mediaControls: boolean;
  readonly alwaysOnTop: boolean;
  /** Can the OS start Luma with a file argument? (§ 四十八) */
  readonly launchArguments: boolean;
  /** Is a second launch routed to the running instance? (§ 四十九) */
  readonly singleInstance: boolean;
  /**
   * Does the shell fetch URLs on the app's behalf?
   *
   * True for the desktop, where a request may leave through Rust rather than
   * through the WebView. It is announced because it moves the SSRF question to
   * the shell: § 67 requires it to be considered, and it cannot be considered
   * by code that does not know the fetch happens elsewhere.
   */
  readonly proxiedNetwork: boolean;
  /** Which mechanism reads media files. See `MediaToolsContract`. */
  readonly probeEngine: ProbeEngine;
}

/** The two ports `library-core`'s scanner consumes (§ 五十). Paired because they are used together. */
export interface ScanningPorts {
  readonly enumerator: EnumeratorPort;
  readonly prober: ProberPort;
}

/**
 * Everything Settings → About → Diagnostics shows (§ 八十五).
 *
 * ## Why this type cannot leak
 *
 * Diagnostics get copied into bug reports, which is the single most likely way
 * a local media path would leave the device (§ 88) — and a redaction that lives
 * at the *serialisation* site is one `JSON.stringify` away from being bypassed.
 * The defence here is structural: every field below is an enumerated value, a
 * boolean, a version string or a byte count. There is no field a path, a
 * filename, a playlist name or a history entry could be put in, so no future
 * edit can accidentally add one without changing this type — which is a
 * deliberate, reviewable act.
 *
 * Anything added here must keep that property. Numbers only, please.
 */
export interface PlatformDiagnostics {
  readonly platform: PlatformKind;
  readonly info: PlatformInfo;
  readonly capabilities: PlatformCapabilities;
  readonly storage: {
    readonly kind: StorageKind;
    /** Rounded byte counts. Absent when the runtime does not report them. */
    readonly estimate?: StorageEstimate;
  };
  readonly toolVersions: Partial<Record<MediaToolName, string>>;
  /** Optional native desktop playback engine diagnostics (no paths — safe to copy). */
  readonly nativeEngine?: {
    readonly kind: "libmpv";
    readonly available: boolean;
    readonly version?: string;
    readonly apiVersion?: string;
    readonly renderReady: boolean;
  };
}

/** Access state of a locally granted folder or a file under it. */
export type FolderAccessState = "granted" | "prompt" | "denied" | "missing";

/**
 * Optional local-folder handle bridge for browser File System Access roots.
 *
 * Present on web adapters so the app can resolve `/@luma-fsa/...` library paths
 * back to readable `File` blobs and offer one-click permission recovery after a
 * page reload without branching on `platform.kind`.
 */
export interface GrantedFolderStatus {
  readonly path: string;
  readonly name: string;
  readonly available: boolean;
}

export interface LocalFolderAccessContract {
  /** Whether this runtime can persist directory handles/grants across reloads. */
  readonly persistsHandles: boolean;
  /** Resolves once any persisted directory handles/grants have hydrated into memory. */
  ready(): Promise<void>;
  /** Current permission state for a folder root or a file inside it. */
  accessState(location: string): Promise<FolderAccessState>;
  /** Prompt the user (from a gesture) to re-grant read access to a folder. */
  requestAccess(location: string): Promise<boolean>;
  /** Resolve a location under a granted web folder to a readable `File`. */
  resolveFile(location: string): Promise<File | undefined>;
  /** Forget a detached folder's handle/grant from memory and persistence. */
  forget(location: string): Promise<void>;
  /** Clear every persisted folder/file handle or grant (used by "Clear all data"). */
  clearAll?(): Promise<void>;
  /** List persisted/active granted folders with availability status (Desktop). */
  listGranted?(): Promise<readonly GrantedFolderStatus[]>;
  /** Whether persistent desktop folder/file grants are currently enabled. */
  persistEnabled?(): Promise<boolean>;
  /** Toggle desktop grant persistence (disabling removes grants from disk immediately). */
  setPersistEnabled?(enabled: boolean): Promise<boolean>;
  /** Persist a single browser `FileSystemFileHandle` and return its stable handle id. */
  rememberFileHandle?(handle: import("@luma/media-core").FileSystemFileHandleLike): Promise<string | undefined>;
  /** Resolve a persisted single browser file handle id back to a readable `File`. */
  resolveFileHandle?(id: string): Promise<File | undefined>;
  /** Query permission state of a persisted single browser file handle. */
  fileHandleAccessState?(id: string): Promise<FolderAccessState>;
  /** Request read permission for a persisted single browser file handle. */
  requestFileHandleAccess?(id: string): Promise<boolean>;
}

export interface PlatformAdapter {
  readonly kind: PlatformKind;
  readonly capabilities: PlatformCapabilities;
  readonly storage: StorageContract;
  readonly dialogs: DialogContract;
  readonly dragDrop: DragDropContract;
  readonly system: SystemContract;
  readonly mediaTools: MediaToolsContract;
  readonly scanning: ScanningPorts;
  /** A mobile host that implements immersive playback using its system bars.
   * WebView's DOM fullscreen surface may be unavailable on embedded Android. */
  readonly mobileWindow?: {
    syncAppearance(dark: boolean, immersive: boolean): void;
  };
  /** Optional native `libmpv` decoding & rendering bridge on desktop builds. */
  readonly mpv?: MpvContract;
  /** Present when the platform resolves browser-scoped directory handles. */
  readonly localFolders?: LocalFolderAccessContract;
  /** Copy Diagnostics. Safe to show and to paste (§ 八十五). */
  diagnostics(): Promise<PlatformDiagnostics>;
  /**
   * Release everything the adapter holds: DOM listeners, open connections,
   * database handles.
   *
   * Not optional and not a no-op in any implementation: a drag/drop subscriber
   * that outlives the app instance keeps the whole store alive through its
   * closure, and on the desktop an unclosed database handle blocks the next
   * upgrade. Calling it twice must be safe.
   */
  dispose(): void;
}
