/**
 * The web `SystemContract` (§ 四十三 – § 四十九).
 *
 * ## Mostly an absence, and the absence is load-bearing
 *
 * A browser tab has no file manager to reveal into, no home directory, no
 * temporary directory, no window chrome to pin and no way to be launched with a
 * file argument. Every one of those is a capability the capability record reports
 * as `false`, and a method that is still called anyway throws
 * `UnsupportedOperationError` — loudly, because reaching it means a UI ignored
 * the record, and a button that silently does nothing reads as a frozen app.
 *
 * ## What is real here
 *
 *  - **`openExternal`** — the one place a user-supplied string reaches something
 *    that acts on it. Validated first (`security/url.ts`), then opened through an
 *    anchor with `rel="noopener noreferrer"`, which is what keeps the new context
 *    from getting a handle on this one.
 *  - **`notify`** — `Notification`, including the permission dance, because
 *    "granted?" is not known until asked.
 *  - **`mediaControls`** — `navigator.mediaSession`: the OS media keys, the lock
 *    screen and the macOS Now Playing widget. `undefined` where the API is
 *    missing, which is what the contract asks for.
 *  - **`info`** — what a bug report needs (§ 八十五) and nothing more.
 *
 * ## The path rule on the web
 *
 * `resolveUserPath` returns `undefined` for *everything*. That is not a stub: a
 * browser cannot open an absolute path a user typed, and resolving one to
 * something openable does not exist. `library-core` refuses to expand `~`
 * deliberately (`media-item.ts` argues why), and this module is the seam that
 * would expand it on a platform where that means something — the web has no home
 * directory to expand it against, so guessing would produce a path that is
 * confidently wrong. A caller that gets `undefined` shows the folder picker
 * instead, which is the web's only way to reach a file the user did not drop.
 */

import { redactUrl } from "@luma/shared";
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
  type PlatformOs,
  type SystemContract,
  type WindowContract,
} from "../contracts/system";
import { assertExternalLink } from "../security/url";

/**
 * The globals this module reads, injected.
 *
 * Structural and optional throughout, for the same reason as everywhere else in
 * this package: jsdom has `Notification` and `navigator` but no `mediaSession`,
 * and a test wants to hand in exactly the one object it is exercising.
 */
export interface SystemEnvironment {
  readonly navigator?: NavigatorLike;
  readonly document?: Document;
  readonly Notification?: NotificationConstructorLike;
  /**
   * A CPU architecture, when the app obtained one.
   *
   * A page cannot read it synchronously: the only source is Chromium's
   * `navigator.userAgentData.getHighEntropyValues(["architecture"])`, which is a
   * promise, is behind a permissions policy, and does not exist elsewhere. So it
   * is *passed in* by an app that went and asked, and defaults to `"unknown"` —
   * a wrong architecture in a bug report is worse than an absent one, because
   * nobody checks it.
   */
  readonly architecture?: string;
  readonly mediaSession?: MediaSessionLike | null;
  /** Defaults to the `MediaMetadata` global. See `metadataFor`. */
  readonly MediaMetadata?: MetadataConstructorLike;
}

interface NavigatorLike {
  readonly userAgent?: string;
  readonly language?: string;
  readonly languages?: readonly string[];
  readonly platform?: string;
  readonly mediaSession?: MediaSessionLike | null;
}

/** The part of `Notification` this module uses. */
export interface NotificationLike {
  close(): void;
}

export interface NotificationConstructorLike {
  readonly permission: string;
  requestPermission?(): Promise<string>;
  new (title: string, options?: { readonly body?: string; readonly tag?: string }): NotificationLike;
}

/** The part of `MediaMetadata` this module uses. */
export interface MediaMetadataLike {
  title?: string;
  artist?: string;
  album?: string;
  artwork?: readonly ArtworkLike[];
}

export interface ArtworkLike {
  readonly src: string;
  readonly sizes?: string;
  readonly type?: string;
}

export interface MetadataConstructorLike {
  new (init?: MediaMetadataLike): MediaMetadataLike;
}

/**
 * The part of `MediaSession` this module uses.
 *
 * Handlers are typed as `(details?: unknown) => void` rather than with the DOM's
 * per-action detail unions: the details carry the seek offset and nothing this
 * package acts on — the contract hands the app a bare `MediaControlCommand`, and
 * a detail type here would only be re-exported.
 */
