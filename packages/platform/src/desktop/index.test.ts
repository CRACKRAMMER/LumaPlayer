/**
 * What `createDesktopPlatformAdapter` has to get right, in this order of
 * importance:
 *
 *  1. **The capability record is complete before the first render.** It is
 *     synchronous by contract because the UI branches on it while rendering —
 *     so the two facts only the shell knows (`probeEngine`, and whether storage
 *     survives a reload) are read *during construction*, and a "Convert" button
 *     never appears on a machine that could not have run it.
 *  2. **A missing IndexedDB is a working app, not a crash.** A WebView with
 *     storage blocked would otherwise throw before the first frame; the
 *     fallback starts, reports `persistentStorage: false`, and lets the UI warn.
 *  3. **`diagnostics()` carries no path.** § 88 forbids a local media path
 *     reaching anything outside the app, and a diagnostics panel is the thing a
 *     user copies into a bug report — so the record is the place that rule is
 *     easiest to break and hardest to notice.
 *
 * ## What is not exercised, and what is therefore not asserted
 *
 * Nothing here runs against a real Tauri shell. Every command is answered by a
 * script, which is what makes this test possible and also its limit: a wrong
 * *command name* would pass here and fail at runtime, because nothing checks
 * that `platform_info` is a real `#[tauri::command]`. That check is
 * `src-tauri/src/lib.rs`'s `invoke_handler` list, and the two are kept in step
 * by reading rather than by a test — a gap worth naming, and one a
 * cross-language schema test would close.
 */

import { describe, expect, it } from "vitest";
import { createDesktopPlatformAdapter } from "./index";
import { answer, fail, FakeShell, type Step } from "./testing/bridge";

/** A shell that can build an adapter, with the two construction reads answered. */
function shellFor(
  options: {
    readonly os?: string;
    readonly arch?: string;
    readonly probeEngine?: string;
    readonly available?: readonly string[];
    /** A script for `media_tool_versions`. Defaults to "nothing to report". */
    readonly versions?: readonly Step[];
  } = {},
): FakeShell {
  const shell = new FakeShell()
    .answersWith("platform_info", {
      os: options.os ?? "linux",
      arch: options.arch ?? "x86_64",
      family: "unix",
    })
    .answersWith("media_tools", {
      probeEngine: options.probeEngine ?? "ffprobe",
      available: options.available ?? ["ffprobe", "ffmpeg", "thumbnail"],
    });

  return shell.scripts("media_tool_versions", options.versions ?? [answer({})]);
}

/**
 * An adapter over a scripted shell.
 *
 * `hasIndexedDb` is a constructor option precisely so this test does not have to
 * delete a global to exercise the fallback — and `false` is the default here
 * because the memory repository is the one that needs no cleanup between tests,
 * while the cases that specifically want the real store ask for it.
 *
 * Both halves of the shell are passed, and that is not incidental: leaving
 * `listen` out falls back to the real `@tauri-apps/api/event`, which has no
 * runtime in a jsdom process. The subscription then fails with a `TypeError`
 * that the adapter correctly reports and swallows, so the *test* would fail on a
 * missing listener a long way from the cause — which is what it did.
 */
async function adapterOn(shell: FakeShell, hasIndexedDb = false) {
  return createDesktopPlatformAdapter({ ...shell.transport(), hasIndexedDb });
}

