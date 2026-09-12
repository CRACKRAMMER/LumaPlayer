/**
 * `createMemoryPlatformAdapter` — the composition other packages will use.
 *
 * Two things are asserted here that no single part can show:
 *
 *  - **One tree, one capability record.** The tree handed in is the tree the
 *    enumerator walks; the `capabilities` handed in are the ones the adapter
 *    *reports* to the app, the ones `diagnostics` prints, and the ones the system
 *    enforces. A fake whose system used a different record would let a UI that
 *    ignores `capabilities` pass its tests — which is precisely the bug the fake
 *    exists to catch.
 *  - **`dispose` releases what it owns and nothing else.** It detaches drop
 *    subscribers; it deliberately does not clear the tree, because the fixture
 *    outlives the adapter that walked it.
 */

import { describe, expect, it } from "vitest";
import { filePathSource } from "@luma/media-core";
import { MemoryLibraryRepository, librarySourceFromLocation, type LibrarySource } from "@luma/library-core";
import type { DropPayload } from "../contracts/drag-drop";
import type { PickedFile } from "../contracts/dialogs";
import { UnsupportedOperationError } from "../contracts/system";
import { createMemoryPlatformAdapter } from "./index";
import { MemoryFileTree } from "./library";
import { MemoryDragDropAdapter, dropPayload } from "./drag-drop";
import { MemoryLaunch, MemoryMediaControls } from "./system";
import { createMemoryStorage } from "./storage";
import { videoFixture } from "./scan";

function media(name: string): PickedFile {
  return { source: filePathSource(`/home/luma/Videos/${name}`, { origin: "drop" }), name };
}

/**
 * Narrow a contract field to the fake behind it.
 *
 * The adapter's fields are typed as the *contracts*, which is what a caller sees
 * and all a caller may rely on. The driving methods — `drop`, `press`, `deliver`
 * — are the fake's own, so a test that wants to play the operating system has to
 * ask for them. `instanceof` rather than a cast, so this doubles as an assertion
 * that the composition handed back the memory implementation and not some other
 * object satisfying the same interface.
 */
function asMemory<T>(value: unknown, expected: new (...args: never[]) => T, what: string): T {
  if (!(value instanceof expected)) throw new Error(`the adapter's ${what} is not the memory one`);
  return value;
}

/**
 * A library source through `library-core`'s own constructor.
 *
 * A hand-written literal would let this test probe a source the domain could
 * never have produced — the identity fields are the domain's business, and the
 * fake's job is to be probed with what a scan really hands it.
 */
function librarySource(location: string): LibrarySource {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`not a library source: ${location}`);
  return source;
}

describe("composition", () => {
  it("reports itself as the memory platform, with every part present", () => {
    const adapter = createMemoryPlatformAdapter();
    expect(adapter.kind).toBe("memory");
    expect(adapter.capabilities.directoryScanning).toBe(true);
    expect(adapter.storage.kind).toBe("memory");
    expect(adapter.system.info.runtime).toBe("memory");
    expect(adapter.scanning.enumerator).toBeDefined();
    expect(adapter.scanning.prober).toBeDefined();
    // The same honest answer the browser gives about ffmpeg, for a different
    // reason: nothing here spawns a process either.
    expect(adapter.mediaTools.available).toEqual([]);
    expect(adapter.mediaTools.probeEngine).toBe("browser");
  });

  it("walks the tree it was handed, and probes through the fixtures it was handed", async () => {
    // The wiring between the options and the two ports. Each is tested where it
    // lives; what matters here is that the adapter hands the *same* tree to both,
    // so a fixture is addressable by the location the walk reported.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Episode 2.mkv", { size: 4096, modifiedAt: 1000 });
    const adapter = createMemoryPlatformAdapter({
      tree,
      prober: { fixtures: { "/videos/Episode 1.mkv": { ffprobe: videoFixture({ durationSeconds: 7 }) } } },
    });

    const found: string[] = [];
    for await (const entry of adapter.scanning.enumerator.walk("/videos", {
      signal: new AbortController().signal,
      caseInsensitive: false,
    })) {
      found.push(entry.location);
    }
    expect(found).toEqual(["/videos/Episode 1.mkv", "/videos/Episode 2.mkv"]);

    const probed = await adapter.scanning.prober.probe(librarySource("/videos/Episode 1.mkv"), {
      signal: new AbortController().signal,
    });
    expect(probed.info.file.duration).toBe(7);
    // The second file fell back to a partial result, because the fixture table is
    // per-location and this test wrote one entry.
    const fellBack = await adapter.scanning.prober.probe(librarySource("/videos/Episode 2.mkv"), {
      signal: new AbortController().signal,
    });
    expect(fellBack.info.partial).toBe(true);
  });

  it("reports the merged capability record everywhere, and enforces it", async () => {
    // Three places read a capability — `adapter.capabilities`, `diagnostics()`,
    // and the system's own guards — and all three have to be the same record or a
    // UI that ignores it passes its tests.
    const adapter = createMemoryPlatformAdapter({ capabilities: { revealInFolder: false } });
    expect(adapter.capabilities.revealInFolder).toBe(false);
    await expect(adapter.diagnostics()).resolves.toMatchObject({
      capabilities: { revealInFolder: false },
    });
    await expect(adapter.system.revealInFolder("/home/luma/a.mkv")).rejects.toBeInstanceOf(
      UnsupportedOperationError,
    );
  });

  it("wraps a populated repository when one is handed in", async () => {
    const storage = createMemoryStorage({ repository: new MemoryLibraryRepository() });
    const adapter = createMemoryPlatformAdapter({ storage });
    expect(adapter.storage).toBe(storage);
    await expect(adapter.storage.repository.getItems([])).resolves.toEqual([]);
  });
});

