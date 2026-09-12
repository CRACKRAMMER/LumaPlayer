/**
 * The scanner, end to end (§ 二十九, 五十, 五十一).
 *
 * Both ports are fakes and the repository is the real `MemoryLibraryRepository`,
 * so what is under test is the scanner's own behaviour: what it writes, what it
 * refuses to write, and what it reports. The rules with consequences are the
 * ones about a *partly* finished scan — a cancelled walk must not mark a library
 * missing, and a cancelled probe run must not stamp the folder — and the one
 * about a file that will not probe, which must still become an item.
 */

import { describe, expect, it } from "vitest";
import { CancelledError, createCancellation } from "@luma/shared";
import { MediaError, type ProbeResult, type VideoTrack } from "@luma/media-core";
import { createManualClock } from "../clock";
import { libraryFolderFromPath, type LibraryFolder } from "../library-folder";
import { libraryItemIdFor, type LibraryItem, type LibrarySource } from "../media-item";
import { MemoryLibraryRepository } from "../repository/memory";
import type { PlaybackProgress } from "../progress";
import { ScanStatus, type ScanProgress } from "./scan-state";
import type { ScannedFile } from "./scan-diff";
import { LibraryScanner, type EnumeratorPort, type ProberPort } from "./scanner";

const clock = createManualClock(1_000);
const ROOT = "/videos";

interface FakeFile extends ScannedFile {
  readonly size: number;
  readonly modifiedAt: number;
}

function fileAt(
  location: string,
  size: number,
  modifiedAt: number,
  kind?: ScannedFile["kind"],
): FakeFile {
  return { location, size, modifiedAt, kind };
}

/**
 * A probe result for a source.
 *
 * `size` and `modifiedAt` echo the source's own values because that is what the
 * real prober does — ffprobe reports the file it was given — and because the scan
 * fingerprint has to round-trip through a probe for an incremental scan to settle.
 */
function probeFor(
  source: LibrarySource,
  options: { duration?: number; title?: string } = {},
): ProbeResult {
  const video: VideoTrack[] = [
    {
      id: "video-0",
      type: "video",
      index: 0,
      isDefault: true,
      isForced: false,
      dynamicRange: "sdr",
      codecId: "h264",
    },
  ];

  return {
    info: {
      metadata: { title: options.title ?? source.displayName },
      file: {
        filename: source.displayName,
        size: source.size,
        modifiedAt: source.modifiedAt,
        duration: options.duration,
      },
      partial: false,
      warnings: [],
    },
    tracks: {
      video,
      audio: [
        { id: "audio-0", type: "audio", index: 0, isDefault: true, isForced: false, channels: 2 },
      ],
      subtitle: [],
      chapters: [],
    },
  };
}

interface ScannerHarness {
  readonly repository: MemoryLibraryRepository;
  readonly scanner: LibraryScanner;
  readonly status: ScanStatus;
  /** Locations the prober was asked about, in order. */
  readonly probes: string[];
  /** Roots the enumerator was asked to walk, in order. */
  readonly roots: string[];
  readonly folder: LibraryFolder;
}

interface HarnessOptions {
  readonly files: readonly FakeFile[];
  /** Return `undefined` to make the probe fail. `call` is 0-based, per file. */
  readonly probe?: (source: LibrarySource, call: number) => ProbeResult | undefined;
  readonly onWalkFile?: (index: number) => void;
  readonly concurrency?: number;
  readonly flushBatchSize?: number;
}

async function harnessFor(options: HarnessOptions): Promise<ScannerHarness> {
  const repository = new MemoryLibraryRepository();
  const folder = libraryFolderFromPath(ROOT, clock.now, { name: "Videos" });
  if (folder === undefined) throw new Error("fixture: /videos is not a usable root");
  await repository.putFolder(folder);

  const probes: string[] = [];
  const prober: ProberPort = {
    async probe(source) {
      probes.push(source.displayName);
      // `undefined` from a fixture means "this probe fails", so it cannot be
      // folded into the default with `??` — that would turn every failure into a
      // success and test the opposite of what the fixtures say.
      const result =
        options.probe === undefined ? probeFor(source) : options.probe(source, probes.length - 1);
      if (result === undefined)
        throw new MediaError("decode", "Invalid data found when processing input");
      return result;
    },
  };

  const roots: string[] = [];
  const enumerator: EnumeratorPort = {
    async *walk(root, walkOptions) {
      roots.push(root);
      for (const [index, file] of options.files.entries()) {
        if (walkOptions.signal.aborted) throw new CancelledError("the walk was stopped");
        options.onWalkFile?.(index);
        yield file;
      }
    },
  };

  const status = new ScanStatus();
  const scanner = new LibraryScanner({
    repository,
    clock: clock.now,
    enumerator,
    prober,
    status,
    concurrency: options.concurrency ?? 1,
    flushBatchSize: options.flushBatchSize,
  });

  return { repository, scanner, status, probes, roots, folder };
}

