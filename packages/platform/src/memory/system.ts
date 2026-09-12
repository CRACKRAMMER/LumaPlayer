/**
 * The memory backend's system integration: a platform that answers, and records
 * what it was asked (§ 四十三 – § 四十九).
 *
 * ## Why this fake is *not* all `false`
 *
 * The web backend honestly reports "a browser cannot do this". This one exists
 * for a different job: the showcase app and every other package's tests need
 * something that *does* the thing, so that the code paths behind
 * `capabilities.revealInFolder` are reachable at all. So it does what a fake
 * legitimately can:
 *
 *  - it **guards** — `revealInFolder` and `openExternal` run the same
 *    `assertRevealablePath` and `assertExternalLink` the desktop will use, and
 *    throw the same `SecurityRefusal`. That is the point: a test can prove the
 *    guard rejects `javascript:`, a `file:` URL or a relative path without a Rust
 *    backend existing yet.
 *  - it **expands `~`** in `resolveUserPath` — the seam `library-core`'s
 *    canonicalisation deliberately refuses to fill (`media-item.ts` argues why),
 *    and the only implemented demonstration of it.
 *  - it **records** — every revealed path, opened link and notification is on the
 *    instance for a test or the showcase to assert on.
 *  - it **drives** — `mediaControls.press("next")` and `launch.deliver([...])`
 *    are how the OS's side of those two contracts is exercised.
 *
 * ## The records are test observability, and nothing else
 *
 * `revealedPaths` and `openedLinks` hold exactly the strings § 88 forbids
 * leaving the device. They are in-memory, per-instance, and must never be wired
 * into a log, a diagnostics record or a bug report — `PlatformDiagnostics` is a
 * different type with no field any of them would fit in (`adapter.ts` says so).
 * Nothing in this package reads them; only a test does.
 *
 * ## Capability defaults
 *
 * A fake that claimed everything would be a fake that lies: the default record
 * below turns on what this backend genuinely implements and leaves off what
 * nothing here can simulate honestly (`proxiedNetwork`, and `nativeDialogs`,
 * because these dialogs are scripted rather than the operating system's). Both
 * are overridable, so a test can assert how a screen behaves on a platform whose
 * capabilities differ from the fake's.
 */

import { schemeOf } from "@luma/media-core";
import type { PlatformCapabilities } from "../adapter";
import {
  UnsupportedOperationError,
  type LaunchContract,
  type LaunchLocation,
  type MediaControlCommand,
  type MediaControlsContract,
  type NotificationRequest,
  type NowPlayingState,
  type PathsContract,
  type PlatformInfo,
  type SystemContract,
  type WindowContract,
} from "../contracts/system";
import { Subscribers } from "../internal/subscribers";
import { isAbsoluteFilesystemPath, assertRevealablePath } from "../security/paths";
import { assertExternalLink } from "../security/url";

/**
 * What the memory platform can do out of the box.
 *
 * `proxiedNetwork: false` is not a limitation of the fake: it is the *web*
 * answer, and the value the desktop would report `true` for. A test about SSRF
 * handling is the one that overrides it.
 */
export const MEMORY_CAPABILITIES: PlatformCapabilities = {
  // A scripted tree can be walked, so a scan works end to end.
  directoryScanning: true,
  // A `Map` survives for as long as the process does, which is all this claims.
  persistentStorage: true,
  nativeDialogs: false,
  revealInFolder: true,
  notifications: true,
  mediaControls: true,
  alwaysOnTop: true,
  launchArguments: true,
  singleInstance: true,
  proxiedNetwork: false,
  probeEngine: "browser",
};

export interface MemorySystemOptions {
  /**
   * Which capabilities this fake should honour.
   *
   * The system *enforces* this record rather than merely reporting it: a
   * capability that is `false` makes its method throw
   * `UnsupportedOperationError` — the same discipline `contracts/system.ts`
   * describes for the real adapters, and the only way a UI that ignores the
   * record can be caught in a test. Constructed through
   * `createMemoryPlatformAdapter`, the adapter's merged record is the one passed
   * in, because the record the app reads and the record the system enforces have
   * to be the same one.
   */
  readonly capabilities?: Partial<PlatformCapabilities>;
  readonly info?: PlatformInfo;
  /** What `~` expands to. Defaults to `"/home/luma"`. */
  readonly home?: string;
  /** What `tempDirectory()` answers. Defaults to `"/tmp/luma"`. */
  readonly temp?: string;
  /**
   * What a *relative* path resolves against.
   *
   * Absent by default, because a relative path with nowhere to resolve against
   * is refused rather than guessed — which is the behaviour `PathsContract`
   * asks for. A test that wants the desktop's "ask the OS for the working
   * directory" behaviour sets it.
   */
  readonly workingDirectory?: string;
  readonly initialLocations?: readonly LaunchLocation[];
  /** Whether `notify` reports that a notification was shown. Defaults to `true`. */
  readonly notificationsAllowed?: boolean;
}

