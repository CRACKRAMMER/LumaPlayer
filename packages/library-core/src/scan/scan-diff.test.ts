/**
 * Change detection (§ 五十) — the interesting part of the scan, and the part
 * with no answer that is right in the abstract.
 *
 * These tests are written as the falsification of each rule in the header: the
 * mtime tolerance, the written-after-probe case, the ambiguous move, and the
 * difference between "missing" and "deleted".
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "../clock";
import { libraryFolderFromPath, type LibraryFolder } from "../library-folder";
import {
  createLibraryItem,
  librarySourceFromLocation,
  type LibraryItem,
  type LibraryItemKind,
  type MediaFacts,
} from "../media-item";
import {
  DEFAULT_MTIME_TOLERANCE_MS,
  diffScan,
  hasWorkToDo,
  type ScannedFile,
  type ScanChange,
} from "./scan-diff";

const clock = createManualClock(1_000);

function folder(): LibraryFolder {
  const created = libraryFolderFromPath("/videos", clock.now, { name: "Videos" });
  if (created === undefined) throw new Error("fixture: /videos is not a usable root");
  return created;
}

function facts(overrides: Partial<MediaFacts> = {}): MediaFacts {
  return {
    probedAt: 1_000,
    videoTrackCount: 1,
    audioTrackCount: 1,
    subtitleTrackCount: 0,
    chapterCount: 0,
    hasArtwork: false,
    ...overrides,
  };
}

interface ItemOptions {
  readonly size?: number;
  readonly modifiedAt?: number;
  readonly probedAt?: number;
  readonly missingAt?: number;
  readonly folderId?: string;
  readonly favourite?: boolean;
  /** Must match the folder's rule: identity is decided when the row is made. */
  readonly caseInsensitive?: boolean;
}

function itemAt(location: string, options: ItemOptions = {}): LibraryItem {
  const source = librarySourceFromLocation(location, {
    origin: "library",
    size: options.size,
    modifiedAt: options.modifiedAt,
    caseInsensitive: options.caseInsensitive,
  });
  if (source === undefined) throw new Error(`fixture: ${location} is not storable`);

  const item = createLibraryItem(
    {
      source,
      metadata: { title: lastSegment(location) },
      facts: facts({
        size: options.size,
        modifiedAt: options.modifiedAt,
        probedAt: options.probedAt ?? 1_000,
      }),
      folderId: options.folderId,
    },
    clock.now,
  );
  return {
    ...item,
    favourite: options.favourite ?? false,
    ...(options.missingAt === undefined ? {} : { missingAt: options.missingAt }),
  };
}

function fileAt(
  location: string,
  size: number,
  modifiedAt: number,
  kind?: LibraryItemKind,
): ScannedFile {
  return { location, size, modifiedAt, kind };
}

function lastSegment(location: string): string {
  const parts = location.split("/");
  return parts[parts.length - 1] ?? location;
}

function changeFor(changes: readonly ScanChange[], location: string): ScanChange {
  const found = changes.find((change) => change.location === location);
  if (found === undefined) throw new Error(`no change for ${location}`);
  return found;
}

