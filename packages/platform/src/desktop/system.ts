/**
 * The desktop `SystemContract` (§ 四十三 – § 四十九).
 *
 * ## What is real, and what is an absence
 *
 * Real: `openExternal`, `revealInFolder`, `window`, `info`, `paths` (partly) and
 * `launch.initialLocations()`.
 *
 * Absent, and absent in the way the contract asks for rather than in a way the
 * UI has to guess: `mediaControls` is `undefined`, `notify` resolves `false`,
 * `launch.subscribe` returns a working unsubscribe, and `paths.tempDirectory`
 * answers `undefined`. Each of those is a *supported* answer to the question —
 * the contract defines them — so none of them is a mock, and the capability
 * record says the same thing to a UI that would rather not ask.
 *
 * The distinction worth keeping clear is between those and the method that
 * **throws**: `revealInFolder` on a path that is not a local one, which means a
 * caller supplied something invalid and is a bug worth seeing.
 *
 * ## Paths: this is the layer that expands `~`
 *
 * `library-core` canonicalises lexically and deliberately refuses to expand `~`
 * (`media-item.ts`: the home directory is a fact about *this machine and this
 * account*). Something has to, and `contracts/system.ts` names this as the seam.
 * `homeDirectory()` asks the shell, because the shell is the only thing that
 * knows.
 */

import { createLogger, type Unsubscribe } from "@luma/shared";
import type { MediaErrorKind } from "@luma/media-core";
import {
  type LaunchContract,
  type LaunchLocation,
  type MediaControlsContract,
  type NotificationRequest,
  type PathsContract,
  type PlatformInfo,
  type PlatformOs,
  type SystemContract,
  type WindowContract,
} from "../contracts/system";
import { assertRevealablePath, isAbsoluteFilesystemPath } from "../security/paths";
import { assertExternalLink } from "../security/url";
import { Subscribers } from "../internal/subscribers";
import type { Bridge } from "./bridge";

const logger = createLogger("luma:platform:desktop");

/** What `platform_info` returns. */
interface RustPlatformInfo {
  readonly os: string;
  readonly arch: string;
  readonly family: string;
}

/** The event `commands::library::open_paths` emits. Must match `OPENED_EVENT`. */
const OPENED_EVENT = "luma://opened";

/** One entry of Rust's `OpenedMedia`; only the fields a launch location needs. */
interface OpenedMedia {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
}

export interface DesktopSystemOptions {
  readonly bridge: Bridge;
  readonly info: PlatformInfo;
}

export class DesktopSystemAdapter implements SystemContract {
  readonly info: PlatformInfo;
  readonly paths: PathsContract;
  readonly mediaControls: MediaControlsContract | undefined;
  readonly window: WindowContract;
  readonly launch: LaunchContract;

  private readonly bridge: Bridge;

  constructor(options: DesktopSystemOptions) {
    this.bridge = options.bridge;
    this.info = options.info;
    this.paths = new DesktopPaths(options.bridge, options.info.os);
    this.window = new DesktopWindow();
    this.launch = new DesktopLaunch(options.bridge);
    // Not "undefined because it failed": there is no MPRIS, SMTC or Now Playing
    // bridge in this build at all. `capabilities.mediaControls` is `false` for
    // the same reason, and a test checks the two against each other.
    this.mediaControls = undefined;
  }

  /**
   * Show a file in the OS file manager (§ 四十三).
   *
   * `assertRevealablePath` runs here *and* Rust re-checks, and the duplication is
   * deliberate for once: this guard is **lexical** and rejects a URL or a
   * relative path before an IPC round trip, while Rust's check canonicalises and
   * enforces containment against the granted roots (`commands::system`). One is
   * a fast refusal with a good message; the other is the boundary. Removing
   * either would leave the survivor carrying an argument it was not written for.
   */
  async revealInFolder(location: string): Promise<void> {
    const value = assertRevealablePath(location);
    await this.bridge.call("reveal_in_file_manager", { request: { path: value } }, "permission");
  }