export class MemorySystemAdapter implements SystemContract {
  readonly info: PlatformInfo;
  readonly paths: PathsContract;
  /** `undefined` when the capability record says there is no media session. */
  readonly mediaControls: MemoryMediaControls | undefined;
  readonly window: MemoryWindow;
  readonly launch: MemoryLaunch;

  /** Paths handed to `revealInFolder`, in order. See the header before logging one. */
  readonly revealedPaths: string[] = [];
  /** URLs handed to `openExternal`, in order. */
  readonly openedLinks: string[] = [];
  /** Notifications sent, in order. */
  readonly notifications: NotificationRequest[] = [];
  /**
   * Whether `notify` reports success.
   *
   * A public field rather than an option-only setting, because "the user denied
   * notifications" is a state a *test* toggles mid-run: a screen that reacts to
   * `notify` returning `false` is a screen worth testing.
   */
  notificationsAllowed: boolean;

  private readonly capabilities: PlatformCapabilities;
  private readonly home: string;
  private readonly temp: string;
  private readonly workingDirectory: string | undefined;

  constructor(options: MemorySystemOptions = {}) {
    this.capabilities = { ...MEMORY_CAPABILITIES, ...options.capabilities };
    this.home = options.home ?? "/home/luma";
    this.temp = options.temp ?? "/tmp/luma";
    this.workingDirectory = options.workingDirectory;
    this.notificationsAllowed = options.notificationsAllowed ?? true;
    this.info = options.info ?? {
      os: "linux",
      arch: "x64",
      runtime: "memory",
    };
    this.paths = this.createPaths();
    this.mediaControls = this.capabilities.mediaControls ? new MemoryMediaControls() : undefined;
    this.window = new MemoryWindow(this.capabilities.alwaysOnTop);
    this.launch = new MemoryLaunch(
      this.capabilities.launchArguments ? (options.initialLocations ?? []) : [],
      this.capabilities.singleInstance,
    );
  }

  /**
   * Record a reveal, after the guard that will protect the real one.
   *
   * `assertRevealablePath` is called even though nothing is handed to an
   * operating system here. That is the whole value of the method: the guard's
   * rules — absolute, scheme-less, non-empty — are the ones the desktop will run
   * before it spawns a file manager, and a test can assert them today.
   */
  async revealInFolder(location: string): Promise<void> {
    this.require("revealInFolder", this.capabilities.revealInFolder);
    this.revealedPaths.push(assertRevealablePath(location));
  }

  /**
   * Record a link, after `assertExternalLink`.
   *
   * `openExternal` has no capability of its own: every platform Luma runs on can
   * open a link, and the thing worth guarding is the *string*, not the presence
   * of the feature.
   */
  async openExternal(url: string): Promise<void> {
    this.openedLinks.push(assertExternalLink(url, "The link").href);
  }

  /**
   * Record a notification, or resolve `false`.
   *
   * `false` and not a throw, even when the capability says there are no
   * notifications: the contract defines `notify` as *total* — "resolves `false`
   * when the platform cannot or will not show one" — because a caller must be
   * able to fire and forget. `notificationsAllowed` is the second, runtime
   * reason a notification may not appear, and it is what a permission refusal
   * looks like from here.
   */
  async notify(request: NotificationRequest): Promise<boolean> {
    if (!this.capabilities.notifications || !this.notificationsAllowed) return false;
    this.notifications.push(request);
    return true;
  }

  /** The capability check every throwing method shares. See `MemorySystemOptions`. */
  private require(operation: string, supported: boolean): void {
    if (supported) return;
    throw new UnsupportedOperationError(
      operation,
      `the memory platform was configured without it (capabilities.${operation})`,
    );
  }

  private createPaths(): PathsContract {
    return {
      resolveUserPath: async (location: string): Promise<string | undefined> =>
        this.resolveUserPath(location),
      homeDirectory: async (): Promise<string | undefined> => this.home,
      tempDirectory: async (): Promise<string | undefined> => this.temp,
    };
  }

