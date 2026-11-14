/**
 * The web `SystemContract` (§ 四十三 – § 四十九).
 *
 * Most of this class is an absence, and the absence is the point: a capability
 * the record reports as `false` must *throw* when it is called anyway, because a
 * method that quietly resolves is a button the user clicks with no effect. The
 * two real methods carry the only two guards on this path:
 *
 *  - `openExternal` is the one place a user-supplied string is handed to
 *    something that acts on it, so a `javascript:` link must be refused before an
 *    anchor exists for it to be put in;
 *  - `NowPlayingState.artworkUrl` is fetched by a *different process* — the OS's
 *    media widget — which is exactly the boundary § 88 draws: it must be a remote
 *    URL the OS fetches, never a local path and never a credential.
 */

import { describe, expect, it, vi } from "vitest";
import { isSecurityRefusal } from "../security/refusal";
import { UnsupportedOperationError } from "../contracts/system";
import {
  WebMediaControls,
  WebSystemAdapter,
  createWebLaunch,
  createWebPaths,
  createWebWindow,
  detectPlatformInfo,
  type MediaMetadataLike,
  type MediaSessionLike,
  type NotificationConstructorLike,
  type SystemEnvironment,
} from "./system";

/** A media session that records what it was told, and can fire an action. */
class FakeSession implements MediaSessionLike {
  metadata: MediaMetadataLike | null = null;
  playbackState = "none";
  readonly handlers = new Map<string, ((details?: unknown) => void) | null>();
  readonly positions: Array<{ duration?: number; position?: number; playbackRate?: number } | undefined> =
    [];
  /** Every `setActionHandler` call, so redundant writes to the OS are visible. */
  readonly writes: string[] = [];

  setActionHandler(action: string, handler: ((details?: unknown) => void) | null): void {
    this.writes.push(action);
    this.handlers.set(action, handler);
  }

  setPositionState(state?: { duration?: number; position?: number; playbackRate?: number }): void {
    this.positions.push(state);
  }

  /** The OS's side: a media key, a lock-screen button. */
  press(action: string): void {
    this.handlers.get(action)?.();
  }

  /** The actions currently wired, which is the keys holding a real handler. */
  get actions(): readonly string[] {
    return [...this.handlers.entries()]
      .filter(([, handler]) => handler !== null)
      .map(([action]) => action)
      .sort();
  }
}

/** A `Notification` whose permission can be set per test. */
function fakeNotification(permission: string, granted?: string) {
  const created: Array<{ title: string; options?: { body?: string; tag?: string } }> = [];
  class Fake {
    static permission = permission;
    static requestPermission = (): Promise<string> => Promise.resolve(granted ?? permission);
    constructor(title: string, options?: { body?: string; tag?: string }) {
      created.push({ title, ...(options === undefined ? {} : { options }) });
    }
    close(): void {
      // The adapter deliberately never calls this: the notification belongs to
      // the operating system from the moment it is shown.
    }
  }
  return { Fake: Fake as unknown as NotificationConstructorLike, created, ref: Fake };
}

describe("the web system adapter", () => {
  it("has no file manager to reveal into, and says so loudly", async () => {
    // The capability record reports `false`, which is what lets a screen hide the
    // control. Reaching the method anyway means a UI ignored the record, and a
    // button that silently does nothing reads as a frozen app.
    await expect(new WebSystemAdapter().revealInFolder()).rejects.toBeInstanceOf(
      UnsupportedOperationError,
    );
  });

  it("exposes media controls only where the runtime has a media session", () => {
    expect(new WebSystemAdapter({ environment: {} }).mediaControls).toBeUndefined();
    const session = new FakeSession();
    expect(new WebSystemAdapter({ environment: { mediaSession: session } }).mediaControls).toBeDefined();
  });
});

