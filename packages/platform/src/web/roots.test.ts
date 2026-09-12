/**
 * `DirectoryRoots` — how a browser folder handle gets a location, and how a
 * location gets its handle back.
 *
 * Two things here are security-relevant rather than bookkeeping:
 *
 *  1. **The minted location is built from a name the handle reports**, so this is
 *     the one place a hostile or broken handle could put `..` or a separator into
 *     a location that every item *under* it inherits. The tests below feed it
 *     names a real filesystem cannot produce and assert what comes out.
 *  2. **`resolve` is a descent, not a concatenation.** A location that does not
 *     name a real entry must come back `undefined` — never a handle from another
 *     folder, which is what a prefix-only lookup returns for
 *     `/@luma-fsa/Videos2/x` when `/@luma-fsa/Videos` is registered.
 */

import { describe, expect, it } from "vitest";
import { isSinglePathSegment } from "../security/paths";
import { DirectoryRoots, WEB_ROOT_PREFIX } from "./roots";
import { FakeDirectory, file, folder } from "./testing/handles";

function tree(): { roots: DirectoryRoots; videos: FakeDirectory; episode: ReturnType<typeof file> } {
  const episode = file("Episode 1.mkv");
  const videos = folder("Videos", folder("Season 1", episode));
  const roots = new DirectoryRoots();
  roots.register(videos);
  return { roots, videos, episode };
}

describe("register", () => {
  it("mints a path-shaped location under the documented prefix", () => {
    const { roots } = tree();
    const [root] = roots.locations;
    expect(root).toBe(`${WEB_ROOT_PREFIX}/Videos`);
    // Path-shaped on purpose: `librarySourceFromLocation` stores only `file:`,
    // `http:` and `https:`, so a root with a scheme would make every file under
    // it unstorable and the scan would report the whole folder as skipped.
    expect(root?.startsWith("/")).toBe(true);
    expect(root).not.toContain(":");
  });

  it("keeps registration order, so a sidebar renders the folders as they were added", () => {
    const roots = new DirectoryRoots();
    roots.register(folder("Zebra"));
    roots.register(folder("Alpha"));
    expect(roots.locations).toEqual([`${WEB_ROOT_PREFIX}/Zebra`, `${WEB_ROOT_PREFIX}/Alpha`]);
  });

  it("gives a second folder of the same name its own root rather than merging them", () => {
    // `~/Videos` and `~/Backup/Videos`. Merging the two locations would merge two
    // folder identities, and `isInsideFolder` would then scope a scan to the
    // wrong tree — one folder's files marked missing because the other was
    // scanned.
    const roots = new DirectoryRoots();
    const first = roots.register(folder("Videos"));
    const second = roots.register(folder("Videos"));
    expect(first).toBe(`${WEB_ROOT_PREFIX}/Videos`);
    expect(second).toBe(`${WEB_ROOT_PREFIX}/Videos (1)`);
    expect(roots.locations).toHaveLength(2);
    expect(roots.rootFor(first)).not.toBe(roots.rootFor(second));
  });

  it("replaces a name that is not a single path component instead of using it", () => {
    // A handle reporting `..` would otherwise mint `/@luma-fsa/..`, and every
    // location joined under it would sit above the folder the user granted —
    // and a location becomes an item's *identity*, so the damage is a library
    // row pointing outside the tree it claims to belong to.
    const hostile = ["..", ".", "a/b", "a\\b", "", " ", " Videos", "Episode 1.mkv "];
    const roots = new DirectoryRoots();

    for (const name of hostile) {
      expect(isSinglePathSegment(name)).toBe(false);
      const location = roots.register(folder(name));
      // Nothing that a join or a traversal could use survives into the location:
      // exactly one segment after the prefix, and no traversal in it.
      const tail = location.slice(`${WEB_ROOT_PREFIX}/`.length);
      expect(isSinglePathSegment(tail)).toBe(true);
    }

    // The refused names are not lost: each got a root of its own, which is what
    // keeps two user-picked folders from becoming one identity.
    expect(roots.locations).toHaveLength(hostile.length);
    expect(new Set(roots.locations).size).toBe(hostile.length);
  });

  it("suffixes a fallback name too, so two refused names are still two roots", () => {
    const roots = new DirectoryRoots();
    const first = roots.register(folder("../A"));
    const second = roots.register(folder("../B"));
    expect(first).toBe(`${WEB_ROOT_PREFIX}/folder`);
    expect(second).toBe(`${WEB_ROOT_PREFIX}/folder (1)`);
    expect(roots.rootFor(first)).not.toBe(roots.rootFor(second));
  });
});

