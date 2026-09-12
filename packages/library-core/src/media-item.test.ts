/**
 * Identity is the property this package is built on, so these tests are written
 * to falsify it rather than to restate it: most of them feed two *different
 * spellings of one file* and assert one item, and then feed two genuinely
 * different files and assert two.
 */

import { describe, expect, it } from "vitest";
import {
  EMPTY_TRACKS,
  filePathSource,
  type MediaSource,
  type ProbeResult,
  type VideoTrack,
} from "@luma/media-core";
import { createManualClock } from "./clock";
import {
  canonicalFilePath,
  canonicalLocation,
  canonicalUrl,
  createLibraryItem,
  factsEqual,
  factsFromProbe,
  isLibrarySource,
  isMissing,
  itemTitle,
  libraryItemIdFor,
  librarySourceFromLocation,
  markItemMissing,
  markItemPresent,
  mergeFavourite,
  mergeScannedItem,
  type LibraryItem,
  type LibraryItemDraft,
  type LibrarySource,
  type LibrarySourceInit,
  type MediaFacts,
} from "./media-item";

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`The test expected an element at index ${index}`);
  return value;
}

/** The library's own constructor, with the `undefined` case made loud. */
function sourceOf(
  location: string,
  init: LibrarySourceInit = { origin: "library" },
): LibrarySource {
  const source = librarySourceFromLocation(location, init);
  if (source === undefined) throw new Error(`The test expected ${location} to be storable`);
  return source;
}

function draft(source: LibrarySource, overrides: Partial<LibraryItemDraft> = {}): LibraryItemDraft {
  return {
    source,
    metadata: { title: "Movie" },
    facts: facts({}),
    ...overrides,
  };
}

function facts(overrides: Partial<MediaFacts>): MediaFacts {
  return {
    probedAt: 0,
    videoTrackCount: 1,
    audioTrackCount: 1,
    subtitleTrackCount: 0,
    chapterCount: 0,
    hasArtwork: false,
    ...overrides,
  };
}

function itemAt(location: string, overrides: Partial<LibraryItem> = {}): LibraryItem {
  return { ...createLibraryItem(draft(sourceOf(location)), () => 100), ...overrides };
}

function probeResult(
  file: Partial<ProbeResult["info"]["file"]> = {},
  tracks = EMPTY_TRACKS,
): ProbeResult {
  return {
    info: {
      metadata: { title: "Movie" },
      file: { filename: "movie.mkv", duration: 100, ...file },
      partial: false,
      warnings: [],
    },
    tracks,
  };
}

function videoTrack(overrides: Partial<VideoTrack> = {}): VideoTrack {
  return {
    id: "v0",
    type: "video",
    index: 0,
    isDefault: true,
    isForced: false,
    dynamicRange: "sdr",
    ...overrides,
  };
}

// --- Canonicalisation ------------------------------------------------------

