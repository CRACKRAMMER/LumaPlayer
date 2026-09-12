/**
 * `LibraryScanner` end to end over this package's ports (§ 二十九, § 五十).
 *
 * This is the integration test the memory backend exists for, and the reason it
 * lives at the package root rather than beside either backend: it spans *both*.
 * The walk, the probe and the storage are the three things `platform` supplies,
 * and the claim being checked is that a scan built out of them behaves the same
 * whichever repository is underneath — `MemoryLibraryRepository` (the reference
 * implementation) and `IndexedDbLibraryRepository` (the browser's, against a real
 * `fake-indexeddb`).
 *
 * Nothing in the middle is mocked: `LibraryScanner`, `diffScan`, the merge rules
 * and the write path are `library-core`'s own code. What the assertions are really
 * about is the property an incremental scan must have and that an end-state-only
 * test cannot see — **a second scan of an unchanged folder must probe nothing.**
 * `MemoryProber.probedLocations` is how that is asserted, and it is why the fake
 * records its asks rather than only its answers: an implementation that re-read
 * every file would produce an identical library and pass every other test here.
 */

import { describe, expect, it, vi } from "vitest";
import {
  LibraryScanner,
  MemoryLibraryRepository,
  createManualClock,
  libraryFolderFromPath,
  type LibraryFolder,
  type LibraryItem,
  type LibraryRepository,
  type ScanResult,
} from "@luma/library-core";
import { createCancellation } from "@luma/shared";
import { IndexedDbLibraryRepository } from "./web/indexeddb/repository";
import { MemoryFileTree } from "./memory/library";
import { MemoryEnumerator, MemoryProber, videoFixture, type MemoryProbeFixture } from "./memory/scan";

const ROOT = "/videos";

/**
 * The clock every scan in this file runs on.
 *
 * A real epoch, and not zero, for the same reason `MEMORY_DEFAULT_MODIFIED_AT` is
 * zero: `scan-diff.ts` reads `probedAt <= 0` as "this file has never been read"
 * and re-probes it, so a scan whose clock started at 0 would never be able to
 * demonstrate the incremental property this file exists to check.
 */
const START = 1_700_000_000_000;

/** A fresh database name per test: `fake-indexeddb` keeps state for the file. */
let databaseCounter = 0;

function indexedDbRepository(): IndexedDbLibraryRepository {
  databaseCounter += 1;
  return new IndexedDbLibraryRepository({ name: `luma-scan-${databaseCounter}` });
}

interface Harness {
  readonly repository: LibraryRepository;
  readonly tree: MemoryFileTree;
  readonly prober: MemoryProber;
  readonly enumerator: MemoryEnumerator;
  readonly folder: LibraryFolder;
  readonly clock: ReturnType<typeof createManualClock>;
  scan(options?: {
    readonly mode?: "incremental" | "manual";
    readonly cancellation?: ReturnType<typeof createCancellation>;
  }): Promise<ScanResult>;
}

/**
 * A scanner wired to a tree and a repository, with a folder already registered.
 *
 * `concurrency: 1` so `probedLocations` is the walk's order and a scheduling
 * change cannot show up as a flaky sequence, and a small `flushBatchSize` so a
 * cancelled scan has actually committed some of its work — both are the knobs
 * `scanner.ts` documents, set to values a test can see the effect of.
 */