describe("composition", () => {
  it("completes the capability record from the shell during construction", async () => {
    const shell = shellFor({ probeEngine: "ffprobe" });
    const adapter = await adapterOn(shell, true);

    // Every field is a fact by the time this resolves — which is the whole
    // reason the factory is asynchronous.
    expect(adapter.kind).toBe("desktop");
    expect(adapter.capabilities.probeEngine).toBe("ffprobe");
    expect(adapter.capabilities.persistentStorage).toBe(true);
    expect(shell.callsTo("platform_info")).toHaveLength(1);
    expect(shell.callsTo("media_tools")).toHaveLength(1);
    adapter.dispose();
  });

  it("asks the construction questions before it waits on any of them", async () => {
    const shell = shellFor();
    // A log of asks *and* answers, in one order. An adapter that awaited each
    // question before asking the next produces ask/answer/ask/answer; one that
    // starts all three first produces ask/ask/ask. Asserting on the first three
    // entries distinguishes them without a barrier — a barrier would make the
    // sequential case hang, and a hang is a worse failure than a diff.
    const log: string[] = [];
    const { invoke, listen } = shell.transport();

    const adapter = await createDesktopPlatformAdapter({
      hasIndexedDb: false,
      listen,
      invoke: async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
        log.push(`ask ${command}`);
        const result = await invoke<T>(command, args);
        log.push(`answer ${command}`);
        return result;
      },
    });

    // Two IPC round trips on a cold start and the app is blocked on this promise
    // before its first frame, so both are started before either is awaited.
    // (`openStorage` is the third member of the `Promise.all` and asks nothing;
    // `media_tool_versions` costs two process spawns and is deliberately *not*
    // asked here — see the diagnostics tests.)
    expect(log.slice(0, 2)).toEqual(["ask platform_info", "ask media_tools"]);
    expect(shell.callsTo("media_tool_versions")).toHaveLength(0);
    adapter.dispose();
  });

  it("hands back every contract, not a subset", async () => {
    const adapter = await adapterOn(shellFor());

    expect(adapter.dialogs).toBeDefined();
    expect(adapter.dragDrop).toBeDefined();
    expect(adapter.system).toBeDefined();
    expect(adapter.mediaTools).toBeDefined();
    expect(adapter.storage).toBeDefined();
    expect(adapter.scanning.enumerator).toBeDefined();
    expect(adapter.scanning.prober).toBeDefined();
    adapter.dispose();
  });

  it("reports the OS the shell named, not the one this process runs on", async () => {
    // The distinction matters on a cross-compiled build and in every test: the
    // record has to come from Rust, because a WebView's user agent is a string
    // the platform lies about.
    const adapter = await adapterOn(shellFor({ os: "macos", arch: "aarch64" }));

    expect(adapter.system.info).toMatchObject({ os: "macos", arch: "aarch64", runtime: "tauri" });
    adapter.dispose();
  });
});

describe("storage", () => {
  it("uses the real repository when IndexedDB exists", async () => {
    const adapter = await adapterOn(shellFor(), true);

    // `indexeddb` and not `sqlite`: `adapter.ts`'s fifth obligation asks for a
    // database in Rust and that layer does not exist, so the honest thing is to
    // report what *is* there. A `sqlite` label on an IndexedDB store is a lie a
    // bug report repeats.
    expect(adapter.storage.kind).toBe("indexeddb");
    expect(adapter.capabilities.persistentStorage).toBe(true);
    adapter.dispose();
  });

  it("falls back rather than failing to start", async () => {
    const shell = shellFor();
    const adapter = await adapterOn(shell, false);

    expect(adapter.storage.kind).toBe("memory");
    // The capability the UI is supposed to read before it offers to add a
    // folder. A library that silently evaporated on restart is worse than one
    // the UI warned about.
    expect(adapter.capabilities.persistentStorage).toBe(false);
    adapter.dispose();
  });
});