  /**
   * Open a link in the user's own browser.
   *
   * The one place a user-supplied string reaches the operating system, so it is
   * validated first (`security/url.ts`: http and https, absolute, no embedded
   * credentials, no control characters) and again in Rust
   * (`luma_media::url::assert_fetchable_source`). Throwing rather than
   * no-op'ing, because a link that does nothing when clicked is
   * indistinguishable from a broken one — and the opener plugin is built with
   * `open_js_links_on_click(false)`, so this command really is the only route.
   */
  async openExternal(url: string): Promise<void> {
    const parsed = assertExternalLink(url, "The link");
    await this.bridge.call(
      "open_external",
      { request: { url: parsed.href } },
      "unsupported-format",
    );
  }

  /**
   * No OS notification, and `false` is the contract's own word for it.
   *
   * `SystemContract.notify`: "Resolves `false` when the platform cannot or will
   * not show one (permission not granted, no notification service)". This build
   * has no notification plugin, so that is the answer. Logged rather than
   * thrown, because a caller asking on a platform without notifications is
   * asking a reasonable question with a definite answer.
   *
   * Deliberately *not* rendered as an in-app toast here: that would be the
   * platform layer inventing UI, and a toast the app did not design is worse
   * than a `false` the app can act on.
   */
  async notify(request: NotificationRequest): Promise<boolean> {
    logger.warn("This build cannot show operating-system notifications.", {
      kind: request.kind ?? "info",
    });
    return false;
  }
}

/**
 * `PathsContract` on the desktop.
 *
 * ## `resolveUserPath` expands `~`, and refuses everything else
 *
 * Two inputs it can answer honestly — an absolute path, and a `~`-rooted one —
 * and it answers `undefined` for the rest, which the contract defines as "not a
 * path at all" and which a caller handles by offering the folder picker.
 *
 * **A relative path is one of the refusals**, and that is a narrowing of what
 * `contracts/system.ts` describes ("asks the OS for the working directory when
 * the input is relative"). There is no working directory here: Luma is launched
 * from a desktop launcher, so the process's CWD is `/` or the launcher's own
 * directory, and resolving `Videos/x.mkv` against either produces a path that
 * looks authoritative and is wrong. A playlist that carries a relative path is
 * one written for a different tool, and the honest answer is "Luma cannot say
 * where that is" rather than a guess stored as an identity.
 *
 * ## The join happens here, and the home directory comes from Rust
 *
 * `home_directory` is a command because only the shell knows the answer — a
 * WebView's environment is the desktop session's, and on Windows no environment
 * variable means the same thing. The join is a string operation on top of it,
 * because the *rule* about what counts as a path (`isAbsoluteFilesystemPath`,
 * `isHomeRelative`) belongs next to the guard in `security/paths.ts` that
 * already implements half of it. Rust is never handed a string to resolve: a
 * command that turns a string into a real path is the one primitive this whole
 * design avoids.
 */
class DesktopPaths implements PathsContract {
  private readonly bridge: Bridge;
  private readonly os: PlatformOs;
  private home: Promise<string | undefined> | undefined;

  constructor(bridge: Bridge, os: PlatformOs) {
    this.bridge = bridge;
    this.os = os;
  }

  async resolveUserPath(location: string): Promise<string | undefined> {
    const value = location.trim();
    if (value === "") return undefined;
    // A URL is not a path and `C:\x` is, so the test is for a scheme rather than
    // for a colon — `isAbsoluteFilesystemPath` is the same predicate the reveal
    // guard uses, so the two cannot disagree about what a path looks like.
    if (isAbsoluteFilesystemPath(value)) return value;
    if (!isHomeRelative(value)) return undefined;

    const home = await this.homeDirectory();
    if (home === undefined) return undefined;
    return joinPath(home, value.slice(1).replace(/^[/\\]+/, ""), this.os);
  }

  async homeDirectory(): Promise<string | undefined> {
    // Cached: the answer cannot change while the app runs, and the question is
    // asked once per playlist entry — a synced playlist of 400 `~/Videos/...`
    // paths would otherwise be 400 IPC round trips.
    this.home ??= this.readHome();
    return this.home;
  }

