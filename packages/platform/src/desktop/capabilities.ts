/**
 * Desktop plugins are fixed at build time. The probe engine, storage and
 * Media Session support depend on the machine and the running WebView.
 */

import type { PlatformCapabilities } from "../adapter";
import type { ProbeEngine } from "../contracts/media-tools";

export interface DesktopCapabilityFacts {
  /** What Rust found on this machine. Not knowable from here; see `media-tools.ts`. */
  readonly probeEngine: ProbeEngine;
  /**
   * Whether the library can actually survive a reload.
   *
   * False only when the WebView has no IndexedDB at all, or when the adapter had
   * to fall back to the in-memory repository. See `storage.ts` for why the
   * desktop does not have a database of its own.
   */
  readonly persistentStorage: boolean;
  readonly mediaControls?: boolean;
}

/** Construct the record after the platform adapters have been initialized. */
export function desktopCapabilities(facts: DesktopCapabilityFacts): PlatformCapabilities {
  return {
    // A native folder picker that grants a root, which is what a scan needs.
    // `commands::library::pick_and_grant_folder` is the only thing that can
    // create one, and it runs its own dialog in Rust.
    directoryScanning: true,

    persistentStorage: facts.persistentStorage,

    // The OS's own dialogs, via `tauri-plugin-dialog`. Affects the copy: a
    // native dialog is modal to the window and can be described as "Luma will
    // ask you where to put it".
    nativeDialogs: true,

    // `commands::system::reveal_in_file_manager`, which passes the path to
    // a native file manager after checking its grant.
    revealInFolder: true,

    // **Not implemented.** Tauri's notification plugin is not a dependency of
    // this build, and § 四十四 forbids a notification per track anyway, so the
    // only feature that would use it is a long-job completion notice. Until that
    // exists, `false` is the truthful answer. A UI that reads it hides the
    // setting rather than offering one that silently does nothing.
    notifications: false,

    // WebView Media Session is optional, including on desktop.
    mediaControls: facts.mediaControls ?? false,

    // `core:window:allow-set-always-on-top` is in `capabilities/default.json`,
    // and `WindowContract` reaches it through `@tauri-apps/api/window`.
    alwaysOnTop: true,

    // § 四十八: `luma movie.mkv`. The arguments are read in `lib.rs`'s `setup`
    // and registered before the page exists; the renderer collects them with
    // `take_startup_media`, which is what `launch.initialLocations()` calls.
    launchArguments: true,

    // **Not implemented.** `tauri-plugin-single-instance` is not a dependency,
    // so a second launch opens a second window rather than routing its file into
    // the running one. § 四十九 prefers routing; § 四十八's "open with" is
    // satisfied without it, which is why this is a limitation rather than a
    // defect. See `launch.subscribe` for what the absence costs.
    singleInstance: false,

    // Native decoders and WebView fetch directly. The authenticated
    // loopback server serves registered local files only.
    proxiedNetwork: false,

    probeEngine: facts.probeEngine,
  };
}
