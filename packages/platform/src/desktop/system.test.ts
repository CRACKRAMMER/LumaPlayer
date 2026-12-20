/**
 * What the desktop `SystemContract` has to get right, in this order of
 * importance:
 *
 *  1. **The two guards that stand between a string and the operating system.**
 *     `openExternal` is the only route by which user-supplied text reaches a
 *     program the user did not write, and `revealInFolder` is the only one that
 *     reaches a file manager. Both refuse before the IPC round trip, and a
 *     refusal that is *not* raised is the whole of § 67.
 *  2. **`~` expands, and nothing else does.** `library-core` refuses to expand
 *     it — the home directory is a fact about this machine and this account —
 *     so the answer has to come from the shell. A relative path being refused
 *     rather than resolved against a meaningless CWD is a deliberate narrowing
 *     with a reason.
 *  3. **An absence is a supported answer, not a failure.** `notify` resolves
 *     `false`, `mediaControls` depends on Media Session, and `tempDirectory` is optional.
 *     Each is a value the contract defines, so the UI can branch on it rather
 *     than discovering it by catching a throw.
 *
 * ## What is not exercised, and what is therefore not asserted
 *
 * `window` and `launch.subscribe` reach `@tauri-apps/api/window` and
 * `@tauri-apps/api/event` through dynamic imports, and there is no Tauri runtime
 * in a jsdom process — so the two window methods and the *delivery* of a
 * `luma://launch` event to a subscriber are not covered here. What is covered is
 * everything up to that boundary: the subscription is attached on the first
 * subscriber, detached with the last, and a subscriber that arrives after the
 * teardown does not leave a listener behind.
 *
 * A real window's always-on-top state and a real double-clicked file are manual
 * checks. They are recorded as NOT VERIFIED in `docs/KNOWN_LIMITATIONS.md`, which is the
 * honest place for them — a green suite here says the adapter asks correctly,
 * not that the shell answers.
 */

import { describe, expect, it, vi } from "vitest";
import { DesktopSystemAdapter, desktopPlatformInfo, readPlatformInfo } from "./system";
import { FakeShell } from "./testing/bridge";
import type { PlatformInfo } from "../contracts/system";

const LINUX: PlatformInfo = { os: "linux", arch: "x86_64", runtime: "tauri" };

function systemOn(shell: FakeShell, info: PlatformInfo = LINUX): DesktopSystemAdapter {
  return new DesktopSystemAdapter({ bridge: shell.bridge(), info });
}

/** One `OpenedMedia` as Rust sends it. */
function opened(name: string, path = `/mnt/films/${name}`) {
  return { id: `file:${name}`, path, name, size: 1024 };
}

describe("openExternal", () => {
  it("hands a validated absolute http(s) URL to the shell", async () => {
    const shell = new FakeShell().answersWith("open_external", null);
    await systemOn(shell).openExternal("https://example.com/watch?v=1");

    expect(shell.lastRequest("open_external")).toEqual({
      url: "https://example.com/watch?v=1",
    });
  });

  it("refuses a `javascript:` URL without asking the shell", async () => {
    const shell = new FakeShell();
    await expect(systemOn(shell).openExternal("javascript:alert(1)")).rejects.toThrow();
    // The refusal is lexical and happens here, so the command was never called —
    // which is the difference between § 67 being enforced on this side and being
    // delegated to a layer that might one day be asked by something else.
    expect(shell.callsTo("open_external")).toHaveLength(0);
  });

  it("refuses a `file:` URL, and every other scheme", async () => {
    const shell = new FakeShell();
    const system = systemOn(shell);

    for (const url of [
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "smb://server/share",
      "mailto:someone@example.com",
    ]) {
      await expect(system.openExternal(url)).rejects.toThrow();
    }
    expect(shell.callsTo("open_external")).toHaveLength(0);
  });

  it("refuses a relative string, which is not a URL at all", async () => {
    const shell = new FakeShell();
    await expect(systemOn(shell).openExternal("example.com")).rejects.toThrow();
    expect(shell.callsTo("open_external")).toHaveLength(0);
  });
});

