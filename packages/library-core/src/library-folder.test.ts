import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import {
  folderNameFromPath,
  isInsideFolder,
  libraryFolderFromPath,
  markFolderScanned,
  type LibraryFolder,
} from "./library-folder";

function folder(
  path: string,
  init: Parameters<typeof libraryFolderFromPath>[2] = {},
): LibraryFolder {
  const built = libraryFolderFromPath(path, createManualClock(1_000).now, init);
  if (built === undefined) throw new Error(`The test expected ${path} to be a usable root`);
  return built;
}

describe("libraryFolderFromPath", () => {
  it("derives the id from the canonical path, so adding a folder twice is one root", () => {
    // Two roots over one directory scan the same files and disagree about
    // `lastScanAt`, which makes the incremental scan behave differently
    // depending on which row the UI happened to read.
    const a = folder("/media/Videos");
    const b = folder("/media/Videos/");
    const c = folder("file:///media/Videos");

    expect(a.id).toBe(b.id);
    expect(a.id).toBe(c.id);
    expect(a.path).toBe("/media/Videos");
  });

  it("names the folder after its last segment", () => {
    expect(folder("/media/Videos").name).toBe("Videos");
    expect(folder("/media/Videos", { name: "  Films  " }).name).toBe("Films");
    expect(folder("/media/Videos", { name: "   " }).name).toBe("Videos");
  });

  it("keeps the whole path as the name for a bare root", () => {
    // An empty folder row in the sidebar is a row with nothing to click.
    expect(folder("/").name).toBe("/");
  });

  it("refuses a path with no usable root rather than fabricating one", () => {
    // A root of `""` would make every path look like it is inside it.
    expect(libraryFolderFromPath("", () => 0)).toBeUndefined();
    expect(libraryFolderFromPath("   ", () => 0)).toBeUndefined();
    expect(libraryFolderFromPath(".", () => 0)).toBeUndefined();
    expect(libraryFolderFromPath("..", () => 0)).toBeUndefined();
  });

  it("records the case-sensitivity decision, because it changes every path under the root", () => {
    expect(folder("/media/Videos").caseInsensitive).toBe(false);
    const insensitive = folder("/Media/Videos", { caseInsensitive: true });
    expect(insensitive.caseInsensitive).toBe(true);
    expect(insensitive.path).toBe("/media/videos");
  });

  it("stamps addedAt from the injected clock and nothing else", () => {
    const built = libraryFolderFromPath("/media/Videos", createManualClock(7).now);
    expect(built?.addedAt).toBe(7);
    expect(built?.lastScanAt).toBeUndefined();
    expect(built?.lastScanItemCount).toBeUndefined();
  });
});

describe("folderNameFromPath", () => {
  it.each([
    ["/media/Videos", "Videos"],
    ["/media/Videos/", "Videos"],
    ["//server/share", "share"],
    ["C:/Media", "Media"],
  ])("names %s", (path, expected) => {
    expect(folderNameFromPath(path)).toBe(expected);
  });
});

describe("markFolderScanned", () => {
  it("records when and how much, leaving the rest of the root alone", () => {
    const scanned = markFolderScanned(folder("/media/Videos"), { at: 5_000, itemCount: 42 });

    expect(scanned.lastScanAt).toBe(5_000);
    expect(scanned.lastScanItemCount).toBe(42);
    expect(scanned.id).toBe(folder("/media/Videos").id);
    expect(scanned.addedAt).toBe(1_000);
  });
});

describe("isInsideFolder", () => {
  it("is segment-aware, not a string prefix", () => {
    // `/media/videos-old` starts with `/media/videos` as a string and is a
    // different directory; treating it as inside makes a scan rewrite items that
    // do not belong to it.
    const videos = folder("/media/videos");

    expect(isInsideFolder(videos, "/media/videos/a.mkv")).toBe(true);
    expect(isInsideFolder(videos, "/media/videos/nested/deep/a.mkv")).toBe(true);
    expect(isInsideFolder(videos, "/media/videos-old/a.mkv")).toBe(false);
    expect(isInsideFolder(videos, "/media/video")).toBe(false);
  });

  it("counts the root itself as inside", () => {
    expect(isInsideFolder(folder("/media/videos"), "/media/videos")).toBe(true);
  });

  it("matches a bare root without producing a `//` prefix", () => {
    const root = folder("/");
    expect(isInsideFolder(root, "/media/a.mkv")).toBe(true);
    expect(isInsideFolder(root, "/")).toBe(true);
  });

  it("honours the folder's case decision in both directions", () => {
    const insensitive = folder("/Media/Videos", { caseInsensitive: true });
    expect(isInsideFolder(insensitive, "/media/videos/a.mkv")).toBe(true);

    const sensitive = folder("/Media/Videos");
    expect(isInsideFolder(sensitive, "/media/videos/a.mkv")).toBe(false);
  });
});