  async tempDirectory(): Promise<string | undefined> {
    // § 五十六's temporary files live in Luma's own session directory, which
    // Rust creates and sweeps (`AppState::new`). The renderer is never told
    // where that is: a caller holding the path could name a file inside it, and
    // every such caller is one the design would then have to check. Thumbnails
    // and remuxes come back from commands as bytes or as ids, not as paths.
    return undefined;
  }

  private async readHome(): Promise<string | undefined> {
    const home = await this.bridge.call<string | null>("home_directory", undefined, "unknown");
    return home ?? undefined;
  }
}

/** `~/x`, `~\x`. Not `~user/x`, which is a shell feature Luma does not offer. */
function isHomeRelative(value: string): boolean {
  return value === "~" || value.startsWith("~/") || value.startsWith("~\\");
}

/** Join two path fragments with the separator this OS uses. */
function joinPath(base: string, rest: string, os: PlatformOs): string {
  if (rest === "") return base;
  const separator = os === "windows" ? "\\" : "/";
  const trimmed = base.replace(/[/\\]+$/, "");
  const normalised = os === "windows" ? rest.replace(/\//g, "\\") : rest.replace(/\\/g, "/");
  return `${trimmed}${separator}${normalised}`;
}

/**
 * `WindowContract` over `@tauri-apps/api/window`.
 *
 * Both directions are real here, unlike the web's query-only version: the
 * permission is in `capabilities/default.json` and the WebView can reach the
 * current window. The getter is still total — `isAlwaysOnTop` answering `false`
 * for an unpinned window is *true*, and it lets a settings screen render its
 * checkbox without branching on a capability.
 *
 * The current window is fetched per call rather than held: a held `Window` would
 * outlive `dispose()`, and it is a thin handle to an IPC channel, so there is
 * nothing to cache.
 */
class DesktopWindow implements WindowContract {
  async setAlwaysOnTop(enabled: boolean): Promise<void> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setAlwaysOnTop(enabled);
  }

  async isAlwaysOnTop(): Promise<boolean> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return getCurrentWindow().isAlwaysOnTop();
  }
}

/**
 * `LaunchContract` for a build with `launchArguments: true` and
 * `singleInstance: false`.
 *
 * ## Why the initial locations are pulled and the subscription is not a no-op
 *
 * `take_startup_media` is a *pull* — Rust holds the files a command line or a
 * file association produced until the renderer asks for them, because an event
 * emitted during `setup` reaches a listener that does not exist yet, and the
 * symptom is a player that ignores the file you double-clicked. Taking clears
 * the list, so a remount does not replay them.
 *
 * `subscribe` therefore subscribes to `luma://opened`, which is also the *drop*
 * event: while `singleInstance` is false, a drop on the window is the only way
 * files arrive after startup. That is a real difference from what the contract
 * describes — a second launch opens a second window rather than routing its file
 * here — and it is recorded in `capabilities.singleInstance` and in
 * `PROJECT_STATUS.md` rather than hidden behind a subscription that looks like it
 * does more than it does.
 *
 * ## Paths only
 *
 * A `LaunchLocation` may be a path or a URL, and this build produces paths only:
 * `files_from_arguments` reads the command line for files, and a URL argument is
 * not something the shell hands over. That is narrower than the contract allows
 * rather than a violation of it — and the day URL arguments are supported, § 67's
 * scheme check belongs in Rust, where the argument is read.
 */
class DesktopLaunch implements LaunchContract {
  private readonly bridge: Bridge;
  private listeners: Subscribers<readonly LaunchLocation[]> | undefined;
  /**
   * Bumped whenever the shell subscription is torn down.
   *
   * `attach` is asynchronous, so a subscriber that mounts and unmounts
   * immediately — which a React strict-mode effect does on every mount — can
   * reach `detachNow` *before* `bridge.listen` resolves. Without this, the
   * removal function would be stored on a launch object that had already given
   * up its subscription, and the IPC listener would stay registered for the
   * process's lifetime, holding the whole store alive through its closure.
   */
  private generation = 0;

  constructor(bridge: Bridge) {
    this.bridge = bridge;
  }