describe("rootFor", () => {
  it("answers only for the root it was handed", () => {
    const { roots, videos } = tree();
    expect(roots.rootFor(`${WEB_ROOT_PREFIX}/Videos`)).toBe(videos);
    // A *location under* a root is not a root: `walk` is given a root and
    // descends from it.
    expect(roots.rootFor(`${WEB_ROOT_PREFIX}/Videos/Season 1`)).toBeUndefined();
    expect(roots.rootFor(`${WEB_ROOT_PREFIX}/Music`)).toBeUndefined();
    expect(roots.rootFor("")).toBeUndefined();
  });
});

describe("resolve", () => {
  it("walks a location back to the handle that holds it", async () => {
    const { roots, videos, episode } = tree();
    const root = `${WEB_ROOT_PREFIX}/Videos`;

    expect(await roots.resolve(root)).toBe(videos);
    expect(await roots.resolve(`${root}/Season 1`)).toBe(videos.child("Season 1"));
    expect(await roots.resolve(`${root}/Season 1/Episode 1.mkv`)).toBe(episode);
  });

  it("answers undefined for a location no registered root contains", async () => {
    const { roots } = tree();
    expect(await roots.resolve(`${WEB_ROOT_PREFIX}/Videos/Season 2/x.mkv`)).toBeUndefined();
    // The folder was added in another session: the registry is per-session by
    // design (see the header), so there is no handle to find and the caller
    // reports "add it again" rather than retrying.
    expect(await roots.resolve(`${WEB_ROOT_PREFIX}/Music/a.flac`)).toBeUndefined();
    expect(await roots.resolve("/home/ana/a.mkv")).toBeUndefined();
  });

  it("matches whole segments, so a sibling folder is not swallowed by a prefix", async () => {
    // The bug a `startsWith(root)` lookup has: `Videos2` starts with `Videos`.
    // Playback would open a different file than the row the user clicked.
    const roots = new DirectoryRoots();
    roots.register(folder("Videos", file("a.mkv")));
    expect(await roots.resolve(`${WEB_ROOT_PREFIX}/Videos2/a.mkv`)).toBeUndefined();
  });

  it("stops at a segment that is not a directory rather than descending through it", async () => {
    const { roots } = tree();
    expect(
      await roots.resolve(`${WEB_ROOT_PREFIX}/Videos/Season 1/Episode 1.mkv/nested`),
    ).toBeUndefined();
  });

  it("cannot be walked out of the root with traversal segments", async () => {
    // Each segment is looked up *by exact name* in the directory the descent is
    // standing in, so `..` is a request for an entry named `..` — which no real
    // directory reports, and which the walk refuses to build even if one did
    // (`security/paths.ts`). Every handle that comes back is an entry inside the
    // granted folder.
    const { roots } = tree();
    const root = `${WEB_ROOT_PREFIX}/Videos`;
    expect(await roots.resolve(`${root}/../Music/a.flac`)).toBeUndefined();
    expect(await roots.resolve(`${root}/Season 1/../../etc/passwd`)).toBeUndefined();
    expect(await roots.resolve(`${root}/./Season 1`)).toBeUndefined();
    expect(await roots.resolve(`${root}Extra/Season 1`)).toBeUndefined();
  });

  it("tolerates empty segments, which a doubled separator produces", async () => {
    // A doubled separator is a normalisation difference, not a traversal: there
    // is no segment there to look up.
    const { roots, episode } = tree();
    const root = `${WEB_ROOT_PREFIX}/Videos`;
    expect(await roots.resolve(`${root}//Season 1//Episode 1.mkv`)).toBe(episode);
  });

  it("answers undefined for an entry the folder no longer holds", async () => {
    // The same shape as "the user moved the file": the root is still registered,
    // the path is still well-formed, and there is nothing there.
    const moved = folder("Videos", folder("Season 1"));
    const other = new DirectoryRoots();
    other.register(moved);
    expect(await other.resolve(`${WEB_ROOT_PREFIX}/Videos/Season 1/Episode 1.mkv`)).toBeUndefined();
  });
});

describe("clear", () => {
  it("forgets every handle, which is what dispose needs", async () => {
    const { roots } = tree();
    roots.clear();
    expect(roots.locations).toEqual([]);
    expect(roots.rootFor(`${WEB_ROOT_PREFIX}/Videos`)).toBeUndefined();
    expect(await roots.resolve(`${WEB_ROOT_PREFIX}/Videos/Season 1`)).toBeUndefined();
    // Nothing else is left behind: registering again starts from the plain name
    // rather than colliding with a root that is gone.
    expect(roots.register(folder("Videos"))).toBe(`${WEB_ROOT_PREFIX}/Videos`);
  });
});