describe("canonicalFilePath", () => {
  it.each([
    ["~/Videos/./a.mkv", "~/Videos/a.mkv"],
    ["~/Videos/sub/../a.mkv", "~/Videos/a.mkv"],
    ["/media/videos/", "/media/videos"],
    ["C:\\Media\\a.mkv", "C:/Media/a.mkv"],
    ["c:/Media/a.mkv", "C:/Media/a.mkv"],
    ["/media//videos///a.mkv", "/media/videos/a.mkv"],
    ["/../a.mkv", "/a.mkv"],
    ["  /media/a.mkv  ", "/media/a.mkv"],
  ])("canonicalises %s", (input, expected) => {
    expect(canonicalFilePath(input)).toBe(expected);
  });

  it("keeps a UNC path distinct from a local path of the same name", () => {
    // `//server/share/a.mkv` is a network share; `/server/share/a.mkv` is a
    // directory on this machine. Collapsing the leading `//` merges two files.
    expect(canonicalFilePath("//server/share/a.mkv")).toBe("//server/share/a.mkv");
    expect(canonicalFilePath("//server/share/a.mkv")).not.toBe(
      canonicalFilePath("/server/share/a.mkv"),
    );
  });

  it("reads a file:// URL as the path it names", () => {
    expect(canonicalFilePath("file:///home/ana/a.mkv")).toBe("/home/ana/a.mkv");
    expect(canonicalFilePath("file:///C:/Media/a.mkv")).toBe("C:/Media/a.mkv");
    expect(canonicalFilePath("file://server/share/a.mkv")).toBe("//server/share/a.mkv");
  });

  it("decodes percent escapes, and survives a stray percent", () => {
    expect(canonicalFilePath("file:///home/ana/My%20Film.mkv")).toBe("/home/ana/My Film.mkv");
    expect(canonicalFilePath("file:///home/ana/100%.mkv")).toBe("/home/ana/100%.mkv");
  });

  it("preserves case unless the caller opts in", () => {
    // On a case-sensitive filesystem `A.mkv` and `a.mkv` are two files, and
    // merging them is unrecoverable.
    expect(canonicalFilePath("/Media/A.mkv")).toBe("/Media/A.mkv");
    expect(canonicalFilePath("/Media/A.mkv", { caseInsensitive: true })).toBe("/media/a.mkv");
  });

  it("maps an empty or blank path to the empty string rather than to a root", () => {
    expect(canonicalFilePath("")).toBe("");
    expect(canonicalFilePath("   ")).toBe("");
  });
});

describe("canonicalUrl", () => {
  it("drops the fragment, because it never reaches the server", () => {
    expect(canonicalUrl("https://example.com/a.mkv#t=30")).toBe("https://example.com/a.mkv");
  });

  it("keeps the query string, because it selects the resource", () => {
    // A signed URL and a format-negotiating CDN both put meaning in the query;
    // stripping it merges two genuinely different streams.
    expect(canonicalUrl("https://cdn.example.com/v.mp4?token=abc")).toBe(
      "https://cdn.example.com/v.mp4?token=abc",
    );
  });

  it("lowercases the host and drops a default port", () => {
    expect(canonicalUrl("HTTPS://Example.COM:443/a.mkv")).toBe("https://example.com/a.mkv");
  });

  it("returns an unparseable value verbatim so the caller can report it", () => {
    expect(canonicalUrl("not a url")).toBe("not a url");
  });
});

describe("canonicalLocation", () => {
  it("refuses sources that cannot survive a reload", () => {
    const blob: MediaSource = {
      kind: "blob",
      scheme: "blob",
      origin: "drop",
      id: "blob:1",
      displayName: "a.mkv",
      extension: "mkv",
      name: "a.mkv",
      blob: new Blob([]),
    };
    const memory: MediaSource = {
      kind: "memory",
      scheme: "memory",
      origin: "external",
      id: "memory:1",
      displayName: "b.mkv",
      extension: "mkv",
      data: new Uint8Array(),
    };
    const handle: MediaSource = {
      kind: "handle",
      scheme: "handle",
      origin: "picker",
      id: "handle:1",
      displayName: "c.mkv",
      extension: "mkv",
      name: "c.mkv",
      // Never called: the point of the test is that this source has no location
      // a later session could reopen, so nothing here is ever resolved.
      handle: {
        kind: "file",
        name: "c.mkv",
        getFile: () => Promise.reject(new Error("not called")),
      },
    };

    expect(canonicalLocation(blob)).toBeUndefined();
    expect(canonicalLocation(memory)).toBeUndefined();
    expect(canonicalLocation(handle)).toBeUndefined();
    expect(isLibrarySource(blob)).toBe(false);
  });

  it("resolves a playlist-entry wrapper to the file it points at", () => {
    const inner = filePathSource("/media/a.mkv", { origin: "library" });
    const wrapped: MediaSource = {
      kind: "playlist-entry",
      origin: "playlist",
      id: "entry:1",
      displayName: "a.mkv",
      extension: "mkv",
      target: inner,
      index: 0,
      title: "A",
    };

    // The wrapper is a UI shape, not an identity: the library must key the file
    // itself, or a playlist entry and the library row would be two items.
    expect(canonicalLocation(wrapped)).toBe("/media/a.mkv");
    expect(isLibrarySource(wrapped)).toBe(true);
  });
});