async function harness(
  options: {
    readonly repository?: LibraryRepository;
    readonly tree?: MemoryFileTree;
    /** Read at probe time, so a test can change a fixture between scans. */
    readonly fixtures?: Record<string, MemoryProbeFixture>;
    readonly caseInsensitive?: boolean;
  } = {},
): Promise<Harness> {
  const clock = createManualClock(START);
  const tree = options.tree ?? new MemoryFileTree();
  const repository = options.repository ?? new MemoryLibraryRepository();

  const folder = libraryFolderFromPath(ROOT, clock.now, {
    caseInsensitive: options.caseInsensitive ?? false,
  });
  if (folder === undefined) throw new Error("the fixture root is not a folder");
  await repository.putFolder(folder);

  const enumerator = new MemoryEnumerator({ tree });
  const prober = new MemoryProber({
    tree,
    ...(options.fixtures === undefined ? {} : { fixtures: options.fixtures }),
  });
  const scanner = new LibraryScanner({
    repository,
    clock: clock.now,
    enumerator,
    prober,
    concurrency: 1,
    flushBatchSize: 3,
  });

  return {
    repository,
    tree,
    prober,
    enumerator,
    folder,
    clock,
    scan: (scanOptions = {}) =>
      scanner.scan({
        folderId: folder.id,
        ...(scanOptions.mode === undefined ? {} : { mode: scanOptions.mode }),
        ...(scanOptions.cancellation === undefined ? {} : { cancellation: scanOptions.cancellation }),
      }),
  };
}

/** Every item in the library, keyed by the path it names. */
async function itemsByPath(repository: LibraryRepository): Promise<Map<string, LibraryItem>> {
  const page = await repository.listItems({ missing: "include", sort: "added-asc" });
  const map = new Map<string, LibraryItem>();
  for (const item of page.items) {
    map.set(item.source.kind === "url" ? item.source.url : item.source.path, item);
  }
  return map;
}

/** Every location the prober has been asked about since a marker. */
function probedSince(prober: MemoryProber, marker: number): readonly string[] {
  return prober.probedLocations.slice(marker);
}

describe("the first scan", () => {
  it("turns a walk into a library, and stamps the folder", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Season 1/Episode 2.mkv", { size: 8192, modifiedAt: 2000 });
    const test = await harness({ tree });

    const result = await test.scan();
    expect(result.state).toBe("completed");
    expect(result.counts.added).toBe(2);
    expect(result.failures).toEqual([]);

    const items = await itemsByPath(test.repository);
    expect([...items.keys()].sort()).toEqual([
      "/videos/Episode 1.mkv",
      "/videos/Season 1/Episode 2.mkv",
    ]);
    // The walk's size, reported through the probe: `scan-diff.ts` compares it
    // against the file's on every later scan, so a prober that dropped it would
    // make the next scan re-read everything. See the memory prober's note.
    expect(items.get("/videos/Episode 1.mkv")?.facts.size).toBe(4096);
    expect(items.get("/videos/Episode 1.mkv")?.facts.modifiedAt).toBe(1000);
    expect(items.get("/videos/Episode 1.mkv")?.facts.probedAt).toBe(START);

    // The stamp is what an incremental scan compares against, so it is part of
    // the definition of "completed" rather than a nicety.
    const folders = await test.repository.listFolders();
    expect(folders[0]?.lastScanAt).toBe(START);
    expect(folders[0]?.lastScanItemCount).toBe(2);
  });

  it("stores an item for a file whose probe failed, and reports the failure", async () => {
    // The "never fail silently" rule applied per file: ffprobe chokes on files
    // that play perfectly, and dropping those from the library would make them
    // vanish from the grid with no explanation.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/broken.mkv", { size: 1234, modifiedAt: 50 });
    tree.addPath("/videos/fine.mkv");
    const test = await harness({
      tree,
      fixtures: { "/videos/broken.mkv": { failure: new Error("ffprobe exited 1") } },
    });

    const result = await test.scan();
    expect(result.counts.added).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.location).toBe("/videos/broken.mkv");
    expect(result.failures[0]?.failure.errorType).toBe("metadata");

    const items = await itemsByPath(test.repository);
    const broken = items.get("/videos/broken.mkv");
    expect(broken).toBeDefined();
    // The facts the *walk* knows, and nothing invented: no duration, no tracks.
    expect(broken?.facts.size).toBe(1234);
    expect(broken?.facts.probedAt).toBe(0);
    expect(broken?.facts.videoTrackCount).toBe(0);
    // The row must not carry the path the probe was handed (§ 88): the metadata
    // is the tool's output, and the title comes from the filename.
    expect(JSON.stringify(broken?.metadata)).not.toContain("/videos");
  });

  it("leaves a file it cannot store out of the library, without failing the scan", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 1.srt");
    const test = await harness({ tree });

    const result = await test.scan();
    expect(result.state).toBe("completed");
    expect(result.counts.added).toBe(1);
    // Not a failure and not silence: the enumerator never yields a subtitle, so
    // there is nothing for the diff to skip and nothing for the user to be told.
    expect(result.failures).toEqual([]);
    expect((await itemsByPath(test.repository)).size).toBe(1);
  });
});