export interface MediaSessionLike {
  metadata: MediaMetadataLike | null;
  playbackState: string;
  setActionHandler(action: string, handler: ((details?: unknown) => void) | null): void;
  setPositionState?(state?: { duration?: number; playbackRate?: number; position?: number }): void;
}

/**
 * Every media-session action, and the one command it delivers.
 *
 * One action, one command, and the table is why: a session keeps exactly *one*
 * handler per action, so two commands claiming the same action means one of them
 * is unreachable — and which one depends on registration order, which is a
 * silent behaviour change the day somebody reorders a table. Listing the pairs
 * makes the mapping a function rather than a race.
 *
 * ## Why `toggle` is not in here
 *
 * `MediaControlCommand` has both `play`/`pause` and a composite `toggle`, and the
 * web is the runtime that can tell them apart: the Media Session API has
 * `play` and `pause` keys and no `PlayPause`, so a press arrives knowing which it
 * was. Synthesising `toggle` from those two — which is what an earlier version of
 * this table did, by claiming both actions for it — throws that distinction away
 * and leaves `play` and `pause` undeliverable forever. An app that *wants* toggle
 * semantics keeps playback state anyway (it publishes it through
 * `setPlaybackState`), so it can decide from what it has; an app cannot recover a
 * distinction it was never handed.
 *
 * `toggle` is therefore what a runtime with a single affordance delivers —
 * MPRIS's `PlayPause`, a tray button, a one-button lock screen — and the desktop
 * backend maps its own actions onto it. `ACTION_COMMAND` and `toggle` between
 * them cover every command; a test asserts that, in both directions, so this
 * table cannot drift away from the union.
 */
const ACTION_COMMAND: ReadonlyMap<string, MediaControlCommand> = new Map([
  ["play", "play"],
  ["pause", "pause"],
  ["stop", "stop"],
  ["nexttrack", "next"],
  ["previoustrack", "previous"],
  ["seekforward", "seek-forward"],
  ["seekbackward", "seek-backward"],
]);

/**
 * Every command, which is what a subscriber is registered against.
 *
 * `onCommand` is all-or-nothing by design — the app is a player, and it wants
 * every key — so a subscriber is registered for the whole union rather than for
 * the six commands the web can actually produce. `toggle` being in this list and
 * not in `ACTION_COMMAND` above is the difference between "the app listens for
 * it" and "this runtime can produce it".
 */
const ALL_COMMANDS: readonly MediaControlCommand[] = [
  "play",
  "pause",
  "toggle",
  "stop",
  "next",
  "previous",
  "seek-forward",
  "seek-backward",
];

/** The reverse of `ACTION_COMMAND`: what each command has to wire up. */
const ACTIONS_FOR_COMMAND: ReadonlyMap<MediaControlCommand, readonly string[]> = ((): ReadonlyMap<
  MediaControlCommand,
  readonly string[]
> => {
  const index = new Map<MediaControlCommand, string[]>();
  for (const [action, command] of ACTION_COMMAND) {
    index.set(command, [...(index.get(command) ?? []), action]);
  }
  return index;
})();

/** Playback states, mapped to the session's three-value enum. */
const PLAYBACK_STATES: Readonly<Record<"playing" | "paused" | "stopped", string>> = {
  playing: "playing",
  paused: "paused",
  stopped: "none",
};

export interface WebSystemOptions {
  readonly environment?: SystemEnvironment;
  readonly info?: PlatformInfo;
}

export class WebSystemAdapter implements SystemContract {
  readonly info: PlatformInfo;
  readonly paths: PathsContract;
  readonly mediaControls: MediaControlsContract | undefined;
  readonly window: WindowContract;
  readonly launch: LaunchContract;

  private readonly environment: SystemEnvironment;