// --- The one constructor ---------------------------------------------------

describe("librarySourceFromLocation", () => {
  it("gives two spellings of one path the same identity", () => {
    const a = sourceOf("/home/ana/Videos/sub/../a.mkv");
    const b = sourceOf("file:///home/ana/Videos/a.mkv", { origin: "drop" });

    expect(libraryItemIdFor(a)).toBe(libraryItemIdFor(b));
  });

  it("does not expand `~`, because it names a different file on every machine", () => {
    // A synced playlist's `~/Videos/a.mkv` must not silently become the opening
    // user's home directory. The platform layer resolves it before this point.
    expect(canonicalFilePath("~/Videos/a.mkv")).toBe("~/Videos/a.mkv");
    expect(libraryItemIdFor(sourceOf("~/Videos/a.mkv"))).not.toBe(
      libraryItemIdFor(sourceOf("/home/ana/Videos/a.mkv")),
    );
  });

  it("keeps two differently-cased paths apart", () => {
    expect(libraryItemIdFor(sourceOf("/Media/A.mkv"))).not.toBe(
      libraryItemIdFor(sourceOf("/Media/a.mkv")),
    );
  });

  it("merges them when the folder is known to be case-insensitive", () => {
    const a = sourceOf("/Media/A.mkv", { origin: "library", caseInsensitive: true });
    const b = sourceOf("/media/a.mkv", { origin: "library", caseInsensitive: true });
    expect(libraryItemIdFor(a)).toBe(libraryItemIdFor(b));
  });

  it("refuses a scheme Luma will not open rather than classifying it as http", () => {
    // Classifying `javascript:` as an ordinary URL is how a scheme check gets
    // bypassed.
    expect(librarySourceFromLocation("javascript:alert(1)", { origin: "library" })).toBeUndefined();
    expect(librarySourceFromLocation("data:text/html,<b>", { origin: "library" })).toBeUndefined();
    expect(librarySourceFromLocation("vbscript:x", { origin: "library" })).toBeUndefined();
  });

  it("refuses an empty location", () => {
    expect(librarySourceFromLocation("", { origin: "library" })).toBeUndefined();
    expect(librarySourceFromLocation("   ", { origin: "library" })).toBeUndefined();
  });

  it("builds a URL source for http and https", () => {
    expect(sourceOf("https://example.com/a.mkv", { origin: "url" }).kind).toBe("url");
    expect(sourceOf("https://example.com/a.mkv", { origin: "url" }).id.startsWith("url:")).toBe(
      true,
    );
  });

  it("carries the scan fingerprint onto the source it builds", () => {
    // The scan records these before probing, and the cache key reads them.
    const source = sourceOf("/media/a.mkv", { origin: "library", size: 2_048, modifiedAt: 900 });
    expect(source.size).toBe(2_048);
    expect(source.modifiedAt).toBe(900);
  });
});

// --- Construction and merging ----------------------------------------------

describe("createLibraryItem", () => {
  it("uses the media identity as the row id, so there is one key space", () => {
    const item = createLibraryItem(draft(sourceOf("/media/a.mkv")), createManualClock(1_000).now);

    expect(item.id).toBe(item.mediaId);
    expect(item.id).toBe(libraryItemIdFor(sourceOf("/media/a.mkv")));
    expect(item.addedAt).toBe(1_000);
    expect(item.updatedAt).toBe(1_000);
    expect(item.favourite).toBe(false);
    expect(item.missingAt).toBeUndefined();
  });

  it("classifies by extension first, because an image has no tracks", () => {
    const item = createLibraryItem(
      draft(sourceOf("/media/cover.jpg"), {
        facts: facts({ videoTrackCount: 1, audioTrackCount: 0 }),
      }),
      () => 0,
    );

    // A JPEG stored as a video row is a card that cannot be played.
    expect(item.kind).toBe("image");
  });

  it("falls back to the track counts when the extension says nothing", () => {
    const audio = draft(sourceOf("/media/track.bin"), {
      facts: facts({ videoTrackCount: 0, audioTrackCount: 2 }),
    });
    expect(createLibraryItem(audio, () => 0).kind).toBe("audio");
    expect(createLibraryItem(draft(sourceOf("/media/other.bin")), () => 0).kind).toBe("video");
  });
});

