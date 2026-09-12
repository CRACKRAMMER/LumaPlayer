/**
 * `MemoryFileTree` — the fixture every other test in this backend stands on.
 *
 * Two properties are worth more than the rest of the API surface:
 *
 *  - **Defaults are fixed constants, not the wall clock.** A size or timestamp
 *    that varied per call would make every file look rewritten to `diffScan`, so
 *    an incremental-scan test would fail for a reason that has nothing to do with
 *    the code under test. That is asserted directly, because it is the property
 *    the rest of the suite depends on.
 *  - **Locations are taken literally.** The tree does not canonicalise, expand
 *    `~` or resolve `..`: `library-core` owns that, and a fake that quietly
 *    normalised would hide the caller bug it exists to expose.
 */

import { describe, expect, it } from "vitest";
import {
  MEMORY_DEFAULT_MODIFIED_AT,
  MEMORY_DEFAULT_SIZE,
  MemoryFileTree,
  compareLocations,
} from "./library";

function treeWith(...locations: readonly string[]): MemoryFileTree {
  const tree = new MemoryFileTree();
  for (const location of locations) tree.addPath(location);
  return tree;
}

describe("adding", () => {
  it("gives a file the same size and timestamp every time", () => {
    // Fixity is the whole reason these are constants: `diffScan` reads
    // `(size, modifiedAt)` as the fingerprint, so a default that moved would turn
    // every scan into a full re-probe and break every incremental test.
    const tree = new MemoryFileTree();
    const first = tree.addFile("/videos/a.mkv");
    const second = tree.addFile("/videos/b.mkv");
    expect(first.size).toBe(MEMORY_DEFAULT_SIZE);
    expect(first.modifiedAt).toBe(MEMORY_DEFAULT_MODIFIED_AT);
    expect(second).toEqual({ kind: "file", location: "/videos/b.mkv", size: MEMORY_DEFAULT_SIZE, modifiedAt: 0 });
    // Not zero: `undefined` means "the walk could not tell" and `0` is a
    // legitimate size for an empty file, so the default has to be a real one.
    expect(MEMORY_DEFAULT_SIZE).toBeGreaterThan(0);
  });

  it("creates the directories above a file, so a fixture stays short", () => {
    const tree = treeWith("/videos/Season 1/Episode 1.mkv");
    expect(tree.locations).toEqual([
      "/videos",
      "/videos/Season 1",
      "/videos/Season 1/Episode 1.mkv",
    ]);
    expect(tree.get("/videos/Season 1")?.kind).toBe("directory");
  });

  it("keeps the caller's size and timestamp when they are given", () => {
    const tree = new MemoryFileTree();
    const node = tree.addPath("/a.mkv", { size: 12, modifiedAt: 1700000000000 });
    expect(node).toMatchObject({ size: 12, modifiedAt: 1700000000000 });
  });

  it("takes a location literally, beyond stripping a trailing separator", () => {
    // No `~` expansion, no `..` collapsing, no separator rewriting: a fake that
    // did any of those would make a test pass against a caller bug that the real
    // platform would refuse.
    const tree = treeWith("/videos/../secrets/a.mkv", "~/Videos/b.mkv");
    expect(tree.has("/videos/../secrets/a.mkv")).toBe(true);
    expect(tree.has("~/Videos/b.mkv")).toBe(true);
    // The trailing separator is stripped, so `/videos/` and `/videos` are one
    // location rather than two nodes that a walk would visit twice.
    expect(tree.addFile("/videos/").location).toBe("/videos");
  });

  it("refuses an empty location rather than inventing a root", () => {
    expect(() => new MemoryFileTree().addFile("   ")).toThrow(/cannot be empty/);
  });
});

