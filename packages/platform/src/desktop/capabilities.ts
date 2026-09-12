/**
 * What the desktop build can do (§ 一百零八: one place that knows it is Tauri).
 *
 * `web/capabilities.ts` feature-detects, because a browser's answers vary by
 * browser, by version and by whether the page is in a private window. Here
 * almost nothing varies: the shell either compiled a plugin in or it did not,
 * and the answer is a constant of the build. So this module is mostly a written
 * record of decisions rather than a probe, and the two fields that *are* facts
 * about the running machine — `probeEngine`, and whether storage exists at all —
 * arrive as arguments.
 *
 * ## Every `false` here is a statement about this build, not about the desktop
 *
 * That distinction is the reason each one has a paragraph. A capability record
 * is read by the UI as "do not offer this", which is correct for a missing
 * plugin and *wrong* for a missing implementation — the first is a platform
 * fact, the second is work not yet done. § 81 forbids the two being confused,
 * and the way to keep them apart in a file that is only booleans is to write
 * down which one each boolean is.
 *
 * The three that are work-not-done — notifications, media controls and
 * single-instance routing — are also listed in `PROJECT_STATUS.md`, because a
 * comment in a source file is not where a reader looks for "what is missing".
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
}

/**
 * The desktop capability record.
 *
 * A function rather than a constant for the two facts a constant cannot hold —
 * and for a third reason worth stating: a constant would be imported and read at
 * module scope, which is exactly the moment the answers are not yet known.
 */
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
    // `tauri_plugin_opener`'s `reveal_item_in_dir`.
    revealInFolder: true,

    // **Not implemented.** Tauri's notification plugin is not a dependency of
    // this build, and § 四十四 forbids a notification per track anyway, so the
    // only feature that would use it is a long-job completion notice. Until that
    // exists, `false` is the truthful answer. A UI that reads it hides the
    // setting rather than offering one that silently does nothing.
    notifications: false,

    // **Not implemented.** MPRIS, SMTC and the macOS Now Playing widget all
    // arrive through a plugin this build does not have. `SystemContract` models
    // this as `mediaControls: MediaControlsContract | undefined`, so `false`
    // here and `undefined` there are the two halves of one answer.
    mediaControls: false,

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

    // **False, and deliberately so.** This field is not "is this a desktop" — it
    // is "does the shell fetch URLs on the app's behalf", and the answer decides
    // whether § 67's SSRF question lands on Rust. Here it does not: remote media
    // is loaded by the WebView straight from the network, and the `luma://`
    // handler serves local files from a registry of paths the user granted, so
    // there is no outbound request Luma makes that it was asked to make by a
    // document rather than by the user. The day a proxy exists — a localhost
    // server for a codec the WebView cannot decode (§ 十四) — this must become
    // `true` in the same commit, or the SSRF review will be done on the wrong
    // side of the boundary.
    proxiedNetwork: false,

    probeEngine: facts.probeEngine,
  };
}