  // Every field is assigned in the constructor body rather than by an
  // initializer: `info` is derived from `environment`, and field initializers
  // run in declaration order *before* the body — so an initializer for `info`
  // would read an `environment` that had not been assigned yet.
  constructor(options: WebSystemOptions = {}) {
    const environment = options.environment ?? (globalThis as SystemEnvironment);
    const session = environment.mediaSession ?? environment.navigator?.mediaSession;
    this.environment = environment;
    this.info = options.info ?? detectPlatformInfo(environment);
    this.paths = createWebPaths();
    this.window = createWebWindow();
    this.launch = createWebLaunch();
    this.mediaControls =
      session === undefined || session === null ? undefined : new WebMediaControls(environment);
  }

  /**
   * There is no file manager to reveal into, so there is nothing to validate.
   *
   * `security/paths.ts` has a shape guard for a path on its way to the operating
   * system, and this method deliberately does not call it: the guard exists to
   * catch a *URL* being handed to a shell that would open it, and no shell is
   * reachable from here at all. Calling it would suggest otherwise — and a
   * reviewer who saw the guard here would reasonably conclude that the web build
   * has a reveal feature and that its safety depends on a string check.
   */
  async revealInFolder(): Promise<void> {
    throw new UnsupportedOperationError(
      "revealInFolder",
      "a browser page cannot open the operating system's file manager",
    );
  }

  /**
   * Open a link in a new context, after validating it.
   *
   * `noopener` and `noreferrer` together are what stop the opened page from
   * reaching back through `window.opener` — which for a page that is itself
   * running Luma's own code is the difference between a link and a
   * cross-window script channel.
   *
   * What this cannot report: a popup the browser blocked. `window.open` returns
   * `null` for a permitted open *as well as* a blocked one once `noopener` is
   * set, so the return value carries no information and is not inspected.
   * Everything this method *does* know about — a bad scheme, a relative link,
   * embedded credentials, a control character — throws, because a link that does
   * nothing when clicked is indistinguishable from a broken one.
   */
  async openExternal(url: string): Promise<void> {
    const parsed = assertExternalLink(url, "The link");
    const href = parsed.href;
    const doc = this.environment.document;

    if (doc !== undefined) {
      const anchor = doc.createElement("a");
      anchor.href = href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.click();
      return;
    }

    const open = (globalThis as { open?: (url: string, target: string, features: string) => unknown })
      .open;
    if (open === undefined) {
      throw new UnsupportedOperationError(
        "openExternal",
        `there is nothing here that can open ${redactUrl(href)}`,
      );
    }
    open(href, "_blank", "noopener,noreferrer");
  }

  /**
   * Show an OS notification, or resolve `false` if there will not be one.
   *
   * The permission dance is the whole of the implementation: a page starts at
   * `"default"`, and `requestPermission` must be called from a user gesture —
   * so the *first* notification a click produces is the one that asks, and the
   * caller must not treat `false` as an error.
   *
   * ## What must not be put in here
   *
   * The OS renders `title` and `body` on a lock screen and in a notification
   * centre, which is a separate process (§ 88, § 53). Nothing in this method can
   * tell a title from a path, and a guard that scanned for `/` would refuse
   * "Episode 3/12" — so the rule lives at the call site: a notification says
   * *what is playing*, never *where it lives*.
   */
  async notify(request: NotificationRequest): Promise<boolean> {
    const Notification = this.environment.Notification;
    if (Notification === undefined) return false;

    let permission = Notification.permission;
    if (permission === "default" && Notification.requestPermission !== undefined) {
      try {
        permission = await Notification.requestPermission();
      } catch {
        // A refused or unavailable permission prompt is a "no", not a failure to
        // report: the caller's contract already makes `false` the ordinary
        // answer, and there is nothing it could do differently.
        return false;
      }
    }
    if (permission !== "granted") return false;

    // The handle is deliberately not kept and not closed: the notification
    // belongs to the operating system from here, and closing it would be Luma
    // taking away a message the user has not read. Replacement between tracks is
    // what `tag` is for — it is `kind`, because the API has no field for
    // "error" and the OS owns the styling.
    new Notification(request.title, {
      ...(request.body === undefined ? {} : { body: request.body }),
      tag: request.kind ?? "info",
    });
    return true;
  }
}

/**
 * Read the version strings a bug report is judged on (§ 八十五).
 *
 * Deliberately not the whole user-agent string: it is a fingerprint, it is
 * hundreds of characters of noise, and the *only* questions a bug report asks
 * are "which browser" and "which version". The full string is available from the
 * runtime for anyone who needs it.
 */