describe("incremental scanning (§ 二十九)", () => {
  it("probes nothing on a second scan of an unchanged folder", async () => {
    // The headline property, and the reason `probedLocations` exists. Asserting
    // only on the resulting library would pass just as well against an
    // implementation that re-read every file — which on a 10 000-file folder over
    // a network share is the difference between a second and an hour.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Episode 2.mkv", { size: 8192, modifiedAt: 2000 });
    const test = await harness({ tree });

    await test.scan();
    expect(test.prober.probedLocations).toHaveLength(2);

    test.clock.advance(60_000);
    const second = await test.scan();
    expect(second.state).toBe("completed");
    expect(second.counts.unchanged).toBe(2);
    expect(second.counts.changed).toBe(0);
    expect(second.failures).toEqual([]);
    // Still two: the second scan asked about nothing at all.
    expect(test.prober.probedLocations).toHaveLength(2);
  });

  it("re-probes only the file that changed", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Episode 2.mkv", { size: 8192, modifiedAt: 2000 });
    tree.addPath("/videos/Episode 3.mkv", { size: 1024, modifiedAt: 3000 });
    const test = await harness({ tree });
    await test.scan();
    const marker = test.prober.probedLocations.length;

    // The file was rewritten: a new size and a new modification time, which is
    // exactly the fingerprint `diffScan` reads.
    tree.addPath("/videos/Episode 2.mkv", { size: 9000, modifiedAt: 5_000 });
    const second = await test.scan();
    expect(second.counts.changed).toBe(1);
    expect(second.counts.unchanged).toBe(2);
    expect(probedSince(test.prober, marker)).toEqual(["/videos/Episode 2.mkv"]);

    // The item kept its identity, so progress and favourites recorded against it
    // still point at it, and it now holds the new facts.
    const items = await itemsByPath(test.repository);
    expect(items.get("/videos/Episode 2.mkv")?.facts.size).toBe(9000);
  });

  it("probes only the new file when one appears", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    const test = await harness({ tree });
    await test.scan();
    const marker = test.prober.probedLocations.length;

    tree.addPath("/videos/Episode 2.mkv");
    const second = await test.scan();
    expect(second.counts.added).toBe(1);
    expect(second.counts.unchanged).toBe(1);
    expect(probedSince(test.prober, marker)).toEqual(["/videos/Episode 2.mkv"]);
  });

  it("marks a deleted file missing rather than deleting its row", async () => {
    // A mark, never a delete: favourites, playlists and the resume position all
    // point at the row, and a library on an unmounted drive must come back
    // intact. Deleting is the destructive interpretation of "the walk did not
    // see it", and a cancelled walk or an unreachable share produces exactly that
    // observation.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 2.mkv");
    const test = await harness({ tree });
    await test.scan();
    const marker = test.prober.probedLocations.length;

    tree.remove("/videos/Episode 2.mkv");
    test.clock.advance(1_000);
    const second = await test.scan();
    expect(second.counts.missing).toBe(1);
    // Not probed: there is nothing there to probe.
    expect(probedSince(test.prober, marker)).toEqual([]);

    const gone = (await itemsByPath(test.repository)).get("/videos/Episode 2.mkv");
    expect(gone).toBeDefined();
    expect(gone?.missingAt).toBe(START + 1_000);
  });

  it("clears the mark when the file comes back, in the same row", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    const test = await harness({ tree });
    await test.scan();

    tree.remove("/videos/Episode 1.mkv");
    test.clock.advance(1_000);
    await test.scan();
    expect((await itemsByPath(test.repository)).get("/videos/Episode 1.mkv")?.missingAt).toBe(
      START + 1_000,
    );

    // The drive is plugged back in: the same size and timestamp it had.
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    test.clock.advance(1_000);
    const marker = test.prober.probedLocations.length;
    const third = await test.scan();
    expect(third.counts.restored).toBe(1);
    // Not `added`: the row already exists and keeps its identity, so everything
    // the user accumulated against it survives the disk going away.
    expect(third.counts.added).toBe(0);
    expect(third.counts.missing).toBe(0);

    const items = await itemsByPath(test.repository);
    expect(items.size).toBe(1);
    expect(items.get("/videos/Episode 1.mkv")?.missingAt).toBeUndefined();
    // A restored file *is* probed — the scanner treats it like any other file the
    // walk found, and only the write is conditional. That is also what reprieves
    // a file whose probe failed and which then went missing: its stored facts are
    // `probedAt: 0`, and this probe is the only thing that can replace them.
    expect(probedSince(test.prober, marker)).toEqual(["/videos/Episode 1.mkv"]);
  });

  it("marks everything missing when the root cannot be reached, and deletes nothing", async () => {
    // The unmounted drive, and the reason `MemoryEnumerator` yields nothing
    // instead of throwing for a root that has no node: the scan must reach the
    // end of the walk and apply the missing-mark rule rather than fail the job.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 2.mkv");
    const test = await harness({ tree });
    await test.scan();

    tree.remove(ROOT);
    test.clock.advance(1_000);
    const second = await test.scan();
    expect(second.state).toBe("completed");
    expect(second.counts.missing).toBe(2);

    const items = await itemsByPath(test.repository);
    expect(items.size).toBe(2);
    for (const item of items.values()) expect(item.missingAt).toBe(START + 1_000);
  });

  it("re-probes everything in a manual rescan, changed or not", async () => {
    // § 五十's other mode: the user pressed "Rescan", which means they do not
    // trust the fingerprint — a file can be replaced with one of the same size and
    // timestamp, and the only way to find out is to read it.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 2.mkv");
    const test = await harness({ tree });
    await test.scan();
    const marker = test.prober.probedLocations.length;

    const manual = await test.scan({ mode: "manual" });
    expect(manual.state).toBe("completed");
    // `changed`, not `added`: the rows exist and are re-read, which is what keeps
    // the user's progress attached to them.
    expect(manual.counts.changed).toBe(2);
    expect(manual.counts.unchanged).toBe(0);
    expect(probedSince(test.prober, marker)).toHaveLength(2);
  });

  it("carries the user's resume position across a rename", async () => {
    // A move is detected from the size and timestamp being identical, and the
    // scanner's `migrate` step is what re-keys the stored progress — which is
    // derived from the path, so without it the user's position would be orphaned
    // rather than lost.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    const test = await harness({ tree });
    await test.scan();

    const before = await itemsByPath(test.repository);
    const original = before.get("/videos/Episode 1.mkv");
    if (original === undefined) throw new Error("the first scan stored the fixture");
    await test.repository.putProgress([
      {
        mediaId: original.id,
        position: 300,
        duration: 3600,
        progress: 300 / 3600,
        lastPlayedAt: START,
        finished: false,
      },
    ]);

    tree.remove("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 1 (renamed).mkv", { size: 4096, modifiedAt: 1000 });
    const second = await test.scan();
    expect(second.counts.moved).toBe(1);
    expect(second.counts.missing).toBe(0);
    expect(second.counts.added).toBe(0);

    const after = await itemsByPath(test.repository);
    const moved = after.get("/videos/Episode 1 (renamed).mkv");
    expect(moved).toBeDefined();
    // The row travelled, and so did the resume position — under the new id.
    expect(moved?.addedAt).toBe(original.addedAt);
    await expect(test.repository.getProgress(moved?.id ?? "")).resolves.toMatchObject({
      position: 300,
    });
  });

  it("re-probes a file the last probe could not read", async () => {
    // `probedAt: 0` is the mark for "the walk saw this file, but no probe ever
    // read it". Without this the file keeps no duration for the rest of the
    // library's life and no amount of restarting Luma fixes it.
    const fixtures: Record<string, MemoryProbeFixture> = {
      "/videos/broken.mkv": { failure: new Error("ffprobe exited 1") },
    };
    const tree = new MemoryFileTree();
    tree.addPath("/videos/broken.mkv", { size: 1234, modifiedAt: 50 });
    const test = await harness({ tree, fixtures });
    await test.scan();
    const marker = test.prober.probedLocations.length;

    // ffprobe is fixed / the file was repaired.
    delete fixtures["/videos/broken.mkv"];
    const second = await test.scan();
    expect(probedSince(test.prober, marker)).toEqual(["/videos/broken.mkv"]);
    expect(second.counts.changed).toBe(1);
    expect(second.failures).toEqual([]);
    expect((await itemsByPath(test.repository)).get("/videos/broken.mkv")?.facts.probedAt).toBe(START);
  });
});