describe("the fingerprint", () => {
  it("reports a file the library has never seen as added", () => {
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500, "video")], items: [] });

    const change = changeFor(diff.changes, "/videos/a.mkv");
    expect(change.kind).toBe("added");
    expect(change.item).toBeUndefined();
    expect(change.file?.size).toBe(100);
    expect(diff.counts).toEqual({
      added: 1,
      changed: 0,
      unchanged: 0,
      missing: 0,
      restored: 0,
      moved: 0,
    });
  });

  it("reports a matching size and timestamp as unchanged, so nothing is written", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500)], items: [item] });

    expect(diff.changes).toHaveLength(1);
    expect(diff.changes[0]?.kind).toBe("unchanged");
    expect(diff.changes[0]?.item).toBe(item);
    // The whole point of the classification: an untouched folder costs no write.
    expect(hasWorkToDo(diff)).toBe(false);
  });

  it("reports a size change with the numbers in the reason", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 200, 500)], items: [item] });

    const change = changeFor(diff.changes, "/videos/a.mkv");
    expect(change.kind).toBe("changed");
    expect(change.reason).toContain("100 → 200");
  });

  it("ignores an mtime difference inside the tolerance, and fires past it", () => {
    // Filesystems record modification times at different granularities, so a
    // copy between two of them moves the stored value by less than the coarser
    // clock can express. Without the tolerance a folder copied from a network
    // share re-probes entirely.
    // `probedAt` is at the item's own timestamp so the separate "written after
    // the last probe" rule cannot fire and mask the one under test.
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 10_000, probedAt: 10_000 });
    const inside = diffScan({
      files: [fileAt("/videos/a.mkv", 100, 10_000 + DEFAULT_MTIME_TOLERANCE_MS)],
      items: [item],
    });
    const outside = diffScan({
      files: [fileAt("/videos/a.mkv", 100, 10_001 + DEFAULT_MTIME_TOLERANCE_MS)],
      items: [item],
    });

    expect(inside.changes[0]?.kind).toBe("unchanged");
    expect(outside.changes[0]?.kind).toBe("changed");
    expect(outside.changes[0]?.reason).toContain("modification time");
  });

  it("honours a tolerance the caller configures, including zero", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 10_000, probedAt: 10_000 });
    const oneMs = diffScan({
      files: [fileAt("/videos/a.mkv", 100, 10_001)],
      items: [item],
      mtimeToleranceMs: 0,
    });

    expect(oneMs.changes[0]?.kind).toBe("changed");
  });

  it("re-reads a file written after the last probe, even at the same size and timestamp", () => {
    // The fingerprint only means "the same as when we looked". An ffmpeg rewrite
    // to the same length, with the identical timestamp, is the case the pair
    // cannot see — and the write time is the only evidence there is.
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 10_000, probedAt: 1_000 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 10_000)], items: [item] });

    expect(diff.changes[0]?.kind).toBe("changed");
    expect(diff.changes[0]?.reason).toContain("written after the last probe");
  });

  it("re-reads a file that has never been read, whatever the fingerprint says", () => {
    // `probedAt: 0` is the scanner's mark for "the walk saw this file, but the
    // probe failed". Its size and timestamp then come from the *walk*, so the
    // checks above would call it unchanged — and it would never be probed again,
    // leaving the item without a duration or track counts forever.
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500, probedAt: 0 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500)], items: [item] });

    expect(diff.changes[0]?.kind).toBe("changed");
    expect(diff.changes[0]?.reason).toContain("never been read");
  });

  it("re-reads a file whose size the library never recorded", () => {
    // An item stored before fingerprints existed, or one whose probe could not
    // stat the file, cannot be proven unchanged. Re-probing it once is the cost
    // of becoming correct, after which the walk's size is on the row.
    const item = itemAt("/videos/a.mkv", { modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500)], items: [item] });

    expect(diff.changes[0]?.kind).toBe("changed");
    expect(diff.changes[0]?.reason).toContain("size is now known");
  });

  it("re-reads a file whose modification time the library never recorded", () => {
    const item = itemAt("/videos/a.mkv", { size: 100 });
    const diff = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500)], items: [item] });

    expect(diff.changes[0]?.kind).toBe("changed");
    expect(diff.changes[0]?.reason).toContain("modification time is now known");
  });

  it("has nothing to prove when neither side has a fingerprint", () => {
    // A walk that cannot stat a file and a row that never recorded one leave no
    // evidence either way. Re-probing every such file on every scan is the
    // "scan the whole disk every launch" behaviour § 二十九 forbids, and it
    // would not converge: the walk would still have nothing to compare.
    const item = itemAt("/videos/a.mkv");
    const diff = diffScan({ files: [{ location: "/videos/a.mkv" }], items: [item] });

    expect(diff.changes[0]?.kind).toBe("unchanged");
  });

  it("re-reads everything on a manual rescan, whatever the fingerprint says", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({
      files: [fileAt("/videos/a.mkv", 100, 500)],
      items: [item],
      force: true,
    });

    expect(diff.changes[0]?.kind).toBe("changed");
    expect(diff.changes[0]?.reason).toContain("full rescan");
    expect(hasWorkToDo(diff)).toBe(true);
  });
});