describe("revealInFolder", () => {
  it("reveals an absolute path", async () => {
    const shell = new FakeShell().answersWith("reveal_in_file_manager", null);
    await systemOn(shell).revealInFolder("/mnt/films/Holiday.mkv");

    expect(shell.lastRequest("reveal_in_file_manager")).toEqual({
      path: "/mnt/films/Holiday.mkv",
    });
  });

  it("refuses a URL, which is not something a file manager can show", async () => {
    const shell = new FakeShell();
    await expect(
      systemOn(shell).revealInFolder("https://example.com/a.mkv"),
    ).rejects.toThrow();
    expect(shell.callsTo("reveal_in_file_manager")).toHaveLength(0);
  });

  it("refuses a relative path rather than guessing at a base", async () => {
    const shell = new FakeShell();
    await expect(systemOn(shell).revealInFolder("Videos/a.mkv")).rejects.toThrow();
    expect(shell.callsTo("reveal_in_file_manager")).toHaveLength(0);
  });
});

describe("paths", () => {
  it("passes an absolute path through unchanged", async () => {
    const shell = new FakeShell().answersWith("home_directory", "/home/example");
    await expect(systemOn(shell).paths.resolveUserPath("/mnt/films/a.mkv")).resolves.toBe(
      "/mnt/films/a.mkv",
    );
    // Nothing to ask: an absolute path is already the answer, and a round trip
    // per playlist entry would be the cost of asking anyway.
    expect(shell.callsTo("home_directory")).toHaveLength(0);
  });

  it("expands `~` against the shell's own home directory", async () => {
    const shell = new FakeShell().answersWith("home_directory", "/home/example");
    await expect(systemOn(shell).paths.resolveUserPath("~/Videos/a.mkv")).resolves.toBe(
      "/home/example/Videos/a.mkv",
    );
  });

  it("asks the shell once, however many paths it is given", async () => {
    const shell = new FakeShell().answersWith("home_directory", "/home/example");
    const { paths } = systemOn(shell);

    for (let index = 0; index < 5; index += 1) {
      await paths.resolveUserPath(`~/Videos/${index}.mkv`);
    }

    // A synced playlist of 400 `~/...` entries would otherwise be 400 IPC round
    // trips for an answer that cannot change while the app runs.
    expect(shell.callsTo("home_directory")).toHaveLength(1);
  });

  it("refuses a relative path rather than resolving it against the CWD", async () => {
    const shell = new FakeShell().answersWith("home_directory", "/home/example");

    // Luma is launched from a desktop launcher, so the process's working
    // directory is `/` or the launcher's own — a path resolved against either
    // looks authoritative and is wrong.
    await expect(systemOn(shell).paths.resolveUserPath("Videos/a.mkv")).resolves.toBeUndefined();
    await expect(systemOn(shell).paths.resolveUserPath("")).resolves.toBeUndefined();
    await expect(systemOn(shell).paths.resolveUserPath("   ")).resolves.toBeUndefined();
  });

  it("refuses `~user/x`, which is a shell feature Luma does not offer", async () => {
    const shell = new FakeShell().answersWith("home_directory", "/home/example");
    await expect(
      systemOn(shell).paths.resolveUserPath("~someone/Videos/a.mkv"),
    ).resolves.toBeUndefined();
  });

  it("answers `undefined` when the shell cannot say where home is", async () => {
    const shell = new FakeShell().answersWith("home_directory", null);
    await expect(systemOn(shell).paths.resolveUserPath("~/Videos/a.mkv")).resolves.toBeUndefined();
  });

  it("joins with the separator the OS uses", async () => {
    const windows = new FakeShell().answersWith("home_directory", "C:\\Users\\example");
    await expect(
      systemOn(windows, { os: "windows", arch: "x86_64", runtime: "tauri" }).paths.resolveUserPath(
        "~/Videos/a.mkv",
      ),
    ).resolves.toBe("C:\\Users\\example\\Videos\\a.mkv");

    // A trailing separator on the home directory must not become a double one.
    const trailing = new FakeShell().answersWith("home_directory", "/home/example/");
    await expect(
      systemOn(trailing).paths.resolveUserPath("~/Videos/a.mkv"),
    ).resolves.toBe("/home/example/Videos/a.mkv");
  });

  it("never tells the renderer where Luma's temporary files are", async () => {
    // § 五十六's temp files live in a session directory Rust creates and sweeps.
    // A caller holding that path could name a file inside it, and every such
    // caller is one the design would then have to check. The answer is a
    // supported one — `contracts/system.ts` documents `undefined` — not a stub.
    await expect(systemOn(new FakeShell()).paths.tempDirectory()).resolves.toBeUndefined();
  });
});