async function itemsOf(repository: MemoryLibraryRepository): Promise<readonly LibraryItem[]> {
  const page = await repository.listItems();
  return page.items;
}

function only<T>(values: readonly T[], what: string): T {
  const [first] = values;
  if (first === undefined) throw new Error(`fixture: ${what} was not found`);
  return first;
}

/** Put an item list and a folder into a fresh repository, for the next scan. */
async function carryOver(
  target: ScannerHarness,
  items: readonly LibraryItem[],
  folder: LibraryFolder,
): Promise<void> {
  await target.repository.upsertItems(items);
  await target.repository.putFolder(folder);
}

describe("a first scan", () => {
  it("adds every file it found, with the probe's facts and the folder that produced it", async () => {
    clock.set(1_000);
    const harness = await harnessFor({
      files: [fileAt("/videos/a.mkv", 100, 500), fileAt("/videos/b.mp3", 200, 600)],
      probe: (source) => probeFor(source, { duration: 120 }),
    });

    const result = await harness.scanner.scan({ folderId: harness.folder.id });

    expect(result.state).toBe("completed");
    expect(result.counts.added).toBe(2);
    expect(result.failures).toEqual([]);
    expect(result.skipped).toEqual([]);

    const items = await itemsOf(harness.repository);
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.folderId).toBe(harness.folder.id);
      expect(item.facts.duration).toBe(120);
      expect(item.facts.size).toBe(item.source.kind === "file" ? item.source.size : undefined);
      expect(item.facts.probedAt).toBe(1_000);
      expect(item.addedAt).toBe(1_000);
      expect(item.favourite).toBe(false);
    }

    // The kind comes from the extension, which is the only thing that can tell
    // an image from a video: an image has no streams at all.
    const kinds = items.map((item) => [item.source.displayName, item.kind] as const);
    expect(kinds).toContainEqual(["a.mkv", "video"]);
    expect(kinds).toContainEqual(["b.mp3", "audio"]);
    expect(harness.roots).toEqual([ROOT]);
  });

  it("stamps the folder, and counts what it saw", async () => {
    clock.set(1_000);
    const harness = await harnessFor({
      files: [fileAt("/videos/a.mkv", 100, 500), fileAt("/videos/b.mkv", 100, 500)],
    });
    clock.set(2_000);

    await harness.scanner.scan({ folderId: harness.folder.id });

    const folder = only(await harness.repository.listFolders(), "the Videos folder");
    expect(folder.lastScanAt).toBe(2_000);
    expect(folder.lastScanItemCount).toBe(2);
    expect(folder.name).toBe("Videos");
  });

  it("publishes progress the banner can render", async () => {
    clock.set(1_000);
    const harness = await harnessFor({
      files: [
        fileAt("/videos/a.mkv", 1, 1),
        fileAt("/videos/b.mkv", 1, 1),
        fileAt("/videos/c.mkv", 1, 1),
      ],
    });
    const seen: ScanProgress[] = [];
    harness.status.subscribe((progress) => {
      if (progress !== undefined) seen.push(progress);
    });
    clock.set(2_000);

    await harness.scanner.scan({ folderId: harness.folder.id });

    const final = harness.status.current;
    expect(final).toMatchObject({
      folderName: "Videos",
      mode: "incremental",
      state: "completed",
      total: 3,
      completed: 3,
      startedAt: 2_000,
      finishedAt: 2_000,
    });
    expect(final?.counts.added).toBe(3);
    // The "Current: movie.mkv" part of the banner is published per file, so it
    // must actually be published while the scan runs.
    expect(seen.map((progress) => progress.currentItem)).toContain("c.mkv");
    expect(harness.status.busy).toBe(false);
  });

  it("reports a location the library cannot store instead of dropping it", async () => {
    const harness = await harnessFor({
      files: [fileAt("javascript:alert(1)", 1, 1), fileAt("/videos/a.mkv", 1, 1)],
    });

    const result = await harness.scanner.scan({ folderId: harness.folder.id });

    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.location).toBe("javascript:alert(1)");
    expect(result.counts.added).toBe(1);
    expect(await itemsOf(harness.repository)).toHaveLength(1);
  });

  it("fails loudly for a folder it does not have, rather than scanning nothing", async () => {
    const harness = await harnessFor({ files: [] });

    const result = await harness.scanner.scan({ folderId: "folder:nope" });

    expect(result.state).toBe("failed");
    expect(result.failure?.message).toContain("folder:nope");
    // Nothing began, so nothing is left showing a scan in progress.
    expect(harness.status.current).toBeUndefined();
  });

  it("refuses to start a second scan while the first is running", async () => {
    // Two concurrent scans of one folder would each diff against a library the
    // other is mutating, and the second one's missing marks would be wrong.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = await harnessFor({ files: [] });
    // A scanner whose prober blocks until the test lets it go, so the first scan
    // is genuinely in flight when the second one is requested.
    const blocked = new LibraryScanner({
      repository: harness.repository,
      clock: clock.now,
      enumerator: {
        async *walk() {
          yield fileAt("/videos/a.mkv", 1, 1);
        },
      },
      prober: {
        async probe(source) {
          await gate;
          return probeFor(source, { duration: 60 });
        },
      },
    });

    const first = blocked.scan({ folderId: harness.folder.id });
    // A macrotask: the scan reaches `status.begin` a few `await`s in, and none of
    // them is a timer of its own.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    const second = await blocked.scan({ folderId: harness.folder.id });

    expect(second.state).toBe("failed");
    expect(second.failure?.message).toContain("already running");

    release();
    await expect(first).resolves.toMatchObject({ state: "completed" });
  });
});