describe("missing and restored", () => {
  it("marks an item the walk did not find, rather than deleting it", () => {
    // A library on an unmounted drive enumerates as zero files, and deleting on
    // that basis destroys the user's library on every network hiccup.
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [], items: [item], folder: folder() });

    const change = changeFor(diff.changes, "/videos/a.mkv");
    expect(change.kind).toBe("missing");
    expect(change.item).toBe(item);
    expect(change.file).toBeUndefined();
    expect(diff.counts.missing).toBe(1);
    // A missing mark is a write, so the scan cannot be skipped.
    expect(hasWorkToDo(diff)).toBe(true);
  });

  it("distinguishes a file that came back at the same size and time from one that also changed", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500, missingAt: 900 });
    const same = diffScan({ files: [fileAt("/videos/a.mkv", 100, 500)], items: [item] });
    const different = diffScan({ files: [fileAt("/videos/a.mkv", 100, 900_000)], items: [item] });

    // "Found again" and "updated" are different rows in the UI: the first means
    // the drive came back, the second means the file did.
    expect(same.changes[0]?.kind).toBe("restored");
    expect(same.changes[0]?.reason).toContain("found again");
    expect(different.changes[0]?.kind).toBe("restored");
    expect(different.changes[0]?.reason).toContain("modification time");
  });

  it("does not report a restored file that is out of scope", () => {
    // The scan is of /videos; an item under /other is not its business, and
    // marking it missing would let one folder's scan damage another's.
    const item = itemAt("/other/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [], items: [item], folder: folder() });

    expect(diff.changes).toHaveLength(0);
  });

  it("counts an item whose recorded folder is the one being scanned, wherever its path is", () => {
    // A file reached through a symlink, or a folder the user moved: the folder
    // id is what the last scan recorded, and it is authoritative.
    const videos = folder();
    const item = itemAt("/mnt/share/a.mkv", { size: 100, modifiedAt: 500, folderId: videos.id });
    const diff = diffScan({ files: [], items: [item], folder: videos });

    expect(diff.counts.missing).toBe(1);
  });

  it("treats /media/videos-old as outside a scan of /media/videos", () => {
    // A `startsWith` would call that sibling folder part of the library.
    const root = libraryFolderFromPath("/media/videos", clock.now);
    if (root === undefined) throw new Error("fixture");
    const item = itemAt("/media/videos-old/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [], items: [item], folder: root });

    expect(diff.changes).toHaveLength(0);
  });

  it("scans every item when no folder is given", () => {
    const diff = diffScan({
      files: [],
      items: [itemAt("/anywhere/a.mkv", { size: 100, modifiedAt: 500 })],
    });
    expect(diff.counts.missing).toBe(1);
  });
});

describe("moves", () => {
  it("pairs a disappeared item with a new file at the same size and timestamp", () => {
    // A rename changes the path and therefore the identity, which would cost the
    // item its added date, its favourite flag and its resume position.
    const old = itemAt("/videos/old/a.mkv", {
      size: 100,
      modifiedAt: 500,
      favourite: true,
      probedAt: 900,
    });
    const diff = diffScan({ files: [fileAt("/videos/new/b.mkv", 100, 500)], items: [old] });

    const change = changeFor(diff.changes, "/videos/new/b.mkv");
    expect(change.kind).toBe("moved");
    expect(change.item).toBe(old);
    expect(change.previousId).toBe(old.id);
    expect(change.reason).toContain("a.mkv");
    expect(diff.counts).toEqual({
      added: 0,
      changed: 0,
      unchanged: 0,
      missing: 0,
      restored: 0,
      moved: 1,
    });
  });

  it("refuses to pair when two files could be the one that moved", () => {
    // Two identical rips are not a move, and guessing would silently attach one
    // file's resume position to the other.
    const first = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const second = itemAt("/videos/b.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/c.mkv", 100, 500)], items: [first, second] });

    expect(diff.counts.moved).toBe(0);
    expect(diff.counts.added).toBe(1);
    expect(diff.counts.missing).toBe(2);
  });

  it("refuses to pair when two new files match one that disappeared", () => {
    const gone = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({
      files: [fileAt("/videos/x.mkv", 100, 500), fileAt("/videos/y.mkv", 100, 500)],
      items: [gone],
    });

    expect(diff.counts.moved).toBe(0);
    expect(diff.counts.added).toBe(2);
    expect(diff.counts.missing).toBe(1);
  });

  it("consumes both sides, so a third identical file cannot claim the same item twice", () => {
    const gone = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({
      files: [fileAt("/videos/x.mkv", 100, 500), fileAt("/videos/y.mkv", 100, 500)],
      items: [gone],
    });

    const moved = diff.changes.filter((change) => change.kind === "moved");
    expect(moved).toHaveLength(0);
  });

  it("matches only files with a complete fingerprint on both sides", () => {
    const gone = itemAt("/videos/a.mkv", { size: 100 });
    const diff = diffScan({ files: [fileAt("/videos/b.mkv", 100, 500)], items: [gone] });

    expect(diff.counts.moved).toBe(0);
    expect(diff.counts.added).toBe(1);
    expect(diff.counts.missing).toBe(1);
  });

  it("does not treat a changed file at a new path as a move of the old one", () => {
    const gone = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/b.mkv", 999, 500)], items: [gone] });

    expect(diff.counts.moved).toBe(0);
  });
});