describe("an absence, which is an answer", () => {
  it("resolves `false` for a notification it cannot show", async () => {
    const shell = new FakeShell();
    await expect(
      systemOn(shell).notify({ kind: "info", title: "Done", body: "The scan finished." }),
    ).resolves.toBe(false);
  });

  it("leaves media controls unavailable when the WebView lacks Media Session", () => {
    expect(systemOn(new FakeShell()).mediaControls).toBeUndefined();
  });

  it("wires desktop media keys and cleans up even if an action is rejected", () => {
    const handlers = new Map<string, (() => void) | null>();
    const mediaSession = {
      setActionHandler(action: string, handler: (() => void) | null) {
        if (action === "seekforward") throw new Error("unsupported");
        handlers.set(action, handler);
      },
    };
    vi.stubGlobal("navigator", { mediaSession });
    try {
      const system = systemOn(new FakeShell());
      const listener = vi.fn();
      const unsubscribe = system.mediaControls?.onCommand(listener);
      handlers.get("play")?.();
      expect(listener).toHaveBeenCalledWith("play");
      unsubscribe?.();
      expect(handlers.get("play")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("launch", () => {
  it("pulls the files Luma was started with, and takes them", async () => {
    const shell = new FakeShell().answersWith("take_startup_media", [
      opened("Holiday.mkv"),
      opened("Concert.flac"),
    ]);

    await expect(systemOn(shell).launch.initialLocations()).resolves.toEqual([
      { kind: "path", location: "/mnt/films/Holiday.mkv" },
      { kind: "path", location: "/mnt/films/Concert.flac" },
    ]);
    // A pull, not a push: an event emitted during Rust's `setup` reaches a
    // listener that does not exist yet, and the symptom is a player that ignores
    // the file you double-clicked.
    expect(shell.callsTo("take_startup_media")).toHaveLength(1);
  });

  it("is an empty list when Luma was launched with nothing", async () => {
    const shell = new FakeShell().answersWith("take_startup_media", []);
    await expect(systemOn(shell).launch.initialLocations()).resolves.toEqual([]);
  });

  it("does not feed dragged subtitles or media into launch handling a second time", async () => {
    const shell = new FakeShell();
    const handler = vi.fn();
    const remove = systemOn(shell).launch.subscribe(handler);
    await shell.settle();
    shell.emit("luma://opened", [opened("a.srt"), opened("movie.mp4")]);
    expect(handler).not.toHaveBeenCalled();
    shell.emit("luma://launch", [opened("movie.mp4")]);
    expect(handler).toHaveBeenCalledOnce();
    remove();
  });

  it("attaches one shell listener for many subscribers, and drops it with the last", async () => {
    const shell = new FakeShell();
    const { launch } = systemOn(shell);

    const first = launch.subscribe(() => {});
    const second = launch.subscribe(() => {});
    await shell.settle();
    expect(shell.listenerCount("luma://launch")).toBe(1);

    // One subscriber leaving is not the end of the subscription.
    first();
    await shell.settle();
    expect(shell.listenerCount("luma://launch")).toBe(1);

    second();
    await shell.settle();
    // Dropped rather than kept for the process's lifetime: an app that unmounts
    // its player would otherwise leave an IPC listener and a closure over its
    // store alive.
    expect(shell.listenerCount("luma://launch")).toBe(0);
  });

  it("reports a failure to subscribe without failing the caller's mount", async () => {
    const shell = new FakeShell().refusesListening(new Error("no event API"));
    const { launch } = systemOn(shell);

    // A shell that cannot subscribe is one where a dropped file never arrives.
    // Reported, and the app still works — a throw here would take down the
    // component that was subscribing.
    const remove = launch.subscribe(() => {});
    await shell.settle();
    expect(() => {
      remove();
    }).not.toThrow();
  });

  it("does not leave a listener behind when teardown wins the race", async () => {
    const shell = new FakeShell();
    const { launch } = systemOn(shell);

    // Subscribe and immediately unsubscribe, before `bridge.listen` has settled
    // — which is what a React strict-mode double mount does on every mount.
    const remove = launch.subscribe(() => {});
    remove();
    await shell.settle();

    // Without the generation counter this is 1: the removal function resolves
    // after the teardown and is stored on an object that already gave up.
    expect(shell.listenerCount("luma://launch")).toBe(0);
  });

  it("is a working no-op removal for a subscriber that arrives afterwards", async () => {
    const shell = new FakeShell();
    const { launch } = systemOn(shell);

    const first = launch.subscribe(() => {});
    await shell.settle();
    first();
    await shell.settle();

    // A second mount after the first tore down. The listener is re-attached
    // rather than the subscription being permanently dead.
    const second = launch.subscribe(() => {});
    await shell.settle();
    expect(shell.listenerCount("luma://launch")).toBe(1);
    second();
    await shell.settle();
    expect(shell.listenerCount("luma://launch")).toBe(0);
  });
});

describe("platform info", () => {
  it("maps Rust's OS onto the contract's union", () => {
    expect(desktopPlatformInfo({ os: "linux", arch: "x86_64", family: "unix" }).os).toBe("linux");
    expect(desktopPlatformInfo({ os: "macos", arch: "aarch64", family: "unix" }).os).toBe("macos");
    expect(
      desktopPlatformInfo({ os: "windows", arch: "x86_64", family: "windows" }).os,
    ).toBe("windows");
  });

  it("calls an unrecognised OS `unknown` rather than passing it through", () => {
    // `PlatformOs` is a closed union a UI switches on, and a string outside it
    // would type-check its way into a `never` branch that renders nothing.
    expect(desktopPlatformInfo({ os: "freebsd", arch: "x86_64", family: "unix" }).os).toBe(
      "unknown",
    );
  });

  it("reports the runtime and the architecture", () => {
    expect(desktopPlatformInfo({ os: "linux", arch: "aarch64", family: "unix" })).toEqual({
      os: "linux",
      arch: "aarch64",
      runtime: "tauri",
    });
  });

  it("carries a locale when it has one, and omits the key when not", () => {
    expect(desktopPlatformInfo({ os: "linux", arch: "x86_64", family: "unix" }, "zh-CN")).toEqual({
      os: "linux",
      arch: "x86_64",
      runtime: "tauri",
      locale: "zh-CN",
    });
    const bare = desktopPlatformInfo({ os: "linux", arch: "x86_64", family: "unix" }, "");
    expect("locale" in bare).toBe(false);
  });

  it("reads the shell rather than the user agent", async () => {
    const shell = new FakeShell().answersWith("platform_info", {
      os: "windows",
      arch: "x86_64",
      family: "windows",
    });

    // The user agent in a WebView is a string the platform lies about, and the
    // architecture is the field that makes a bug report actionable.
    await expect(readPlatformInfo(shell.bridge())).resolves.toMatchObject({
      os: "windows",
      arch: "x86_64",
      runtime: "tauri",
    });
  });
});