export function detectPlatformInfo(environment: SystemEnvironment): PlatformInfo {
  const navigator = environment.navigator;
  const userAgent = navigator?.userAgent ?? "";
  const runtimeVersion = versionFromUserAgent(userAgent);
  const locale = navigator?.language ?? navigator?.languages?.[0];

  return {
    os: osFromUserAgent(userAgent, navigator?.platform),
    // See `SystemEnvironment.architecture`: a page cannot read this on demand.
    arch: environment.architecture ?? "unknown",
    runtime: "browser",
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    ...(locale === undefined || locale === "" ? {} : { locale }),
  };
}

/**
 * The platform, from the user agent.
 *
 * User-agent sniffing is discouraged, and this is the one place it is right:
 * `PlatformInfo` exists *for a bug report*, and a bug report that says "it is
 * broken on iOS" is worth ten that say "it is broken". It is never used to
 * decide behaviour — that is `capabilities.ts`'s job, and it feature-detects.
 */
function osFromUserAgent(userAgent: string, platform: string | undefined): PlatformOs {
  const ua = userAgent.toLowerCase();
  if (/android/.test(ua)) return "android";
  if (/iphone|ipad|ipod/.test(ua)) return "ios";
  // An iPad running a desktop-class UA reports as a Mac; the touch-point hint is
  // the only signal left, and it is not available to a plain page — so this is
  // the one miss, and it is a *bug report* field, not a behaviour switch.
  if (/windows/.test(ua)) return "windows";
  if (/mac os x|macintosh/.test(ua)) return "macos";
  if (/cros/.test(ua)) return "unknown";
  if (/linux|x11/.test(ua)) return "linux";
  const hint = platform?.toLowerCase() ?? "";
  if (hint.startsWith("win")) return "windows";
  if (hint.startsWith("mac")) return "macos";
  if (hint.startsWith("linux")) return "linux";
  return "unknown";
}

/** The first browser token in the user agent, as "Name 123.4". */
function versionFromUserAgent(userAgent: string): string | undefined {
  // Order matters: every Chromium derivative also claims Chrome, and Chrome also
  // claims Safari, so the most specific name has to be tested first.
  const patterns: readonly (readonly [string, RegExp])[] = [
    ["Edge", /Edg\/([\d.]+)/],
    ["Opera", /OPR\/([\d.]+)/],
    ["Samsung Internet", /SamsungBrowser\/([\d.]+)/],
    ["Firefox", /Firefox\/([\d.]+)/],
    ["Chrome", /Chrome\/([\d.]+)/],
    ["Safari", /Version\/([\d.]+).*Safari/],
    ["jsdom", /jsdom\/([\d.]+)/],
  ];
  for (const [name, pattern] of patterns) {
    const match = pattern.exec(userAgent);
    if (match?.[1] !== undefined) return `${name} ${match[1]}`;
  }
  return undefined;
}

/**
 * The web `PathsContract`.
 *
 * Exported because it is a complete answer to a question ("where is the home
 * directory?") that a *test* and a desktop backend both want to assert against,
 * and because `WebSystemAdapter` is too large a thing to construct in order to
 * ask it.
 */
export function createWebPaths(): PathsContract {
  return {
    async resolveUserPath(): Promise<string | undefined> {
      // See the file header. Not "not implemented": on the web there is no path
      // a user can type that Luma could open, so the honest answer is "no", and
      // the caller offers the folder picker instead.
      return undefined;
    },
    async homeDirectory(): Promise<string | undefined> {
      return undefined;
    },
    async tempDirectory(): Promise<string | undefined> {
      // § 五十六's temporary files are Cache Storage here, which is not a path.
      // A caller that made one up would write somewhere it does not own.
      return undefined;
    },
  };
}

/**
 * `WindowContract` on the web: query is total, mutation throws.
 *
 * The asymmetry is deliberate. `isAlwaysOnTop` answering `false` is *true* — the
 * tab is not on top and no code path could make it so — and it lets a settings
 * screen render its checkbox without branching. `setAlwaysOnTop` throws, because
 * it is the one that would otherwise be a control the user clicks with nothing
 * happening.
 */