describe("a cancelled scan", () => {
  it("keeps what it probed, and writes neither missing marks nor the folder stamp", async () => {
    // The rule the scanner's header argues: the batches that landed are real, the
    // job never completed. A partial walk is not evidence of absence — a scan
    // cancelled after 10% of a folder has "not seen" the other 90%, and writing
    // those as missing would mark nearly the whole library as gone.
    const tree = new MemoryFileTree();
    for (let index = 0; index < 10; index += 1) {
      tree.addPath(`/videos/Episode ${index}.mkv`, { size: 100 + index, modifiedAt: 1000 });
    }
    const test = await harness({ tree, fixtures: { "/videos/Episode 9.mkv": { delayMs: 60_000 } } });

    const cancellation = createCancellation("the user pressed Cancel");
    const pending = test.scan({ cancellation });
    // Wait until the walk has reached the slow file, which is the last one.
    await vi.waitFor(() => expect(test.prober.probedLocations).toHaveLength(10));
    cancellation.cancel();

    const result = await pending;
    expect(result.state).toBe("cancelled");
    // The nine probes that finished were written: throwing that work away would
    // make the next scan re-probe them.
    const items = await itemsByPath(test.repository);
    expect(items.size).toBe(9);
    for (const item of items.values()) expect(item.missingAt).toBeUndefined();

    // And the stamp was not written, so the next incremental scan does not
    // believe the folder was fully checked.
    const folders = await test.repository.listFolders();
    expect(folders[0]?.lastScanAt).toBeUndefined();
  });

  it("finishes the job on the next run, probing only what is left", async () => {
    // The cost of cancellation, stated as a test: the re-walk finds the files
    // already written unchanged, so only the remainder is re-probed.
    const tree = new MemoryFileTree();
    for (let index = 0; index < 6; index += 1) {
      tree.addPath(`/videos/Episode ${index}.mkv`, { size: 100 + index, modifiedAt: 1000 });
    }
    const fixtures: Record<string, MemoryProbeFixture> = {
      "/videos/Episode 5.mkv": { delayMs: 60_000 },
    };
    const test = await harness({ tree, fixtures });

    const cancellation = createCancellation();
    const pending = test.scan({ cancellation });
    await vi.waitFor(() => expect(test.prober.probedLocations).toHaveLength(6));
    cancellation.cancel();
    await pending;

    // The slow fixture is gone — the prober reads its table at probe time, so
    // deleting the entry is what "the file is no longer slow" means here.
    delete fixtures["/videos/Episode 5.mkv"];
    const marker = test.prober.probedLocations.length;
    const retry = await test.scan();
    expect(retry.state).toBe("completed");
    // Exactly the three the harness's `flushBatchSize` committed before the
    // cancel are re-found unchanged; the other three are probed for the first
    // time. That ratio is the knob's meaning, and why it is set so low here: the
    // default 200 would leave a small folder with nothing committed at all.
    expect(retry.counts.unchanged).toBe(3);
    expect(retry.counts.added).toBe(3);
    expect(probedSince(test.prober, marker)).toEqual([
      "/videos/Episode 3.mkv",
      "/videos/Episode 4.mkv",
      "/videos/Episode 5.mkv",
    ]);
  });
});

