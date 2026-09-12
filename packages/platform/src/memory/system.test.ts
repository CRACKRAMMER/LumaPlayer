/**
 * The memory backend's system integration.
 *
 * This fake is deliberately *not* all-`false` (the web backend is), because its
 * job is to make the code paths behind `capabilities.revealInFolder`,
 * `mediaControls` and `singleInstance` reachable at all — so what is asserted
 * here is mostly that it is honest about *which* it implements:
 *
 *  - a capability the record reports as `false` makes its method *throw*, not
 *    quietly do nothing, so a UI that ignores the record is caught in a test;
 *  - the two methods that hand a string to an operating system run the same
 *    guards the desktop will run, so a test can prove `javascript:` and a
 *    relative path are refused today, with no Rust backend in existence;
 *  - `resolveUserPath` is the only implemented `~` expansion in the repo, which
 *    is the seam `library-core` deliberately refuses to fill.
 */

import { describe, expect, it } from "vitest";
import { isSecurityRefusal } from "../security/refusal";
import {
  UnsupportedOperationError,
  type LaunchLocation,
  type MediaControlCommand,
} from "../contracts/system";
import { MEMORY_CAPABILITIES, MemorySystemAdapter } from "./system";

describe("capabilities", () => {
  it("reports what it implements, and leaves off what it cannot simulate", async () => {
    const system = new MemorySystemAdapter();
    // Honest omissions: these scripted dialogs are not the operating system's,
    // and nothing here proxies a fetch.
    expect(MEMORY_CAPABILITIES.nativeDialogs).toBe(false);
    expect(MEMORY_CAPABILITIES.proxiedNetwork).toBe(false);
    // And the things it does implement, which is what makes the showcase and
    // other packages' tests able to reach those screens at all.
    expect(MEMORY_CAPABILITIES.revealInFolder).toBe(true);
    expect(MEMORY_CAPABILITIES.mediaControls).toBe(true);
    expect(MEMORY_CAPABILITIES.singleInstance).toBe(true);
    expect(system.info.runtime).toBe("memory");
    // `openExternal` has no capability of its own: every platform can open a
    // link, so there is nothing to switch off.
    await expect(system.openExternal("https://example.com/x")).resolves.toBeUndefined();
    expect(system.openedLinks).toEqual(["https://example.com/x"]);
  });

  it("throws where the record says the capability is off", async () => {
    // The discipline `contracts/system.ts` describes: reaching a method whose
    // capability is `false` means a UI ignored the record, and a silent no-op
    // would read as a frozen button.
    const system = new MemorySystemAdapter({ capabilities: { revealInFolder: false } });
    await expect(system.revealInFolder("/home/luma/a.mkv")).rejects.toBeInstanceOf(
      UnsupportedOperationError,
    );
    // And the other half of the same record: what is still on keeps working.
    await expect(system.openExternal("https://example.com/x")).resolves.toBeUndefined();
  });

  it("reports no media controls at all when the record says there is no session", () => {
    // `undefined`, not a stub that swallows commands: the contract's field is
    // optional precisely so a caller can tell there is nothing to publish to.
    expect(new MemorySystemAdapter({ capabilities: { mediaControls: false } }).mediaControls).toBeUndefined();
    expect(new MemorySystemAdapter().mediaControls).toBeDefined();
  });
});

describe("revealInFolder", () => {
  it("records an absolute path, after the guard the desktop will use", async () => {
    const system = new MemorySystemAdapter();
    await system.revealInFolder("  /home/luma/Videos/a.mkv  ");
    expect(system.revealedPaths).toEqual(["/home/luma/Videos/a.mkv"]);
  });

  it("refuses a URL, which is how reveal-in-folder becomes open-a-webpage", async () => {
    // The threat model the guard carries: the string goes to a shell that will
    // open whatever it is given. `javascript:` and `file:` are the two that
    // matter most.
    const system = new MemorySystemAdapter();
    for (const [location, reason] of [
      ["https://evil.example/x", "scheme"],
      ["javascript:alert(1)", "scheme"],
      ["file:///home/luma/a.mkv", "scheme"],
    ] as const) {
      let failure: unknown;
      try {
        await system.revealInFolder(location);
      } catch (error) {
        failure = error;
      }
      expect(isSecurityRefusal(failure)).toBe(true);
      if (!isSecurityRefusal(failure)) throw failure;
      expect(failure.reason).toBe(reason);
    }
    // Nothing reached the record, so nothing would have reached the OS.
    expect(system.revealedPaths).toEqual([]);
  });

  it("refuses a relative path, which would resolve against the app's own directory", async () => {
    const system = new MemorySystemAdapter();
    await expect(system.revealInFolder("Videos/a.mkv")).rejects.toMatchObject({ reason: "relative" });
    await expect(system.revealInFolder("   ")).rejects.toMatchObject({ reason: "malformed" });
  });
});