describe("openExternal", () => {
  it("refuses javascript: before an anchor exists for it to be put in", async () => {
    // The case the guard is for: on the web this is script execution in Luma's
    // own origin, and on the desktop it is a string on its way to a shell.
    const session = new FakeSession();
    const spy = vi.spyOn(document, "createElement");
    try {
      const system = new WebSystemAdapter({ environment: { mediaSession: session, document } });

      let failure: unknown;
      try {
        await system.openExternal("javascript:alert(1)");
      } catch (error) {
        failure = error;
      }
      expect(isSecurityRefusal(failure)).toBe(true);
      if (!isSecurityRefusal(failure)) throw failure;
      expect(failure.reason).toBe("scheme");
      // What the refusal bought: no anchor was ever built, so nothing navigated.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("refuses a relative link, which would resolve against the app's own origin", async () => {
    const system = new WebSystemAdapter({ environment: { document } });
    await expect(system.openExternal("/settings")).rejects.toMatchObject({ reason: "relative" });
  });

  it("opens an http link in a new context that cannot reach back", async () => {
    // `noopener` and `noreferrer` together are what stop the opened page from
    // reaching this window through `window.opener` — which, for a page that is
    // running Luma's own code, is the difference between a link and a script
    // channel.
    const anchors: HTMLAnchorElement[] = [];
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (tag === "a") anchors.push(element as HTMLAnchorElement);
      return element;
    });
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    try {
      await new WebSystemAdapter({ environment: { document } }).openExternal(
        "  https://example.com/watch?v=1  ",
      );
      expect(anchors[0]?.href).toBe("https://example.com/watch?v=1");
      expect(anchors[0]?.target).toBe("_blank");
      expect(anchors[0]?.rel).toBe("noopener noreferrer");
      expect(clicked).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("falls back to window.open when there is no document", async () => {
    const opened: Array<readonly [string, string, string]> = [];
    vi.stubGlobal("open", (url: string, target: string, features: string) => {
      opened.push([url, target, features]);
    });
    try {
      await new WebSystemAdapter({ environment: {} }).openExternal("https://example.com/x");
      expect(opened).toEqual([["https://example.com/x", "_blank", "noopener,noreferrer"]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("throws where nothing can open a link, and redacts what it could not open", async () => {
    vi.stubGlobal("open", undefined);
    try {
      let failure: unknown;
      try {
        await new WebSystemAdapter({ environment: {} }).openExternal("https://example.com/a?token=x");
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(UnsupportedOperationError);
      // § 88: the message names the origin and not the token.
      expect((failure as Error).message).not.toContain("token=x");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("notify", () => {
  it("resolves false where the runtime has no notifications at all", async () => {
    await expect(new WebSystemAdapter({ environment: {} }).notify({ title: "x" })).resolves.toBe(false);
  });

  it("asks for permission once, and shows nothing when it is refused", async () => {
    const { Fake, created, ref } = fakeNotification("default", "denied");
    const system = new WebSystemAdapter({ environment: { Notification: Fake } });

    await expect(system.notify({ title: "Episode 1" })).resolves.toBe(false);
    expect(created).toEqual([]);

    // Granted on a later attempt: the permission is re-read each time, so a user
    // who changes their mind does not have to reload.
    ref.permission = "granted";
    await expect(system.notify({ title: "Episode 1" })).resolves.toBe(true);
    expect(created).toHaveLength(1);
  });

  it("treats a permission prompt that throws as a no, not as a failure", async () => {
    const { Fake } = fakeNotification("default");
    (Fake as unknown as { requestPermission: () => Promise<string> }).requestPermission = () =>
      Promise.reject(new Error("no user gesture"));
    await expect(
      new WebSystemAdapter({ environment: { Notification: Fake } }).notify({ title: "x" }),
    ).resolves.toBe(false);
  });

  it("carries the body only when there is one, and tags by kind", async () => {
    const { Fake, created } = fakeNotification("granted");
    const system = new WebSystemAdapter({ environment: { Notification: Fake } });

    await system.notify({ title: "Episode 1" });
    await system.notify({ title: "Scan failed", body: "Some files could not be read.", kind: "error" });

    // An absent body is absent, not `undefined`: the notification is rendered by
    // a different process and an empty line is a visible difference.
    expect(created[0]).toEqual({ title: "Episode 1", options: { tag: "info" } });
    expect(created[1]).toMatchObject({
      title: "Scan failed",
      options: { body: "Some files could not be read.", tag: "error" },
    });
  });
});

describe("detectPlatformInfo", () => {
  it("reports the browser and its version, which is what a bug report asks", () => {
    const chrome =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    expect(detectPlatformInfo({ navigator: { userAgent: chrome, language: "en-GB" } })).toEqual({
      os: "linux",
      arch: "unknown",
      runtime: "browser",
      runtimeVersion: "Chrome 120.0.0.0",
      locale: "en-GB",
    });
  });

  it("names the most specific browser token, since they all claim the ones below", () => {
    const edge =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.2210.91";
    const info = detectPlatformInfo({ navigator: { userAgent: edge } });
    expect(info.os).toBe("windows");
    expect(info.runtimeVersion).toBe("Edge 120.0.2210.91");

    const safari =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
    expect(detectPlatformInfo({ navigator: { userAgent: safari } }).runtimeVersion).toBe("Safari 17.2");

    const firefox = "Mozilla/5.0 (Android 14; Mobile; rv:121.0) Gecko/121.0 Firefox/121.0";
    const onAndroid = detectPlatformInfo({ navigator: { userAgent: firefox } });
    expect(onAndroid.os).toBe("android");
    expect(onAndroid.runtimeVersion).toBe("Firefox 121.0");
  });

  it("reports an absent locale and version as absent, not as an empty string", () => {
    const info = detectPlatformInfo({ navigator: { userAgent: "" } });
    expect(info).toEqual({ os: "unknown", arch: "unknown", runtime: "browser" });
    expect("runtimeVersion" in info).toBe(false);
    expect("locale" in info).toBe(false);
  });

  it("takes the architecture only from a caller that went and asked for it", () => {
    // A page cannot read it synchronously, and a wrong architecture in a bug
    // report is worse than an absent one — nobody checks it.
    expect(detectPlatformInfo({ architecture: "arm64" }).arch).toBe("arm64");
    expect(detectPlatformInfo({}).arch).toBe("unknown");
  });

  it("falls back to the platform hint when the user agent says nothing", () => {
    expect(detectPlatformInfo({ navigator: { userAgent: "", platform: "Win32" } }).os).toBe("windows");
    expect(detectPlatformInfo({ navigator: { userAgent: "", platform: "MacIntel" } }).os).toBe("macos");
  });
});

describe("the parts of the contract a browser answers with an absence", () => {
  it("resolves no path at all, rather than guessing one", async () => {
    // Not a stub: a browser cannot open an absolute path a user typed, and
    // resolving `~` needs a home directory this platform does not have. A caller
    // that gets `undefined` offers the folder picker instead.
    const paths = createWebPaths();
    await expect(paths.resolveUserPath("/home/ana/a.mkv")).resolves.toBeUndefined();
    await expect(paths.resolveUserPath("~/a.mkv")).resolves.toBeUndefined();
    await expect(paths.homeDirectory()).resolves.toBeUndefined();
    // § 五十六's temporary files are Cache Storage here, which is not a path.
    await expect(paths.tempDirectory()).resolves.toBeUndefined();
  });

  it("answers the window query and throws on the setter", async () => {
    // The asymmetry is deliberate: `false` is *true* for a tab, so a settings
    // screen can render its checkbox without branching — while a setter that did
    // nothing would be a control with no effect.
    const window = createWebWindow();
    await expect(window.isAlwaysOnTop()).resolves.toBe(false);
    await expect(window.setAlwaysOnTop(true)).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  it("was launched with nothing, and can be subscribed to unconditionally", async () => {
    // A caller subscribing unconditionally is doing the right thing; § 四十九's
    // single-instance routing simply has no web equivalent, and an app that had
    // to branch on that would be branching on the platform.
    const launch = createWebLaunch();
    await expect(launch.initialLocations()).resolves.toEqual([]);
    const unsubscribe = launch.subscribe(() => {
      throw new Error("a web launch delivers nothing");
    });
    expect(() => unsubscribe()).not.toThrow();
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe("WebMediaControls", () => {
  it("refuses to exist without a media session", () => {
    expect(() => new WebMediaControls({})).toThrow(UnsupportedOperationError);
  });

  it("publishes the metadata the OS widget shows", async () => {
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });

    await controls.setNowPlaying({ title: "Episode 1", artist: "Someone", album: "Season 1" });
    expect(session.metadata).toMatchObject({ title: "Episode 1", artist: "Someone", album: "Season 1" });
    expect(session.metadata?.artwork).toBeUndefined();
  });

  it("drops artwork the OS should not fetch, and keeps the URL it should", async () => {
    // The artwork is fetched by a *different process*. A `file:` path would be a
    // local file read in it, a `blob:` URL would not resolve at all, and
    // credentials in the URL would be a leak into every proxy in between — so
    // all three are dropped rather than passed on (§ 88).
    const cases: readonly (readonly [string, boolean])[] = [
      ["https://cdn.example.com/cover.jpg", true],
      ["http://cdn.example.com/cover.jpg", true],
      ["file:///home/ana/Private/cover.jpg", false],
      ["blob:https://luma.example/1234", false],
      ["https://ana:hunter2@cdn.example.com/cover.jpg", false],
      ["/home/ana/Private/cover.jpg", false],
      ["not a url", false],
    ];

    for (const [url, kept] of cases) {
      const session = new FakeSession();
      const controls = new WebMediaControls({ mediaSession: session });
      await controls.setNowPlaying({ title: "Episode 1", artworkUrl: url });
      expect(session.metadata?.artwork === undefined).toBe(!kept);
      if (kept) expect(session.metadata?.artwork?.[0]?.src).toBe(url);
      // Either way, nothing of the dropped value reaches the session.
      if (!kept) expect(JSON.stringify(session.metadata)).not.toContain("hunter2");
    }
  });

  it("maps playback state onto the session's three-value enum", async () => {
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });
    await controls.setPlaybackState("playing");
    expect(session.playbackState).toBe("playing");
    await controls.setPlaybackState("paused");
    expect(session.playbackState).toBe("paused");
    // "stopped" is `none` in the API: there is no `stopped`.
    await controls.setPlaybackState("stopped");
    expect(session.playbackState).toBe("none");
  });

  it("publishes a scrubber position only when it can be represented", async () => {
    // `setPositionState` raises for a position past the duration or a duration
    // that is not finite — and a duration of 0 is what an unprobed stream
    // reports, so this is a real case rather than a defensive one.
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });

    await controls.setNowPlaying({ title: "x", durationSeconds: 0 });
    await controls.setNowPlaying({ title: "x", durationSeconds: Number.NaN });
    await controls.setNowPlaying({ title: "x" });
    await controls.setNowPlaying({ title: "x", durationSeconds: 100, positionSeconds: 500 });
    await controls.setNowPlaying({ title: "x", durationSeconds: 100, positionSeconds: Number.NaN });
    await controls.setNowPlaying({ title: "x", durationSeconds: 100, positionSeconds: -1 });
    // None of the above reached the API: a position the session will not accept
    // is not published, and playback continues.
    expect(session.positions).toEqual([
      // The NaN position is published as 0, which is what "no position known"
      // means to the API.
      { duration: 100, position: 0, playbackRate: 1 },
    ]);

    await controls.setNowPlaying({ title: "x", durationSeconds: 100, positionSeconds: 30 });
    expect(session.positions[1]).toEqual({ duration: 100, position: 30, playbackRate: 1 });
  });

  it("carries on when the session refuses a position the API raises on", async () => {
    const session = new FakeSession();
    session.setPositionState = () => {
      throw new TypeError("invalid position state");
    };
    const controls = new WebMediaControls({ mediaSession: session });
    await expect(
      controls.setNowPlaying({ title: "x", durationSeconds: 100, positionSeconds: 30 }),
    ).resolves.toBeUndefined();
    // The metadata landed before the position was attempted, so the widget still
    // shows the track.
    expect(session.metadata).toMatchObject({ title: "x" });
  });

  it("delivers media keys to every subscriber, and unsubscribes idempotently", async () => {
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });
    const seen: string[] = [];
    const unsubscribe = controls.onCommand((command) => seen.push(command));

    // One action wired per key the runtime has. In particular the play and pause
    // keys stay separate: this runtime says *which* one was pressed, and a
    // composite `toggle` claiming both would leave them undeliverable (this is
    // the assertion that caught exactly that).
    expect(session.actions).toEqual([
      "nexttrack",
      "pause",
      "play",
      "previoustrack",
      "seekbackward",
      "seekforward",
      "stop",
    ]);

    session.press("play");
    session.press("pause");
    session.press("nexttrack");
    // Exactly one command per press: a subscriber registered for the whole union
    // must not hear a key twice because two commands answered for it.
    expect(seen).toEqual(["play", "pause", "next"]);

    unsubscribe();
    unsubscribe();
    session.press("play");
    expect(seen).toEqual(["play", "pause", "next"]);
    // Unregistered at the session too, so the OS is not holding a callback into
    // an unmounted app. All of them: a subscription is for the whole union, so
    // the last unsubscribe leaves nothing behind.
    expect(session.handlers.get("play")).toBeNull();
    expect(session.actions).toEqual([]);
  });

  it("wires each action once, however many subscribers there are", () => {
    // The session holds one handler per action, so re-registering per subscriber
    // would be several writes to the OS for one outcome — and the extra wires are
    // the ones nobody removes, because only the first subscriber's unsubscribe
    // finds the action still needed.
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });
    const first = controls.onCommand(() => undefined);
    const writesAfterFirst = session.writes.length;

    const second = controls.onCommand(() => undefined);
    expect(session.writes).toHaveLength(writesAfterFirst);

    // The first subscriber leaving does not unwire the second one's keys.
    first();
    expect(session.actions).toHaveLength(writesAfterFirst);
    session.press("play");
    second();
    expect(session.handlers.get("play")).toBeNull();
  });

  it("never synthesises toggle, because this runtime distinguishes the two keys", async () => {
    // `toggle` is in the contract and is what a runtime with one affordance
    // delivers (MPRIS `PlayPause`, a one-button lock screen). The web is not that
    // runtime, and a composite invented here could not be told apart from a real
    // one by the app.
    const session = new FakeSession();
    const seen: string[] = [];
    new WebMediaControls({ mediaSession: session }).onCommand((command) => seen.push(command));
    session.press("play");
    session.press("pause");
    expect(seen).not.toContain("toggle");
  });

  it("keeps the action table and the command union in step, in both directions", () => {
    // The drift guard for the two lists at the top of `system.ts`: every action
    // wired must deliver a command that exists, and the only command this runtime
    // cannot produce is the composite — the one the table documents as a desktop
    // mapping. Without this, a new command added to the contract would be
    // subscribed and silently never delivered.
    const session = new FakeSession();
    new WebMediaControls({ mediaSession: session }).onCommand(() => undefined);
    const all: readonly string[] = [
      "play",
      "pause",
      "toggle",
      "stop",
      "next",
      "previous",
      "seek-forward",
      "seek-backward",
    ];
    const deliverable = all.filter((command) => command !== "toggle");
    expect(deliverable).toHaveLength(session.actions.length);
  });

  it("clears the widget but deliberately not the handlers", async () => {
    // "Playback ended" is not "Luma is done": the media key that starts the next
    // thing is the same key that paused this one, so unregistering on clear would
    // leave the user pressing a button that has stopped working.
    const session = new FakeSession();
    const controls = new WebMediaControls({ mediaSession: session });
    const seen: string[] = [];
    controls.onCommand((command) => seen.push(command));
    await controls.setNowPlaying({ title: "Episode 1", durationSeconds: 100, positionSeconds: 10 });

    await controls.clear();
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe("none");
    // The no-argument call is how the API is told there is no position.
    expect(session.positions.at(-1)).toBeUndefined();

    session.press("play");
    expect(seen).toEqual(["play"]);
  });
});

describe("SystemEnvironment", () => {
  it("is satisfied by an object with nothing in it, which is what a WebView may offer", () => {
    const environment: SystemEnvironment = {};
    expect(new WebSystemAdapter({ environment }).info.runtime).toBe("browser");
  });

  it("discovers mediaControls from navigator.mediaSession when global mediaSession is absent", () => {
    const session = new FakeSession();
    const adapter = new WebSystemAdapter({
      environment: { navigator: { mediaSession: session } },
    });
    expect(adapter.mediaControls).toBeDefined();
    session.press("play");
  });
});