  private resolveUserPath(location: string): string | undefined {
    const value = location.trim();
    if (value === "") return undefined;
    // A URL is not a path, and neither is a `file:` URL: the caller runs that
    // through media-core's `canonicalFilePath`, which owns the `file:///C:/x`
    // and `file://server/share/x` spellings.
    if (schemeOf(value) !== undefined) return undefined;

    if (value === "~") return this.home;
    if (value.startsWith("~/")) return joinPath(this.home, value.slice(2));
    if (value.startsWith("~")) {
      // `~someone-else`: expanding it needs a user database this platform does
      // not have, and inventing `/home/someone-else` would be a guess that
      // becomes an item's identity.
      return undefined;
    }
    if (isAbsoluteFilesystemPath(value)) {
      // Returned as given, including a Windows shape: canonicalisation is
      // `library-core`'s, and doing it here as well is how two answers to "what
      // is this file" start disagreeing.
      return value;
    }
    if (this.workingDirectory === undefined) return undefined;
    return joinPath(this.workingDirectory, value);
  }
}

/**
 * A `MediaControlsContract` that records, and can be driven.
 *
 * `press()` is the OS's side: it delivers a command to whatever subscriber the
 * app registered, which is what a media key or a lock-screen button does.
 */
export class MemoryMediaControls implements MediaControlsContract {
  nowPlaying: NowPlayingState | undefined;
  playbackState: "playing" | "paused" | "stopped" = "stopped";
  /** Whether `clear()` has been called since the last `setNowPlaying`. */
  cleared = false;

  private readonly subscribers = new Subscribers<MediaControlCommand>();

  async setNowPlaying(state: NowPlayingState): Promise<void> {
    this.nowPlaying = state;
    this.cleared = false;
  }

  async setPlaybackState(state: "playing" | "paused" | "stopped"): Promise<void> {
    this.playbackState = state;
  }

  onCommand(handler: (command: MediaControlCommand) => void): () => void {
    return this.subscribers.add(handler);
  }

  async clear(): Promise<void> {
    this.nowPlaying = undefined;
    this.playbackState = "stopped";
    this.cleared = true;
  }

  /** Deliver a media key, as the operating system would. */
  press(command: MediaControlCommand): void {
    this.subscribers.emit(command);
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }
}

/**
 * A window whose "always on top" is a boolean, which is all the contract asks.
 *
 * The setter throws when the capability is off and the getter does not — the
 * asymmetry `web/system.ts` explains: a query that answers `false` is telling
 * the truth, while a setter that quietly did nothing would be a control the user
 * clicks with no effect.
 */
export class MemoryWindow implements WindowContract {
  private onTop = false;
  private readonly supported: boolean;

  constructor(supported = true) {
    this.supported = supported;
  }

  async setAlwaysOnTop(enabled: boolean): Promise<void> {
    if (!this.supported) {
      throw new UnsupportedOperationError(
        "setAlwaysOnTop",
        "the memory platform was configured without it (capabilities.alwaysOnTop)",
      );
    }
    this.onTop = enabled;
  }

  async isAlwaysOnTop(): Promise<boolean> {
    return this.onTop;
  }
}

/** A launch contract whose locations are given, and whose second launch is `deliver`. */
export class MemoryLaunch implements LaunchContract {
  private readonly locations: readonly LaunchLocation[];
  private readonly subscribers = new Subscribers<readonly LaunchLocation[]>();
  private readonly singleInstance: boolean;

  constructor(locations: readonly LaunchLocation[], singleInstance = true) {
    this.locations = [...locations];
    this.singleInstance = singleInstance;
  }

  /** Empty when the capability is off: nothing launched this instance with a file. */
  async initialLocations(): Promise<readonly LaunchLocation[]> {
    return this.locations;
  }

  subscribe(handler: (locations: readonly LaunchLocation[]) => void): () => void {
    // Subscribing is always allowed — a caller that subscribes unconditionally
    // is doing the right thing — but a platform without single-instance routing
    // never delivers, which `deliver` enforces rather than pretending.
    return this.subscribers.add(handler);
  }

  /** Hand this instance a second launch's locations (§ 四十九). */
  deliver(locations: readonly LaunchLocation[]): void {
    if (!this.singleInstance) return;
    this.subscribers.emit(locations);
  }
}

/**
 * Join two POSIX-shaped segments, collapsing the separators between them.
 *
 * This fake is POSIX-shaped and says so: the desktop backend knows the volume's
 * separator and its own rules, and a fake that tried to cover both spellings
 * would produce mixed-separator paths that canonicalise into *different*
 * locations than the ones a test expected.
 */
function joinPath(base: string, rest: string): string {
  const trimmedBase = base.replace(/\/+$/, "");
  const trimmedRest = rest.replace(/^\/+/, "");
  if (trimmedRest === "") return trimmedBase;
  return `${trimmedBase}/${trimmedRest}`;
}