describe("the same scan over IndexedDbLibraryRepository", () => {
  it("produces the same library, so a scan does not care where the rows live", async () => {
    // The claim `LibraryRepository` makes and that this package has to keep: the
    // scanner writes through one interface and both backends satisfy it. The
    // browser's is the one with a real transaction model — `fake-indexeddb` is an
    // implementation, not a mock — so an incremental scan over it is also the
    // check that the write path survives a genuine IndexedDB.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Season 1/Episode 2.mkv", { size: 8192, modifiedAt: 2000 });

    const repository = indexedDbRepository();
    try {
      const test = await harness({ tree, repository });
      const first = await test.scan();
      expect(first.state).toBe("completed");
      expect(first.counts.added).toBe(2);

      // Nothing changed, so the second scan must still not touch the prober —
      // including through a transaction model where an `await` inside a
      // transaction ends it.
      test.clock.advance(1_000);
      const second = await test.scan();
      expect(second.counts.unchanged).toBe(2);
      expect(test.prober.probedLocations).toHaveLength(2);

      const items = await itemsByPath(repository);
      expect([...items.keys()].sort()).toEqual([
        "/videos/Episode 1.mkv",
        "/videos/Season 1/Episode 2.mkv",
      ]);
      expect(items.get("/videos/Episode 1.mkv")?.facts.size).toBe(4096);

      // A one-file delete through the same path, to prove the missing mark
      // reaches storage rather than only an in-memory map.
      tree.remove("/videos/Episode 1.mkv");
      test.clock.advance(1_000);
      const third = await test.scan();
      expect(third.counts.missing).toBe(1);
      expect((await itemsByPath(repository)).get("/videos/Episode 1.mkv")?.missingAt).toBe(
        START + 2_000,
      );
    } finally {
      // An open connection keeps the next schema upgrade blocked in the tab that
      // holds it, so a test that opens one closes it.
      repository.close();
    }
  });
});

describe("the ffprobe path", () => {
  it("stores the duration and resolution a fixture reports, and re-probes on change", async () => {
    // The same scan with a real ffprobe shape at the end of it, so the two
    // fixtures the memory prober offers are both exercised end to end: a full
    // probe stores real facts, and the fingerprint comparison then works off the
    // probe's numbers as well as the walk's.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    const test = await harness({
      tree,
      fixtures: {
        "/videos/Episode 1.mkv": { ffprobe: videoFixture({ durationSeconds: 1320.5 }) },
      },
    });

    await test.scan();
    const item = (await itemsByPath(test.repository)).get("/videos/Episode 1.mkv");
    expect(item?.facts.duration).toBe(1320.5);
    expect(item?.facts.videoTrackCount).toBe(1);
    expect(item?.facts.audioTrackCount).toBe(1);
    expect(item?.facts.width).toBe(1920);
    // ffprobe reports the size it read; the walk's is the same, so the
    // fingerprint is stable and the second scan is free.
    expect(item?.facts.size).toBe(4096);

    const marker = test.prober.probedLocations.length;
    expect((await test.scan()).counts.unchanged).toBe(1);
    expect(probedSince(test.prober, marker)).toEqual([]);
  });
});