describe("the walk's own problems", () => {
  it("reports a location it cannot store instead of dropping it", () => {
    const diff = diffScan({
      files: [fileAt("javascript:alert(1)", 1, 1), fileAt("   ", 1, 1)],
      items: [],
    });

    expect(diff.changes).toHaveLength(0);
    expect(diff.skipped).toHaveLength(2);
    expect(diff.skipped[0]?.reason).toContain("cannot be stored");
    expect(diff.skipped[1]?.reason).toContain("no storable identity");
  });

  it("counts a file reached twice by the walk once", () => {
    // A symlinked directory, or a share mounted twice, makes the same file
    // appear twice — and two rows for one file is what identity exists to stop.
    const diff = diffScan({
      files: [
        fileAt("/videos/a.mkv", 100, 500, "video"),
        fileAt("/videos/./a.mkv", 100, 500, "video"),
      ],
      items: [],
    });

    expect(diff.counts.added).toBe(1);
    expect(diff.skipped[0]?.reason).toContain("Already seen");
  });

  it("matches an item against a differently spelled path", () => {
    const item = itemAt("/videos/a.mkv", { size: 100, modifiedAt: 500 });
    const diff = diffScan({ files: [fileAt("/videos/sub/../a.mkv", 100, 500)], items: [item] });

    expect(diff.counts.unchanged).toBe(1);
    expect(diff.counts.added).toBe(0);
  });

  it("canonicalises the location it reports", () => {
    const diff = diffScan({ files: [fileAt("/videos/sub/../a.mkv", 1, 1)], items: [] });
    expect(diff.changes[0]?.location).toBe("/videos/a.mkv");
  });

  it("folds a case-insensitive folder's paths together", () => {
    // The item was canonicalised under the same rule when it was created, which
    // is what makes `A.MKV` and `a.mkv` one row rather than two.
    const root = libraryFolderFromPath("/videos", clock.now, { caseInsensitive: true });
    if (root === undefined) throw new Error("fixture");
    const item = itemAt("/videos/A.MKV", { size: 100, modifiedAt: 500, caseInsensitive: true });
    const diff = diffScan({
      files: [fileAt("/videos/a.mkv", 100, 500)],
      items: [item],
      folder: root,
    });

    expect(diff.counts.unchanged).toBe(1);
  });

  it("does not fold case for a folder that distinguishes it", () => {
    // On Linux those are two files, and merging them is unrecoverable. The sizes
    // differ here so the move detector cannot pair them: two files whose size
    // and timestamp both match are indistinguishable from a rename either way.
    const root = libraryFolderFromPath("/videos", clock.now, { caseInsensitive: false });
    if (root === undefined) throw new Error("fixture");
    const item = itemAt("/videos/A.MKV", { size: 100, modifiedAt: 500 });
    const diff = diffScan({
      files: [fileAt("/videos/a.mkv", 200, 500)],
      items: [item],
      folder: root,
    });

    expect(diff.counts.added).toBe(1);
    expect(diff.counts.missing).toBe(1);
    expect(diff.counts.moved).toBe(0);
  });

  it("counts every change it reports, whatever the mix", () => {
    const unchanged = itemAt("/videos/keep.mkv", { size: 1, modifiedAt: 1 });
    const changed = itemAt("/videos/edit.mkv", { size: 1, modifiedAt: 1 });
    const gone = itemAt("/videos/gone.mkv", { size: 1, modifiedAt: 1 });
    const from = itemAt("/videos/from.mkv", { size: 7, modifiedAt: 7, probedAt: 8_000 });

    const diff = diffScan({
      files: [
        fileAt("/videos/keep.mkv", 1, 1),
        fileAt("/videos/edit.mkv", 2, 1),
        fileAt("/videos/to.mkv", 7, 7),
        fileAt("/videos/new.mkv", 3, 3),
      ],
      items: [unchanged, changed, gone, from],
    });

    const summed = Object.values(diff.counts).reduce((total, count) => total + count, 0);
    expect(summed).toBe(diff.changes.length);
    expect(diff.counts).toEqual({
      added: 1,
      changed: 1,
      unchanged: 1,
      missing: 1,
      restored: 0,
      moved: 1,
    });
  });
});