describe("a file that will not probe (§ 五十)", () => {
  it("still becomes an item, with the facts the walk knows", async () => {
    // Dropping it would make the file vanish from the user's grid with no
    // explanation. It renders as a card, it plays when opened — the player probes
    // for itself — and the failure is reported.
    const harness = await harnessFor({
      files: [fileAt("/videos/bad.mkv", 100, 500), fileAt("/videos/good.mkv", 100, 500)],
      probe: (source) =>
        source.displayName === "bad.mkv" ? undefined : probeFor(source, { duration: 60 }),
    });

    const result = await harness.scanner.scan({ folderId: harness.folder.id });

    expect(result.state).toBe("completed");
    expect(result.counts.added).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      location: "/videos/bad.mkv",
      failure: { errorType: "decode" },
    });

    const items = await itemsOf(harness.repository);
    const bad = items.find((item) => item.source.displayName === "bad.mkv");
    expect(bad).toBeDefined();
    expect(bad?.facts.duration).toBeUndefined();
    expect(bad?.facts.videoTrackCount).toBe(0);
    expect(bad?.facts.subtitleTrackCount).toBe(0);
    expect(bad?.facts.size).toBe(100);
    expect(bad?.facts.probedAt).toBe(0);
    expect(bad?.metadata.title).toBe("bad.mkv");
    expect(bad?.kind).toBe("video");
  });

  it("leaves an existing item exactly as it was, rather than erasing what is known", async () => {
    // Writing fallback facts over an item we already have would lose its duration
    // and its track counts.
    clock.set(1_000);
    const first = await harnessFor({
      files: [fileAt("/videos/a.mkv", 100, 500)],
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await first.scanner.scan({ folderId: first.folder.id });
    const before = only(await itemsOf(first.repository), "the a.mkv item");

    clock.set(2_000);
    const second = await harnessFor({
      files: [fileAt("/videos/a.mkv", 999, 500)],
      probe: () => undefined,
    });
    await carryOver(second, [before], first.folder);

    const result = await second.scanner.scan({ folderId: second.folder.id });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.itemId).toBe(before.id);
    expect(await second.repository.getItem(before.id)).toBe(before);
  });

  it("re-probes it on the next scan, so one transient failure does not last forever", async () => {
    // A failed probe leaves a row with `probedAt: 0` — nothing was read. The walk
    // *did* supply a size and a timestamp, so a diff that only compared those
    // would call the file unchanged and never try again: the item would keep its
    // missing duration for the rest of the library's life, and the user could not
    // even fix it by restarting Luma.
    clock.set(1_000);
    const files = [fileAt("/videos/a.mkv", 100, 500)];
    const first = await harnessFor({ files, probe: () => undefined });
    await first.scanner.scan({ folderId: first.folder.id });
    const fallback = only(await itemsOf(first.repository), "the fallback item");
    expect(fallback.facts.probedAt).toBe(0);

    clock.set(2_000);
    const second = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await carryOver(second, [fallback], first.folder);

    const result = await second.scanner.scan({ folderId: second.folder.id });

    expect(second.probes).toEqual(["a.mkv"]);
    expect(result.counts.changed).toBe(1);
    const after = await second.repository.getItem(fallback.id);
    expect(after?.facts.duration).toBe(120);
    expect(after?.facts.probedAt).toBe(2_000);
  });
});