export function createWebWindow(): WindowContract {
  return {
    async setAlwaysOnTop(): Promise<void> {
      throw new UnsupportedOperationError(
        "setAlwaysOnTop",
        "a browser tab cannot pin itself above other windows",
      );
    },
    async isAlwaysOnTop(): Promise<boolean> {
      return false;
    },
  };
}

/**
 * `LaunchContract` on the web: nothing launched this page.
 *
 * The subscribe is a no-op that returns a working unsubscribe rather than
 * throwing, because a caller subscribing unconditionally is doing the right
 * thing — § 四十九's single-instance routing simply has no web equivalent, and
 * an app that has to branch on that would be branching on the platform, which is
 * what this package exists to prevent.
 */
export function createWebLaunch(): LaunchContract {
  return {
    async initialLocations(): Promise<readonly LaunchLocation[]> {
      return [];
    },
    subscribe(): () => void {
      return () => {
        // Nothing was registered; unsubscribing is still legal and still safe.
      };
    },
  };
}

/**
 * `MediaControlsContract` over `navigator.mediaSession`.
 *
 * ## Artwork is checked, and that is the one real guard here
 *
 * `NowPlayingState.artworkUrl` is fetched by a *different process* — the OS's
 * media widget, MPRIS, the lock screen — which is exactly the boundary § 88 is
 * about: it must be a remote URL the OS fetches, never a local path and never a
 * credential. A `file:`, `blob:` or handle-backed value is dropped rather than
 * passed on, and a URL with embedded credentials is dropped too. The title,
 * artist and album are shown as text and are not paths by construction: they are
 * metadata a human reads.
 *
 * ## Position state throws, and the throw is not ours
 *
 * `setPositionState` raises a `TypeError` if the position is past the duration
 * or the duration is not finite — a *real* case here, because a duration of `0`
 * is what an unprobed stream reports. The call is therefore guarded rather than
 * wrapped: a position that cannot be represented is not published, and playback
 * continues.
 */
export class WebMediaControls implements MediaControlsContract {
  private readonly session: MediaSessionLike;
  private readonly environment: SystemEnvironment;
  private readonly handlers = new Map<MediaControlCommand, Set<(command: MediaControlCommand) => void>>();

  constructor(environment: SystemEnvironment) {
    const session = environment.mediaSession ?? environment.navigator?.mediaSession;
    if (session === undefined || session === null) {
      throw new UnsupportedOperationError(
        "mediaControls",
        "this runtime has no media session to publish to",
      );
    }
    this.environment = environment;
    this.session = session;
  }

  async setNowPlaying(state: NowPlayingState): Promise<void> {
    this.session.metadata = this.metadataFor(state);
    this.publishPosition(state);
  }

  async setPlaybackState(state: "playing" | "paused" | "stopped"): Promise<void> {
    this.session.playbackState = PLAYBACK_STATES[state];
  }

  onCommand(handler: (command: MediaControlCommand) => void): () => void {
    for (const command of ALL_COMMANDS) this.addHandler(command, handler);
    let live = true;
    return () => {
      // Idempotent, because a caller that unsubscribes from a cleanup *and* from
      // a teardown path would otherwise knock a later subscriber's wiring down.
      if (!live) return;
      live = false;
      for (const command of ALL_COMMANDS) this.removeHandler(command, handler);
    };
  }

  /**
   * Reset the widget, and deliberately not the action handlers.
   *
   * "Playback ended" is not "Luma is done": the media key that starts the next
   * thing is the same key that paused this one, so unregistering on clear would
   * leave the user pressing a button that has stopped working — with no visible
   * reason why. Unsubscribing is `onCommand`'s returned function's job.
   */
  async clear(): Promise<void> {
    this.session.metadata = null;
    this.session.playbackState = PLAYBACK_STATES.stopped;
    // Position state has no `null` form; the no-argument call is how the API
    // says "no position", which is exactly what clearing the widget means.
    this.session.setPositionState?.();
  }

  // --- Plumbing ------------------------------------------------------------