describe("mergeScannedItem", () => {
  it("returns the same object when the probe found nothing new", () => {
    // The scanner decides whether to write at all by referential equality, so a
    // copy here means every scan of an untouched folder rewrites every row.
    const item = itemAt("/media/a.mkv", { facts: facts({ probedAt: 1 }) });
    const same = mergeScannedItem(
      item,
      draft(item.source, { facts: facts({ probedAt: 2 }) }),
      () => 9_999,
    );

    expect(same).toBe(item);
    expect(same.updatedAt).toBe(item.updatedAt);
  });

  it("bumps updatedAt when the file itself changed", () => {
    const item = itemAt("/media/a.mkv", { facts: facts({ size: 10 }) });
    const merged = mergeScannedItem(
      item,
      draft(item.source, { facts: facts({ size: 20 }) }),
      () => 5_000,
    );

    expect(merged).not.toBe(item);
    expect(merged.updatedAt).toBe(5_000);
    expect(merged.facts.size).toBe(20);
  });

  it("keeps the user's data and takes the file's", () => {
    const item = itemAt("/media/a.mkv", {
      addedAt: 10,
      favourite: true,
      folderId: "folder:1",
      facts: facts({ size: 10 }),
    });
    const merged = mergeScannedItem(
      item,
      draft(item.source, { metadata: { title: "Renamed" }, facts: facts({ size: 20 }) }),
      () => 5_000,
    );

    expect(merged.addedAt).toBe(10);
    expect(merged.favourite).toBe(true);
    // The draft named no folder, so the attribution the last scan recorded stays.
    expect(merged.folderId).toBe("folder:1");
    expect(merged.metadata.title).toBe("Renamed");
  });

  it("clears the missing mark when the file is seen again", () => {
    const item = itemAt("/media/a.mkv", { missingAt: 400, facts: facts({ size: 10 }) });
    const merged = mergeScannedItem(item, draft(item.source), () => 5_000);

    // `unchanged` is false because the row was marked missing, so a write happens.
    expect(merged.missingAt).toBeUndefined();
    expect(isMissing(merged)).toBe(false);
  });
});

describe("markItemMissing / markItemPresent", () => {
  it("marks without deleting anything", () => {
    const item = itemAt("/media/a.mkv");
    const missing = markItemMissing(item, createManualClock(500).now);

    expect(isMissing(missing)).toBe(true);
    expect(missing.missingAt).toBe(500);
    expect(missing.addedAt).toBe(100);
    expect(missing.facts).toBe(item.facts);
    expect(missing.favourite).toBe(item.favourite);
  });

  it("is idempotent in both directions", () => {
    const missing = markItemMissing(itemAt("/media/a.mkv"), () => 500);
    expect(markItemMissing(missing, () => 900)).toBe(missing);

    const present = markItemPresent(missing, () => 900);
    expect(present.missingAt).toBeUndefined();
    expect(markItemPresent(present, () => 1_000)).toBe(present);
  });
});

describe("mergeFavourite", () => {
  it("returns the same object when the flag did not change", () => {
    const item = itemAt("/media/a.mkv");

    // A no-op write that allocates makes every row in the grid look new.
    expect(mergeFavourite(item, false, 900)).toBe(item);

    const starred = mergeFavourite(item, true, 900);
    expect(starred.favourite).toBe(true);
    expect(starred.updatedAt).toBe(900);
    expect(mergeFavourite(starred, false, 1_000).favourite).toBe(false);
  });
});

// --- Probe summarisation ---------------------------------------------------