describe("an incremental scan (§ 五十)", () => {
  it("does not probe, or write, a folder that has not changed", async () => {
    clock.set(1_000);
    const files = [fileAt("/videos/a.mkv", 100, 500), fileAt("/videos/b.mkv", 200, 600)];
    const harness = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const before = await itemsOf(harness.repository);
    expect(harness.probes).toHaveLength(2);

    clock.set(2_000);
    const second = await harnessFor({
      files,
      probe: () => {
        throw new Error("an unchanged file must not be probed");
      },
    });
    await carryOver(second, before, harness.folder);

    const result = await second.scanner.scan({ folderId: second.folder.id });

    expect(second.probes).toEqual([]);
    expect(result.counts).toEqual({
      added: 0,
      changed: 0,
      unchanged: 2,
      missing: 0,
      restored: 0,
      moved: 0,
    });

    const after = await itemsOf(second.repository);
    // Referential equality: nothing was rewritten, so `updatedAt` cannot drift on
    // repeated scans of an untouched folder.
    expect(after[0]).toBe(before[0]);
    expect(after[0]?.updatedAt).toBe(before[0]?.updatedAt);
    // The stamp *does* move: the folder was checked, and that is the fact an
    // incremental scan compares against.
    expect(only(await second.repository.listFolders(), "the Videos folder").lastScanAt).toBe(2_000);
  });

  it("re-probes a changed file and keeps the user's own data", async () => {
    clock.set(1_000);
    const harness = await harnessFor({
      files: [fileAt("/videos/a.mkv", 100, 500)],
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const original = only(await itemsOf(harness.repository), "the a.mkv item");
    await harness.repository.setFavourite([original.id], true, 1_500);

    clock.set(2_000);
    const second = await harnessFor({
      files: [fileAt("/videos/a.mkv", 300, 500)],
      probe: (source) => probeFor(source, { duration: 130 }),
    });
    await carryOver(second, await itemsOf(harness.repository), harness.folder);

    const result = await second.scanner.scan({ folderId: second.folder.id });

    expect(result.counts.changed).toBe(1);
    const after = await second.repository.getItem(original.id);
    expect(after?.facts.duration).toBe(130);
    expect(after?.facts.size).toBe(300);
    // The user's data travels through the scan untouched.
    expect(after?.favourite).toBe(true);
    expect(after?.addedAt).toBe(1_000);
    expect(after?.updatedAt).toBe(2_000);
  });

  it("re-reads everything on a manual rescan", async () => {
    clock.set(1_000);
    const files = [fileAt("/videos/a.mkv", 100, 500)];
    const harness = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });

    clock.set(2_000);
    const second = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 121 }),
    });
    await carryOver(second, await itemsOf(harness.repository), harness.folder);

    const result = await second.scanner.scan({ folderId: second.folder.id, mode: "manual" });

    expect(result.counts.changed).toBe(1);
    expect(second.probes).toEqual(["a.mkv"]);
    expect(second.status.current?.mode).toBe("manual");
  });

  it("marks a file that is gone rather than deleting it", async () => {
    // A library on an unmounted drive enumerates as zero files: deleting on that
    // basis destroys the user's library on every network hiccup.
    clock.set(1_000);
    const harness = await harnessFor({
      files: [fileAt("/videos/a.mkv", 100, 500)],
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const item = only(await itemsOf(harness.repository), "the a.mkv item");

    clock.set(2_000);
    const empty = await harnessFor({ files: [] });
    await carryOver(empty, [item], harness.folder);

    const gone = await empty.scanner.scan({ folderId: empty.folder.id });

    expect(gone.counts.missing).toBe(1);
    const marked = await empty.repository.getItem(item.id);
    expect(marked?.missingAt).toBe(2_000);
    // The row keeps everything it knew; only the mark was added.
    expect(marked?.facts.duration).toBe(120);
    expect(marked?.addedAt).toBe(1_000);
  });

  it("clears the mark when the file is back", async () => {
    clock.set(1_000);
    const files = [fileAt("/videos/a.mkv", 100, 500)];
    const harness = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const item = only(await itemsOf(harness.repository), "the a.mkv item");

    clock.set(2_000);
    const empty = await harnessFor({ files: [] });
    await carryOver(empty, [item], harness.folder);
    await empty.scanner.scan({ folderId: empty.folder.id });
    const marked = await empty.repository.getItem(item.id);
    if (marked === undefined) throw new Error("fixture: the item was deleted");

    clock.set(3_000);
    const back = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await carryOver(back, [marked], harness.folder);

    const restored = await back.scanner.scan({ folderId: back.folder.id });

    expect(restored.counts.restored).toBe(1);
    const cleared = await back.repository.getItem(item.id);
    expect(cleared?.missingAt).toBeUndefined();
    expect(cleared?.updatedAt).toBe(3_000);
  });

  it("clears the mark even when the file is back but cannot be read", async () => {
    // "Missing" means the scan did not find it. This scan *did* find it, at the
    // path the row names and at the fingerprint the row recorded — so the mark is
    // now false, whatever a probe has to say. The facts stay as they were, because
    // a failed probe is no evidence at all.
    clock.set(1_000);
    const files = [fileAt("/videos/a.mkv", 100, 500)];
    const harness = await harnessFor({
      files,
      probe: (source) => probeFor(source, { duration: 120 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const item = only(await itemsOf(harness.repository), "the a.mkv item");

    clock.set(2_000);
    const empty = await harnessFor({ files: [] });
    await carryOver(empty, [item], harness.folder);
    await empty.scanner.scan({ folderId: empty.folder.id });
    const marked = await empty.repository.getItem(item.id);
    if (marked === undefined) throw new Error("fixture: the item was deleted");
    expect(marked.missingAt).toBe(2_000);

    clock.set(3_000);
    const back = await harnessFor({ files, probe: () => undefined });
    await carryOver(back, [marked], harness.folder);

    const restored = await back.scanner.scan({ folderId: back.folder.id });

    expect(restored.counts.restored).toBe(1);
    expect(restored.failures).toHaveLength(1);
    const cleared = await back.repository.getItem(item.id);
    expect(cleared?.missingAt).toBeUndefined();
    expect(cleared?.facts.duration).toBe(120);
    expect(cleared?.updatedAt).toBe(3_000);
  });
});

describe("a move (§ 五十)", () => {
  it("carries the added date, the favourite flag and the resume position to the new path", async () => {
    clock.set(1_000);
    const harness = await harnessFor({
      files: [fileAt("/videos/old/a.mkv", 100, 500)],
      probe: (source) => probeFor(source, { duration: 600 }),
    });
    await harness.scanner.scan({ folderId: harness.folder.id });
    const original = only(await itemsOf(harness.repository), "the item at the old path");
    await harness.repository.setFavourite([original.id], true, 1_100);

    const resume: PlaybackProgress = {
      mediaId: original.id,
      position: 300,
      duration: 600,
      progress: 0.5,
      lastPlayedAt: 1_200,
      finished: false,
    };
    await harness.repository.putProgress([resume]);

    clock.set(2_000);
    const moved = await harnessFor({
      files: [fileAt("/videos/new/a.mkv", 100, 500)],
      probe: (source) => probeFor(source, { duration: 600 }),
    });
    await carryOver(moved, await itemsOf(harness.repository), harness.folder);
    await moved.repository.putProgress([resume]);

    const result = await moved.scanner.scan({ folderId: moved.folder.id });

    expect(result.counts.moved).toBe(1);
    expect(result.counts.added).toBe(0);
    expect(result.counts.missing).toBe(0);

    const atNewPath = only(await itemsOf(moved.repository), "the item at the new path");
    const newId = libraryItemIdFor(atNewPath.source);
    expect(newId).not.toBe(original.id);
    expect(atNewPath.id).toBe(newId);
    expect(atNewPath.addedAt).toBe(1_000);
    expect(atNewPath.favourite).toBe(true);
    expect(atNewPath.facts.duration).toBe(600);

    // The old row and its progress are gone: a move leaves no orphan behind, and
    // no resume position pointing at a path that no longer exists.
    expect(await moved.repository.getItem(original.id)).toBeUndefined();
    expect(await moved.repository.getProgress(original.id)).toBeUndefined();
    expect(await moved.repository.getProgress(newId)).toMatchObject({
      position: 300,
      mediaId: newId,
    });
  });
});

describe("cancellation (§ 五十一)", () => {
  it("writes nothing at all when the walk is stopped part way", async () => {
    // A partial walk is not evidence of absence: marking the 9 000 files it did
    // not reach as missing would empty the user's library.
    const cancellation = createCancellation();
    const harness = await harnessFor({
      files: [
        fileAt("/videos/a.mkv", 1, 1),
        fileAt("/videos/b.mkv", 1, 1),
        fileAt("/videos/c.mkv", 1, 1),
      ],
      onWalkFile: (index) => {
        if (index === 2) cancellation.cancel("the user asked to stop");
      },
    });

    const result = await harness.scanner.scan({ folderId: harness.folder.id, cancellation });

    expect(result.state).toBe("cancelled");
    expect(result.failure).toBeUndefined();
    expect(await itemsOf(harness.repository)).toHaveLength(0);
    expect(
      only(await harness.repository.listFolders(), "the Videos folder").lastScanAt,
    ).toBeUndefined();
    expect(harness.status.current?.state).toBe("cancelled");
  });

  it("keeps the batches that landed but never stamps the folder", async () => {
    // The probe work already done is real, and throwing it away means the next
    // scan re-does it; the stamp is what an incremental scan compares against, and
    // a cancelled scan that stamped it would make the next one believe the folder
    // was checked.
    const cancellation = createCancellation();
    const files = [
      fileAt("/videos/a.mkv", 1, 1),
      fileAt("/videos/b.mkv", 1, 1),
      fileAt("/videos/c.mkv", 1, 1),
    ];

    const repository = new MemoryLibraryRepository();
    const folder = libraryFolderFromPath(ROOT, clock.now, { name: "Videos" });
    if (folder === undefined) throw new Error("fixture: /videos is not a usable root");
    await repository.putFolder(folder);

    let probeCalls = 0;
    const scanner = new LibraryScanner({
      repository,
      clock: clock.now,
      enumerator: {
        async *walk() {
          for (const file of files) yield file;
        },
      },
      prober: {
        async probe(source) {
          probeCalls += 1;
          if (probeCalls === 2) {
            cancellation.cancel("the user asked to stop");
            throw new CancelledError("the user asked to stop");
          }
          return probeFor(source, { duration: 60 });
        },
      },
      concurrency: 1,
      flushBatchSize: 1,
    });

    const result = await scanner.scan({ folderId: folder.id, cancellation });

    expect(result.state).toBe("cancelled");
    expect(result.counts.added).toBe(1);
    const items = await itemsOf(repository);
    expect(items).toHaveLength(1);
    expect(items[0]?.source.displayName).toBe("a.mkv");
    expect(items[0]?.facts.duration).toBe(60);
    expect(only(await repository.listFolders(), "the Videos folder").lastScanAt).toBeUndefined();
  });

  it("reports a stopped scan as cancelled, not as a failure", async () => {
    // The Cancel button is not an error path: a user who stopped it must not be
    // shown a failure message, and a job runner must not retry it (§ 五十二).
    const cancellation = createCancellation();
    cancellation.cancel("the user asked to stop");
    const harness = await harnessFor({ files: [fileAt("/videos/a.mkv", 1, 1)] });

    const result = await harness.scanner.scan({ folderId: harness.folder.id, cancellation });

    expect(result.state).toBe("cancelled");
    expect(result.failures).toEqual([]);
    expect(result.failure).toBeUndefined();
    expect(harness.probes).toEqual([]);
  });
});