describe("diagnostics", () => {
  it("reports the platform, the record and no estimate", async () => {
    // § 八十五: this is what a bug report carries. An in-memory store has no quota
    // to report, so the key is absent rather than zero — and nothing here holds a
    // path or a filename, which § 88 forbids leaving the device.
    const adapter = createMemoryPlatformAdapter();
    const diagnostics = await adapter.diagnostics();
    expect(diagnostics.platform).toBe("memory");
    expect(diagnostics.storage).toEqual({ kind: "memory" });
    expect(diagnostics.toolVersions).toEqual({});
    expect(JSON.stringify(diagnostics)).not.toContain("/home/");
  });
});

describe("the surface a test drives", () => {
  it("delivers a scripted drop to the app's subscribers", () => {
    const adapter = createMemoryPlatformAdapter();
    const dragDrop = asMemory(adapter.dragDrop, MemoryDragDropAdapter, "dragDrop");
    const seen: DropPayload[] = [];
    dragDrop.subscribe((payload) => seen.push(payload));

    dragDrop.drop({ target: "player", media: [media("Episode 1.mkv")] });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.target).toBe("player");
    // `dropPayload` is re-exported so a test can build one to `emit` directly —
    // the two halves of the same convenience.
    dragDrop.emit(dropPayload({ text: "https://example.com/a.mkv" }));
    expect(seen[1]?.text).toBe("https://example.com/a.mkv");
  });

  it("lets the OS drive media keys and a second launch", async () => {
    const adapter = createMemoryPlatformAdapter();
    const controls = asMemory(adapter.system.mediaControls, MemoryMediaControls, "mediaControls");
    const commands: string[] = [];
    controls.onCommand((command) => commands.push(command));
    controls.press("next");
    expect(commands).toEqual(["next"]);

    const launch = asMemory(adapter.system.launch, MemoryLaunch, "launch");
    const launches: unknown[] = [];
    launch.subscribe((locations) => launches.push(locations));
    launch.deliver([{ kind: "path", location: "/home/luma/a.mkv" }]);
    expect(launches).toHaveLength(1);
  });
});

describe("dispose", () => {
  it("detaches drop subscribers and is idempotent", () => {
    const adapter = createMemoryPlatformAdapter();
    const dragDrop = asMemory(adapter.dragDrop, MemoryDragDropAdapter, "dragDrop");
    const seen: DropPayload[] = [];
    dragDrop.subscribe((payload) => seen.push(payload));
    adapter.dispose();
    expect(() => adapter.dispose()).not.toThrow();
    dragDrop.drop();
    expect(seen).toEqual([]);
  });

  it("leaves the tree alone, because the fixture outlives the adapter", async () => {
    // The choice stated in the source: a test that disposes an adapter and then
    // asserts on the fixture it built would otherwise be asserting against an
    // empty tree. A caller that wants the tree gone calls `tree.clear()`.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    const adapter = createMemoryPlatformAdapter({ tree });
    adapter.dispose();
    expect(tree.has("/videos/Episode 1.mkv")).toBe(true);
    // And the walk still works, because the enumerator holds the tree rather than
    // the adapter.
    const found: string[] = [];
    for await (const entry of adapter.scanning.enumerator.walk("/videos", {
      signal: new AbortController().signal,
      caseInsensitive: false,
    })) {
      found.push(entry.location);
    }
    expect(found).toEqual(["/videos/Episode 1.mkv"]);
  });
});