describe("reading", () => {
  it("lists the direct children only", () => {
    const tree = treeWith("/videos/Season 1/Episode 1.mkv", "/videos/Cover.jpg");
    expect(tree.childrenOf("/videos").map((node) => node.location)).toEqual([
      "/videos/Cover.jpg",
      "/videos/Season 1",
    ]);
    // A grandchild's remainder contains a separator, which is what "direct" means
    // here — the guard that stops a walk flattening the whole tree.
    expect(tree.childrenOf("/videos").map((node) => node.location)).not.toContain(
      "/videos/Season 1/Episode 1.mkv",
    );
  });

  it("lists every file under a directory at any depth, and no directories", () => {
    const tree = treeWith("/videos/Season 1/Episode 1.mkv", "/videos/Cover.jpg");
    expect(tree.filesUnder("/videos").map((node) => node.location)).toEqual([
      "/videos/Cover.jpg",
      "/videos/Season 1/Episode 1.mkv",
    ]);
    expect(tree.files().map((node) => node.location)).toEqual([
      "/videos/Cover.jpg",
      "/videos/Season 1/Episode 1.mkv",
    ]);
  });

  it("does not treat a sibling with a shared prefix as a child", () => {
    // `startsWith("/videos/")` is not enough on its own for a naive
    // implementation, and getting this wrong is how `/videos-2` ends up inside
    // `/videos` — the same whole-segment rule the web root registry asserts.
    const tree = treeWith("/videos/a.mkv", "/videos-2/b.mkv");
    expect(tree.filesUnder("/videos").map((node) => node.location)).toEqual(["/videos/a.mkv"]);
  });

  it("sorts in byte order, so the same fixture yields the same sequence anywhere", () => {
    // Not `localeCompare`: a locale-dependent order would make two machines
    // disagree about a fixture, which is exactly what `internal/ordering.ts`
    // exists to avoid.
    const tree = treeWith("/videos/b.mkv", "/videos/A.mkv", "/videos/a.mkv");
    expect(tree.files().map((node) => node.location)).toEqual([
      "/videos/A.mkv",
      "/videos/a.mkv",
      "/videos/b.mkv",
    ]);
    expect(compareLocations("/videos/a.mkv", "/videos/a.mkv")).toBe(0);
    expect(compareLocations("/a", "/b")).toBe(-1);
    expect(compareLocations("/b", "/a")).toBe(1);
  });

  it("counts every node, including directories", () => {
    const tree = treeWith("/videos/a.mkv");
    // Two: the directory `addPath` created, and the file.
    expect(tree.size).toBe(2);
  });
});

describe("removing", () => {
  it("removes a file and leaves its directory alone", () => {
    const tree = treeWith("/videos/a.mkv", "/videos/b.mkv");
    expect(tree.remove("/videos/a.mkv")).toBe(1);
    expect(tree.has("/videos/a.mkv")).toBe(false);
    expect(tree.has("/videos")).toBe(true);
  });

  it("removes a directory's whole subtree", () => {
    const tree = treeWith("/videos/Season 1/Episode 1.mkv", "/videos/Season 1/Episode 2.mkv");
    expect(tree.remove("/videos/Season 1")).toBe(3);
    expect(tree.files()).toEqual([]);
    expect(tree.has("/videos")).toBe(true);
  });

  it("removing the root yields nothing, which is the unmounted drive", () => {
    // How a test expresses "the folder is not reachable": the walk then yields
    // nothing rather than throwing, which is exactly the case the scanner's
    // missing-mark rule exists for.
    const tree = treeWith("/videos/Season 1/Episode 1.mkv");
    tree.remove("/videos");
    expect(tree.filesUnder("/videos")).toEqual([]);
    expect(tree.has("/videos")).toBe(false);
  });

  it("removing something that is not there removes nothing", () => {
    const tree = treeWith("/videos/a.mkv");
    expect(tree.remove("/elsewhere")).toBe(0);
    expect(tree.size).toBe(2);
  });

  it("clear empties the tree", () => {
    const tree = treeWith("/videos/a.mkv");
    tree.clear();
    expect(tree.locations).toEqual([]);
    expect(tree.size).toBe(0);
  });
});