describe("openExternal", () => {
  it("records the href after validation, not the string it was given", async () => {
    const system = new MemorySystemAdapter();
    await system.openExternal("  https://example.com/watch?v=1  ");
    expect(system.openedLinks).toEqual(["https://example.com/watch?v=1"]);
  });

  it("refuses javascript: and a relative link", async () => {
    const system = new MemorySystemAdapter();
    await expect(system.openExternal("javascript:alert(1)")).rejects.toMatchObject({ reason: "scheme" });
    await expect(system.openExternal("/settings")).rejects.toMatchObject({ reason: "relative" });
    expect(system.openedLinks).toEqual([]);
  });
});

describe("notify", () => {
  it("records a notification and reports that it was shown", async () => {
    const system = new MemorySystemAdapter();
    await expect(system.notify({ title: "Episode 1", body: "Now playing", kind: "info" })).resolves.toBe(true);
    expect(system.notifications).toEqual([{ title: "Episode 1", body: "Now playing", kind: "info" }]);
  });

  it("resolves false, rather than throwing, when nothing will be shown", async () => {
    // Two reasons, one answer: the platform has no notification service, or the
    // user refused. The contract makes `notify` total so a caller can fire and
    // forget, and a screen that reacts to `false` is a screen worth testing.
    const denied = new MemorySystemAdapter();
    denied.notificationsAllowed = false;
    await expect(denied.notify({ title: "x" })).resolves.toBe(false);
    expect(denied.notifications).toEqual([]);

    const unsupported = new MemorySystemAdapter({ capabilities: { notifications: false } });
    await expect(unsupported.notify({ title: "x" })).resolves.toBe(false);
    // Toggling back is allowed, which is what makes it a runtime state rather
    // than a construction-time setting.
    denied.notificationsAllowed = true;
    await expect(denied.notify({ title: "x" })).resolves.toBe(true);
  });
});

describe("paths", () => {
  it("answers the home and temp directories it was configured with", async () => {
    const system = new MemorySystemAdapter({ home: "/home/ana", temp: "/var/tmp/luma" });
    await expect(system.paths.homeDirectory()).resolves.toBe("/home/ana");
    await expect(system.paths.tempDirectory()).resolves.toBe("/var/tmp/luma");
  });

  it("expands ~ against the home directory, which is the seam library-core refuses", async () => {
    // `library-core`'s canonicalisation deliberately does not expand `~`: the
    // home directory is a fact about this machine and this account, so expanding
    // it inside the library would resolve a synced playlist's `~/Videos` into
    // whoever opened it. This is the only implemented expansion.
    const system = new MemorySystemAdapter({ home: "/home/ana" });
    await expect(system.paths.resolveUserPath("~")).resolves.toBe("/home/ana");
    await expect(system.paths.resolveUserPath("~/Videos/a.mkv")).resolves.toBe("/home/ana/Videos/a.mkv");
    await expect(system.paths.resolveUserPath("~/")).resolves.toBe("/home/ana");
  });

  it("refuses ~someone-else rather than inventing their home", async () => {
    // A guess here becomes an item's identity, and identity is what the library
    // deduplicates on. "I cannot resolve this" is recoverable; a wrong path is
    // not.
    const system = new MemorySystemAdapter({ home: "/home/ana" });
    await expect(system.paths.resolveUserPath("~bob/Videos")).resolves.toBeUndefined();
  });

  it("refuses a URL, because a URL is not a path", async () => {
    const system = new MemorySystemAdapter();
    await expect(system.paths.resolveUserPath("https://example.com/a.mkv")).resolves.toBeUndefined();
    await expect(system.paths.resolveUserPath("file:///home/ana/a.mkv")).resolves.toBeUndefined();
    await expect(system.paths.resolveUserPath("   ")).resolves.toBeUndefined();
  });

  it("passes an absolute path through unchanged, Windows shape included", async () => {
    // Unchanged on purpose: canonicalisation is `library-core`'s, and answering
    // it here as well is how two answers to "what is this file" start
    // disagreeing.
    const system = new MemorySystemAdapter();
    await expect(system.paths.resolveUserPath("/home/ana/a.mkv")).resolves.toBe("/home/ana/a.mkv");
    await expect(system.paths.resolveUserPath("C:\\Users\\ana\\a.mkv")).resolves.toBe("C:\\Users\\ana\\a.mkv");
  });

  it("resolves a relative path only where there is a working directory", async () => {
    // The desktop's "ask the OS where we are" behaviour, and its absence: with
    // nowhere to resolve against, refusing is the answer the contract asks for.
    const without = new MemorySystemAdapter();
    await expect(without.paths.resolveUserPath("Videos/a.mkv")).resolves.toBeUndefined();

    const withDirectory = new MemorySystemAdapter({ workingDirectory: "/workspace/luma" });
    await expect(withDirectory.paths.resolveUserPath("Videos/a.mkv")).resolves.toBe(
      "/workspace/luma/Videos/a.mkv",
    );
    // A leading separator does not make it relative: `/Videos/a.mkv` is already
    // absolute, so the working directory has nothing to say about it.
    await expect(withDirectory.paths.resolveUserPath("/Videos/a.mkv")).resolves.toBe("/Videos/a.mkv");

    // The one collapse that can happen: a base with a trailing separator. Without
    // it, `~/Videos` against a home of `/home/ana/` would produce a doubled
    // separator, which `library-core` canonicalises into a *different* location
    // than the one the caller meant.
    const slidingHome = new MemorySystemAdapter({ home: "/home/ana/" });
    await expect(slidingHome.paths.resolveUserPath("~/Videos/a.mkv")).resolves.toBe(
      "/home/ana/Videos/a.mkv",
    );
    await expect(slidingHome.paths.homeDirectory()).resolves.toBe("/home/ana/");
  });
});