describe("factsFromProbe", () => {
  it("keeps the size and timestamp a scan recorded when the probe could not read them", () => {
    // Otherwise the *next* scan never finds a fingerprint and re-probes forever.
    const out = factsFromProbe(
      probeResult({ size: undefined, modifiedAt: undefined }),
      () => 42,
      facts({ size: 2_048, modifiedAt: 700 }),
    );

    expect(out.size).toBe(2_048);
    expect(out.modifiedAt).toBe(700);
    expect(out.probedAt).toBe(42);
  });

  it("prefers what the probe reported", () => {
    const out = factsFromProbe(
      probeResult({ size: 10, modifiedAt: 20 }),
      () => 42,
      facts({ size: 1, modifiedAt: 2 }),
    );
    expect(out.size).toBe(10);
    expect(out.modifiedAt).toBe(20);
  });

  it("does not count an attached picture as a video track, but does count it as artwork", () => {
    const withCover = probeResult(
      {},
      {
        ...EMPTY_TRACKS,
        video: [videoTrack({ id: "v0", isAttachedPicture: true })],
      },
    );
    const out = factsFromProbe(withCover, () => 0);

    expect(out.videoTrackCount).toBe(0);
    expect(out.hasArtwork).toBe(true);
  });

  it("takes artwork from the metadata when the probe supplied it", () => {
    const result: ProbeResult = {
      info: {
        metadata: { title: "Album", artwork: { source: "embedded", mimeType: "image/jpeg" } },
        file: { filename: "track.flac", duration: 200 },
        partial: false,
        warnings: [],
      },
      tracks: EMPTY_TRACKS,
    };
    expect(factsFromProbe(result, () => 0).hasArtwork).toBe(true);
  });

  it("leaves duration absent for a live stream", () => {
    expect(factsFromProbe(probeResult({ duration: undefined }), () => 0).duration).toBeUndefined();
  });

  it("summarises track counts, chapters, resolution, bitrate and container", () => {
    const out = factsFromProbe(
      probeResult(
        { bitrate: 1_500_000 },
        {
          video: [videoTrack({ width: 1920, height: 1080 })],
          audio: [{ id: "a0", type: "audio", index: 1, isDefault: true, isForced: false }],
          subtitle: [
            {
              id: "s0",
              type: "subtitle",
              index: 2,
              isDefault: false,
              isForced: true,
              delivery: "embedded",
              isBitmap: false,
              isNative: false,
            },
          ],
          chapters: [
            { id: "c0", index: 0, title: "One", startTime: 0, endTime: 10 },
            { id: "c1", index: 1, title: "Two", startTime: 10, endTime: 20 },
          ],
        },
      ),
      () => 0,
    );

    expect(out).toMatchObject({
      videoTrackCount: 1,
      audioTrackCount: 1,
      subtitleTrackCount: 1,
      chapterCount: 2,
      width: 1920,
      height: 1080,
      bitrate: 1_500_000,
      container: "matroska",
    });
  });
});

describe("factsEqual", () => {
  it("ignores probedAt, which changes on every probe", () => {
    expect(factsEqual(facts({ probedAt: 1 }), facts({ probedAt: 2 }))).toBe(true);
  });

  it("sees a difference in any field the library renders", () => {
    const base = facts({});
    expect(factsEqual(base, facts({ size: 1 }))).toBe(false);
    expect(factsEqual(base, facts({ width: 1 }))).toBe(false);
    expect(factsEqual(base, facts({ hasArtwork: true }))).toBe(false);
    expect(factsEqual(base, facts({ container: "mp4" }))).toBe(false);
    expect(factsEqual(base, facts({ audioTrackCount: 0 }))).toBe(false);
  });
});

describe("itemTitle", () => {
  it("returns the normalised title, which is never empty after a probe", () => {
    expect(itemTitle(itemAt("/media/a.mkv"))).toBe("Movie");
  });
});

// --- The property the whole module exists for -------------------------------

describe("libraryItemIdFor", () => {
  it("produces one row for a file reached through four spellings", () => {
    const spellings = [
      "/home/ana/Videos/a.mkv",
      "/home/ana/Videos/./a.mkv",
      "/home/ana/Videos/sub/../a.mkv",
      "file:///home/ana/Videos/a.mkv",
    ];
    const ids = new Set(spellings.map((location) => libraryItemIdFor(sourceOf(location))));

    expect(ids.size).toBe(1);
    expect(at([...ids], 0).length).toBeGreaterThan(0);
  });
});