  private metadataFor(state: NowPlayingState): MediaMetadataLike {
    const artwork = artworkFor(state.artworkUrl);
    const Metadata = this.metadataConstructor();
    return new Metadata({
      title: state.title,
      ...(state.artist === undefined ? {} : { artist: state.artist }),
      ...(state.album === undefined ? {} : { album: state.album }),
      ...(artwork === undefined ? {} : { artwork: [artwork] }),
    });
  }

  /**
   * The `MediaMetadata` constructor.
   *
   * Falls back to `PlainMediaMetadata` only where the DOM global is missing — a
   * test shim, or a partial polyfill. In a real browser the two ship together:
   * there is no runtime with a `mediaSession` and no `MediaMetadata`, so the
   * fallback is not a compatibility path, it is a *testability* one, and saying
   * so is what keeps it from being deleted as dead code.
   */
  private metadataConstructor(): MetadataConstructorLike {
    const injected =
      this.environment.MediaMetadata ?? (globalThis as SystemEnvironment).MediaMetadata;
    return injected ?? PlainMediaMetadata;
  }

  private publishPosition(state: NowPlayingState): void {
    const setPositionState = this.session.setPositionState;
    if (setPositionState === undefined) return;

    const duration = state.durationSeconds;
    const position = state.positionSeconds;
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = position === undefined || !Number.isFinite(position) ? 0 : position;
    if (clamped < 0 || clamped > duration) return;

    try {
      setPositionState.call(this.session, { duration, position: clamped, playbackRate: 1 });
    } catch {
      // See the class comment: the API raises for a state it will not accept,
      // and a media session that declines a scrubber position is not a reason to
      // interrupt playback. The metadata above has already been published.
    }
  }

  private addHandler(command: MediaControlCommand, handler: (command: MediaControlCommand) => void): void {
    const registered = this.handlers.get(command) ?? new Set();
    const first = registered.size === 0;
    registered.add(handler);
    this.handlers.set(command, registered);
    // Wired on the *first* subscriber only: the session holds one handler per
    // action, and re-registering for every subscriber would be several writes to
    // the OS for one outcome.
    if (!first) return;
    for (const action of ACTIONS_FOR_COMMAND.get(command) ?? []) {
      try {
        this.session.setActionHandler(action, () => this.dispatch(action));
      } catch {
        // WebKit can expose Media Session while declining individual actions.
      }
    }
  }

  private removeHandler(command: MediaControlCommand, handler: (command: MediaControlCommand) => void): void {
    const registered = this.handlers.get(command);
    registered?.delete(handler);
    if (registered === undefined || registered.size > 0) return;
    // Unwired only when the last subscriber for *this* command has gone. An
    // action is owned by one command (`ACTION_COMMAND`), so no other command's
    // wiring is touched by this.
    for (const action of ACTIONS_FOR_COMMAND.get(command) ?? []) {
      try {
        this.session.setActionHandler(action, null);
      } catch {
        // Unsupported actions also reject removal.
      }
    }
  }

  /**
   * Deliver a session action to whoever is listening for it now.
   *
   * The command is resolved at press time rather than captured when the handler
   * was installed, so a subscriber that arrives after the wiring still hears the
   * next key. The listener set is copied before iterating: a listener that
   * unsubscribes inside its own callback — which is the natural thing to write —
   * would otherwise mutate the set being iterated.
   */
  private dispatch(action: string): void {
    const command = ACTION_COMMAND.get(action);
    if (command === undefined) return;
    for (const listener of [...(this.handlers.get(command) ?? [])]) listener(command);
  }
}

/**
 * The stand-in used when `MediaMetadata` is not on the global object.
 *
 * Declared as a class rather than an arrow function because `MetadataConstructorLike`
 * is a *construct* signature — the real global is a class, and a factory
 * pretending to be one would be a second shape to keep in step. The instance is
 * empty until `Object.assign` copies the init across; every field of
 * `MediaMetadataLike` is optional, which is what makes that legal.
 */
class PlainMediaMetadata {
  constructor(init: MediaMetadataLike = {}) {
    Object.assign(this, init);
  }
}

/** One artwork entry, or nothing when the URL is not one the OS should fetch. */
function artworkFor(artworkUrl: string | undefined): ArtworkLike | undefined {
  if (artworkUrl === undefined || artworkUrl === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(artworkUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  return { src: parsed.href };
}