describe("diagnostics", () => {
  it("carries what this machine is, and reads the versions when asked", async () => {
    const shell = shellFor();
    shell.answersWith("media_tool_versions", { ffprobe: "9.0.1", ffmpeg: "9.0.1" });
    const adapter = await adapterOn(shell);

    const diagnostics = await adapter.diagnostics();

    expect(diagnostics.platform).toBe("desktop");
    expect(diagnostics.info).toMatchObject({ os: "linux", arch: "x86_64", runtime: "tauri" });
    expect(diagnostics.toolVersions).toEqual({ ffprobe: "9.0.1", ffmpeg: "9.0.1" });
    // Two process spawns, which is why this is not read at construction: a
    // version string is worth it to a bug report and not to a first frame.
    expect(shell.callsTo("media_tool_versions")).toHaveLength(1);
    adapter.dispose();
  });

  it("degrades to an empty versions record rather than failing", async () => {
    const shell = shellFor({ versions: [{ fail: new Error("ffmpeg is not installed") }] });
    const adapter = await adapterOn(shell);

    // A panel that will not open because a version string could not be read is
    // worse than one that says "not reported" — and a missing ffmpeg is the
    // ordinary case this has to survive.
    await expect(adapter.diagnostics()).resolves.toMatchObject({ toolVersions: {} });
    adapter.dispose();
  });

  it("names no path anywhere in the record", async () => {
    const shell = shellFor();
    shell.answersWith("media_tool_versions", { ffprobe: "9.0.1" });
    const adapter = await adapterOn(shell);

    const serialised = JSON.stringify(await adapter.diagnostics());

    // § 88: a local media path must never leave the app, and a diagnostics panel
    // is the thing a user pastes into a bug report. The record is structural
    // (`PlatformDiagnostics` has no field for a path), so this asserts the
    // property rather than any particular field — a future addition that
    // carried one would fail here.
    expect(serialised).not.toMatch(/\/(home|mnt|media|Users|Volumes)\//);
    expect(serialised).not.toMatch(/[A-Za-z]:\\/);
    adapter.dispose();
  });
});

describe("dispose", () => {
  it("is idempotent", async () => {
    const adapter = await adapterOn(shellFor());

    adapter.dispose();
    // A React strict-mode effect runs its cleanup twice on every mount, and the
    // second call must not throw or close someone else's connection.
    expect(() => {
      adapter.dispose();
    }).not.toThrow();
  });

  it("detaches the drop subscription", async () => {
    const shell = shellFor();
    const adapter = await adapterOn(shell);

    const received: unknown[] = [];
    adapter.dragDrop.subscribe((payload) => received.push(payload));
    await shell.settle();
    expect(shell.listenerCount("luma://opened")).toBe(1);

    adapter.dispose();
    await shell.settle();

    expect(shell.listenerCount("luma://opened")).toBe(0);
    shell.emit("luma://opened", [{ id: "file:a", path: "/mnt/a.mkv", name: "a.mkv", size: 1 }]);
    await shell.settle();
    expect(received).toEqual([]);
  });
});

describe("the media list", () => {
  it("comes from media-core rather than a second table written here", async () => {
    const shell = shellFor();
    const adapter = await adapterOn(shell);

    // Triggers the picker's argument record without opening a dialog: the
    // command is scripted to answer "cancelled", and what is asserted is what
    // was *asked*.
    shell.answersWith("pick_and_open_files", []);
    await adapter.dialogs.openFiles();

    const filters = shell.lastRequest("pick_and_open_files")["filters"] as Array<{
      description: string;
      extensions: string[];
    }>;
    const extensions = filters.flatMap((filter) => filter.extensions);

    // The authoritative list is `@luma/media-core`'s, shared with the web build.
    // A copy in the adapter is how a format gets added to the parser and
    // forgotten in the picker.
    expect(extensions).toContain("mkv");
    expect(extensions).toContain("mp4");
    expect(extensions).toContain("flac");

    adapter.dispose();
  });
});

describe("desktop grants", () => {
  it("only accepts a matching selection when asking for access again", async () => {
    const shell = shellFor().scripts("pick_and_grant_folder", [
      answer({ path: "/video-other" }),
      answer(null),
      answer({ path: "/video" }),
    ]);
    const adapter = await adapterOn(shell);
    const folders = adapter.localFolders!;
    expect(await folders.requestAccess("/video/clip.mp4")).toBe(false);
    expect(await folders.requestAccess("/video/clip.mp4")).toBe(false);
    expect(await folders.requestAccess("/video/clip.mp4")).toBe(true);
    await adapter.dispose();
  });

  it("does not claim success on failed save, revoke, clear or read", async () => {
    const failure = fail(new Error("storage unavailable"));
    const shell = shellFor().scripts("granted_state", [
      answer({ persistGrants: true, folders: [], files: [] }), failure,
    ]).scripts("set_persist_grants", [failure])
      .scripts("revoke_granted_folder", [failure])
      .scripts("clear_persisted_grants", [failure]);
    const adapter = await adapterOn(shell);
    const folders = adapter.localFolders!;
    expect(await folders.persistEnabled!()).toBe(true);
    await expect(folders.setPersistEnabled!(false)).rejects.toBeDefined();
    expect(folders.persistsHandles).toBe(true);
    await expect(folders.forget("/video")).rejects.toBeDefined();
    await expect(folders.clearAll!()).rejects.toBeDefined();
    expect(await folders.accessState("/video")).toBe("prompt");
    await adapter.dispose();
  });
});