  async initialLocations(): Promise<readonly LaunchLocation[]> {
    const opened = await this.bridge.call<OpenedMedia[]>(
      "take_startup_media",
      undefined,
      "unknown",
    );
    return opened.map(toLaunchLocation);
  }

  subscribe(handler: (locations: readonly LaunchLocation[]) => void): Unsubscribe {
    const listeners = (this.listeners ??= new Subscribers<readonly LaunchLocation[]>());
    if (listeners.size === 0) void this.attach(listeners, this.generation);

    const remove = listeners.add(handler);
    return () => {
      remove();
      // Dropped with the last subscriber rather than kept for the process's
      // lifetime: an app that unmounts its player would otherwise leave an IPC
      // listener and a closure over its store alive.
      if (this.listeners?.size === 0) this.detachNow();
    };
  }

  private async attach(
    listeners: Subscribers<readonly LaunchLocation[]>,
    generation: number,
  ): Promise<void> {
    let remove: Unsubscribe;
    try {
      remove = await this.bridge.listen<OpenedMedia[]>(OPENED_EVENT, (opened) => {
        listeners.emit(opened.map(toLaunchLocation));
      });
    } catch (error) {
      // A shell that cannot subscribe is one where a dropped file never reaches
      // the player. Reported rather than swallowed (§ 81) — and the app still
      // works, which is why this does not propagate into the caller's mount.
      logger.warn("Files dropped on the window will not reach the app.", {
        reason: failureKind(error),
      });
      return;
    }

    // See `generation`: the subscription may have been torn down while this was
    // in flight, in which case the removal has to happen now and not be stored.
    if (this.generation !== generation) {
      remove();
      return;
    }
    this.detach = remove;
  }

  private detach: Unsubscribe | undefined;

  private detachNow(): void {
    this.generation += 1;
    this.detach?.();
    this.detach = undefined;
    this.listeners = undefined;
  }
}

function toLaunchLocation(media: OpenedMedia): LaunchLocation {
  return { kind: "path", location: media.path };
}

/**
 * What this machine is, for a bug report (§ 八十五).
 *
 * Read from Rust (`platform_info`, a compile-time `cfg!`) rather than from
 * `navigator.userAgent`, because the user agent in a WebView is a string the
 * platform lies about and this is not. The architecture is the field that makes
 * a bug report actionable, and no page can read it.
 *
 * `runtimeVersion` is absent: Tauri does not expose the WebView's version to the
 * page, and deriving one from the user agent would be exactly the guess this
 * function exists to avoid.
 */
export function desktopPlatformInfo(rust: RustPlatformInfo, locale?: string): PlatformInfo {
  return {
    os: platformOsOf(rust.os),
    arch: rust.arch,
    runtime: "tauri",
    ...(locale === undefined || locale === "" ? {} : { locale }),
  };
}

/**
 * Map Rust's `std::env::consts::OS` onto the contract's union.
 *
 * An unrecognised value becomes `"unknown"` rather than passing through:
 * `PlatformOs` is a closed union that a UI switches on, and a string outside it
 * would type-check its way into a `never` branch that renders nothing.
 */
function platformOsOf(os: string): PlatformOs {
  switch (os) {
    case "linux":
    case "macos":
    case "windows":
    case "android":
    case "ios":
      return os;
    default:
      return "unknown";
  }
}

/** Read `platform_info` once, at adapter construction. */
export async function readPlatformInfo(bridge: Bridge): Promise<PlatformInfo> {
  const rust = await bridge.call<RustPlatformInfo>("platform_info", undefined, "unknown");
  return desktopPlatformInfo(rust, globalThis.navigator?.language);
}

/**
 * The `MediaErrorKind` behind a thrown value, without importing the class check.
 *
 * `readPlatformInfo` and `DesktopLaunch` both report a failure they do not
 * propagate, and both want the *kind* rather than the message for the log line —
 * a message from an IPC failure is the one string that could carry a path.
 */
function failureKind(error: unknown): MediaErrorKind | "unknown" {
  const kind = (error as { kind?: unknown }).kind;
  return typeof kind === "string" ? (kind as MediaErrorKind) : "unknown";
}
