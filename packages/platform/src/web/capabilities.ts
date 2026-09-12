/**
 * What a browser can actually do (§ 一百零八: one capability record, no scattered
 * `if`).
 *
 * ## Why detection lives in exactly one file
 *
 * Every branch in the app reads `adapter.capabilities.revealInFolder`; not one
 * of them asks `"showDirectoryPicker" in window`. This file is where those
 * questions are asked, once, against the *global object* — which means a test
 * (and the showcase app) can hand it a different one and get a different
 * answer, instead of relying on a stubbed global.
 *
 * ## What is honestly `false` here
 *
 * The web has no file manager to reveal into, no window chrome to keep on top,
 * no second instance to route to, and no OS launch argument: a browser tab is
 * not started by double-clicking a file. Those are not "not yet implemented" —
 * they are capabilities of a different platform, and reporting them as `false`
 * is what lets a screen hide the control instead of showing one that cannot
 * work. `PlatformCapabilities`' own comments say which UI decision each field
 * backs.
 */

import type { MediaToolName } from "../contracts/media-tools";
import type { PlatformCapabilities } from "../adapter";

/**
 * The globals this module inspects.
 *
 * Typed as the parts it reads rather than as `Window`, so a test can pass an
 * object with three fields in it and a Tauri WebView's reduced global object
 * still satisfies it.
 */
export interface CapabilityEnvironment {
  readonly indexedDB?: unknown;
  readonly Notification?: unknown;
  /** `window.showDirectoryPicker` — the File System Access entry point. */
  readonly showDirectoryPicker?: unknown;
  readonly showSaveFilePicker?: unknown;
  readonly navigator?: NavigatorLike;
}

interface NavigatorLike {
  readonly storage?: unknown;
  readonly mediaSession?: unknown;
  readonly userAgent?: string;
}

/** Detect what this runtime offers, without touching the rest of the app. */
export function detectCapabilities(
  environment: CapabilityEnvironment = globalThis as CapabilityEnvironment,
): PlatformCapabilities {
  const navigatorLike = environment.navigator;
  const storage = navigatorLike?.storage;

  return {
    // The File System Access API: a real directory handle, with permission the
    // user granted through a picker. Its absence (Firefox, Safari) is why the
    // fallback in `dialogs.ts` exists — and why a scan is offered only when this
    // is true, since a walk needs a handle and a `<input type=file>` cannot give
    // a directory tree.
    directoryScanning: hasFunction(environment, "showDirectoryPicker"),
    // Whether the library *survives* is `requestPersistence`'s question, which
    // is asynchronous and per-origin. This is the precondition: a runtime with
    // no IndexedDB cannot store a library at all.
    persistentStorage: environment.indexedDB !== undefined && environment.indexedDB !== null,
    nativeDialogs: false,
    revealInFolder: false,
    notifications: environment.Notification !== undefined,
    mediaControls: navigatorLike?.mediaSession !== undefined && navigatorLike.mediaSession !== null,
    alwaysOnTop: false,
    launchArguments: false,
    singleInstance: false,
    // Browser fetches go where the WebView goes. Announcing `false` is what
    // tells the rest of the app that this package's URL guards are the only
    // ones in the path — see `PlatformCapabilities.proxiedNetwork`.
    proxiedNetwork: false,
    // A browser can report a duration and a resolution while a file plays, and
    // never a codec. `media-core.probeFromBrowser` marks its output partial for
    // exactly this reason, which is what makes "Analyse in detail" a desktop
    // affordance rather than a button that does nothing.
    probeEngine: "browser",
  };
}

/** Which media tools this runtime can run: none of the ffmpeg family. */
export const WEB_MEDIA_TOOLS: readonly MediaToolName[] = [];

/** Feature-detects a function on an object without assuming the object exists. */
function hasFunction(target: unknown, key: string): boolean {
  if (typeof target !== "object" || target === null) return false;
  return typeof (target as Record<string, unknown>)[key] === "function";
}