describe("media controls", () => {
  it("records what the OS would be told, and can be driven like the OS", async () => {
    const controls = new MemorySystemAdapter().mediaControls;
    if (controls === undefined) throw new Error("the default record has media controls");

    const seen: MediaControlCommand[] = [];
    const unsubscribe = controls.onCommand((command) => seen.push(command));

    await controls.setNowPlaying({ title: "Episode 1", album: "Season 1" });
    await controls.setPlaybackState("playing");
    expect(controls.nowPlaying).toMatchObject({ title: "Episode 1" });
    expect(controls.playbackState).toBe("playing");

    controls.press("next");
    controls.press("toggle");
    expect(seen).toEqual(["next", "toggle"]);
    expect(controls.subscriberCount).toBe(1);

    await controls.clear();
    expect(controls.nowPlaying).toBeUndefined();
    expect(controls.playbackState).toBe("stopped");
    expect(controls.cleared).toBe(true);

    unsubscribe();
    unsubscribe();
    expect(controls.subscriberCount).toBe(0);
    controls.press("play");
    expect(seen).toEqual(["next", "toggle"]);
  });
});

describe("window", () => {
  it("keeps the state, and refuses to set it when the capability is off", async () => {
    const window = new MemorySystemAdapter().window;
    await expect(window.isAlwaysOnTop()).resolves.toBe(false);
    await window.setAlwaysOnTop(true);
    await expect(window.isAlwaysOnTop()).resolves.toBe(true);

    // The asymmetry the web adapter explains: the query answers `false`
    // truthfully, while the setter throws rather than being a control with no
    // effect.
    const unsupported = new MemorySystemAdapter({ capabilities: { alwaysOnTop: false } }).window;
    await expect(unsupported.isAlwaysOnTop()).resolves.toBe(false);
    await expect(unsupported.setAlwaysOnTop(true)).rejects.toBeInstanceOf(UnsupportedOperationError);
  });
});

describe("launch", () => {
  it("reports the locations it was started with", async () => {
    const locations: readonly LaunchLocation[] = [
      { kind: "path", location: "/home/ana/a.mkv" },
      { kind: "url", location: "https://example.com/b.mkv" },
    ];
    await expect(new MemorySystemAdapter({ initialLocations: locations }).launch.initialLocations()).resolves.toEqual(
      locations,
    );
  });

  it("delivers a second launch to subscribers, and only where single-instance exists", () => {
    const single = new MemorySystemAdapter();
    const seen: Array<readonly LaunchLocation[]> = [];
    const unsubscribe = single.launch.subscribe((delivered) => seen.push(delivered));

    single.launch.deliver([{ kind: "path", location: "/home/ana/b.mkv" }]);
    expect(seen).toHaveLength(1);
    unsubscribe();
    single.launch.deliver([{ kind: "path", location: "/home/ana/c.mkv" }]);
    expect(seen).toHaveLength(1);

    // A platform without single-instance routing: subscribing is still legal —
    // a caller that subscribes unconditionally is doing the right thing — but
    // nothing is ever delivered, rather than a delivery being pretended.
    const multi = new MemorySystemAdapter({ capabilities: { singleInstance: false } });
    const ignored: unknown[] = [];
    multi.launch.subscribe((delivered) => ignored.push(delivered));
    multi.launch.deliver([{ kind: "path", location: "/home/ana/d.mkv" }]);
    expect(ignored).toEqual([]);
  });

  it("reports no launch locations where launch arguments are not a capability", async () => {
    // A browser tab is not started by double-clicking a file, and neither is a
    // fake configured that way.
    const system = new MemorySystemAdapter({
      capabilities: { launchArguments: false },
      initialLocations: [{ kind: "path", location: "/home/ana/a.mkv" }],
    });
    await expect(system.launch.initialLocations()).resolves.toEqual([]);
  });
});
