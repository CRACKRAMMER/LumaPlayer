/**
 * System integration: paths, the file manager, the OS shell, notifications,
 * media keys, window state and how the app was launched (§ 四十三 – § 四十九).
 *
 * Everything here is something only one platform can do, and every one of them
 * is optional. The pattern is the same throughout: **the capability record says
 * whether it exists, and the method throws when it is called anyway.** A method
 * that silently resolves when it did nothing is worse than a missing one — the
 * app shows "Show in folder" and the file manager never opens, which reads as a
 * frozen button rather than an unsupported platform.
 *
 * ## Paths are expanded here, and canonicalised in the library
 *
 * `library-core`'s canonicalisation is deliberately lexical and deliberately
 * refuses to expand `~` (see `media-item.ts`: the home directory is a fact
 * about *this* machine and *this* account, so expanding it inside the library
 * would resolve a synced playlist's `~/Videos` into whoever opened it).
 * Something has to expand it, and the only layer that can is this one —
 * `resolveUserPath` is that seam, and callers run its result through
 * `librarySourceFromLocation` so identity is computed from the real path.
 */

import type { Unsubscribe } from "@luma/shared";

export type PlatformOs = "linux" | "macos" | "windows" | "android" | "ios" | "unknown";

/** What a bug report needs (§ 八十五) and nothing more. */
export interface PlatformInfo {
  readonly os: PlatformOs;
  readonly arch: string;
  readonly runtime: "browser" | "tauri" | "memory";
  /** WebView / browser version, when the runtime reports one. */
  readonly runtimeVersion?: string;
  readonly locale?: string;
}

/**
 * Thrown when a method is called on a platform that does not have it.
 *
 * Distinct from a `SecurityRefusal`: this is "there is no such feature here",
 * not "what you asked for was dangerous". The UI is expected to have consulted
 * the capability record first, so reaching this error means a bug — and a bug
 * that is loud is one that gets fixed.
 */
export class UnsupportedOperationError extends Error {
  override readonly name = "UnsupportedOperationError";
  readonly operation: string;

  constructor(operation: string, detail?: string) {
    super(detail ? `${operation} is not available on this platform: ${detail}` : `${operation} is not available on this platform.`);
    this.operation = operation;
  }
}

/** Where Luma may read and write files on the user's behalf. */
export interface PathsContract {
  /**
   * Turn a location the user typed or a playlist carried into an absolute path.
   *
   * Expands `~`, and on the desktop asks the OS for the working directory when
   * the input is relative. Returns `undefined` on a platform with no
   * filesystem, and for input that is not a path at all (a URL, an empty
   * string) — refusing rather than guessing, because the caller's next step is
   * to store the result as an identity.
   */
  resolveUserPath(location: string): Promise<string | undefined>;
  /** The user's home directory, or `undefined` where there is none. */
  homeDirectory(): Promise<string | undefined>;
  /**
   * Where temporary files may be written (§ 五十六: thumbnails, remux output).
   *
   * `undefined` on the web, where the equivalent is the Cache Storage API and
   * is not a path at all. A caller that gets `undefined` must not invent one.
   */
  tempDirectory(): Promise<string | undefined>;
}

export interface NotificationRequest {
  readonly title: string;
  readonly body?: string;
  readonly kind?: "info" | "error";
}

/**
 * What the OS is told about the track that is playing (§ 四十三).
 *
 * `artworkUrl` is a URL the OS widget fetches. It must never be a local path
 * and never carry a credential: § 88 forbids a local media path reaching
 * anything outside the app, and a media-session widget is a separate process.
 */
export interface NowPlayingState {
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly durationSeconds?: number;
  /** Seconds into the track, when the platform accepts a position. */
  readonly positionSeconds?: number;
  readonly artworkUrl?: string;
}

export type MediaControlCommand =
  | "play"
  | "pause"
  | "toggle"
  | "stop"
  | "next"
  | "previous"
  | "seek-forward"
  | "seek-backward";

export interface MediaControlsContract {
  setNowPlaying(state: NowPlayingState): Promise<void>;
  setPlaybackState(state: "playing" | "paused" | "stopped"): Promise<void>;
  /** Commands from the OS: media keys, MPRIS, SMTC, the lock screen. */
  onCommand(handler: (command: MediaControlCommand) => void): Unsubscribe;
  /** Clear the widget. Called when playback ends, not between tracks. */
  clear(): Promise<void>;
}

export interface WindowContract {
  setAlwaysOnTop(enabled: boolean): Promise<void>;
  isAlwaysOnTop(): Promise<boolean>;
}

/** A location the app was launched with (§ 四十八), already validated. */
export interface LaunchLocation {
  readonly kind: "path" | "url";
  readonly location: string;
}

export interface LaunchContract {
  /**
   * What the app was started with: `luma movie.mkv`.
   *
   * Read once at startup. Locations are validated against § 67 before they get
   * here — a launch argument is outside input, and a `javascript:` URL in one
   * is exactly the case a scheme check exists for.
   */
  initialLocations(): Promise<readonly LaunchLocation[]>;
  /**
   * Locations handed to this instance by a second launch (§ 四十九).
   *
   * The alternative — a second player window for every double-clicked file — is
   * what single-instance handling exists to prevent.
   */
  subscribe(handler: (locations: readonly LaunchLocation[]) => void): Unsubscribe;
}

export interface SystemContract {
  readonly info: PlatformInfo;
  readonly paths: PathsContract;
  /**
   * Show a file in the OS file manager.
   *
   * Throws `UnsupportedOperationError` on the web, where there is no file
   * manager to reveal into, and `SecurityRefusal` for anything that is not an
   * absolute local path (`security/paths.ts` explains why).
   */
  revealInFolder(location: string): Promise<void>;
  /**
   * Open a link in the user's browser.
   *
   * The one place a user-supplied string reaches the operating system, so it is
   * validated first: http and https only, absolute, no embedded credentials
   * (`security/url.ts`). Throws `SecurityRefusal` otherwise — never a silent
   * no-op, because a link that does nothing when clicked is indistinguishable
   * from a broken one.
   */
  openExternal(url: string): Promise<void>;
  /**
   * Show an OS notification.
   *
   * Resolves `false` when the platform cannot or will not show one (permission
   * not granted, no notification service). Callers must not use this for
   * ordinary playback events — § 四十四 forbids a notification per track.
   */
  notify(request: NotificationRequest): Promise<boolean>;
  /** `undefined` where the OS has no such integration. */
  readonly mediaControls: MediaControlsContract | undefined;
  readonly window: WindowContract;
  readonly launch: LaunchContract;
}
