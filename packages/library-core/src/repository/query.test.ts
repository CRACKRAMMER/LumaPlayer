/**
 * Query shapes and their matchers. The interesting assertions are about *order*:
 * every comparator must be total, because a comparator that returns 0 leaves the
 * order to the backend, and a backend may then return a row on two pages and
 * none on another.
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "../clock";
import {
  createLibraryItem,
  librarySourceFromLocation,
  type LibraryItem,
  type MediaFacts,
} from "../media-item";
import type { HistoryEntry } from "../history";
import type { PlaybackProgress } from "../progress";
import { playlistSummary, type PlaylistSummary } from "../playlist";
import {
  compareHistory,
  compareItems,
  comparePlaylists,
  compareProgress,
  continueWatchingQuery,
  isContinueWatchingRow,
  itemSearchText,
  matchesHistoryQuery,
  matchesItemQuery,
  matchesProgressQuery,
  type LibraryItemSort,
} from "./query";

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`The test expected an element at index ${index}`);
  return value;
}

function facts(overrides: Partial<MediaFacts> = {}): MediaFacts {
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

/** An item built through the library's own constructor. */
function item(
  location: string,
  options: {
    title?: string;
    artist?: string;
    album?: string;
    albumArtist?: string;
    year?: number;
    duration?: number;
    addedAt?: number;
    updatedAt?: number;
    favourite?: boolean;
    folderId?: string;
    missingAt?: number;
    kind?: LibraryItem["kind"];
  } = {},
): LibraryItem {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`The test expected ${location} to be storable`);

  const built = createLibraryItem(
    {
      source,
      metadata: {
        title: options.title ?? location,
        ...(options.artist === undefined ? {} : { artist: options.artist }),
        ...(options.album === undefined ? {} : { album: options.album }),
        ...(options.albumArtist === undefined ? {} : { albumArtist: options.albumArtist }),
        ...(options.year === undefined ? {} : { year: options.year }),
      },
      facts: facts(options.duration === undefined ? {} : { duration: options.duration }),
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.folderId === undefined ? {} : { folderId: options.folderId }),
    },
    createManualClock(0).now,
  );

  return {
    ...built,
    ...(options.addedAt === undefined ? {} : { addedAt: options.addedAt }),
    ...(options.updatedAt === undefined ? {} : { updatedAt: options.updatedAt }),
    ...(options.favourite === undefined ? {} : { favourite: options.favourite }),
    ...(options.missingAt === undefined ? {} : { missingAt: options.missingAt }),
  };
}

function progress(overrides: Partial<PlaybackProgress> = {}): PlaybackProgress {
  return {
    mediaId: "file:1",
    position: 0,
    progress: 0,
    lastPlayedAt: 0,
    finished: false,
    ...overrides,
  };
}

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: "hist:1",
    mediaId: "file:1",
    playedAt: 0,
    title: "Movie",
    completed: false,
    ...overrides,
  };
}

function summary(overrides: Partial<PlaylistSummary> = {}): PlaylistSummary {
  return {
    id: "pl:1",
    name: "List",
    entryCount: 0,
    totalDurationSeconds: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
    // After the spread, because `Partial<T>` makes every field optional *and*
    // `undefined`-able here, and the summary's own `origin` is required.
    origin: overrides.origin ?? "user",
  };
}

/** Apply a comparator to a list, the way every repository does. */
function sorted<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  return [...items].sort(compare);
}

describe("matchesItemQuery", () => {
  it("excludes missing items by default, because the grid shows what is there", () => {
    const present = item("/media/a.mkv");
    const gone = item("/media/b.mkv", { missingAt: 5 });

    expect(matchesItemQuery(present, {})).toBe(true);
    expect(matchesItemQuery(gone, {})).toBe(false);
  });

  it("can ask for missing items only, which backs the 'missing files' view", () => {
    const present = item("/media/a.mkv");
    const gone = item("/media/b.mkv", { missingAt: 5 });

    expect(matchesItemQuery(gone, { missing: "only" })).toBe(true);
    expect(matchesItemQuery(present, { missing: "only" })).toBe(false);
    expect(matchesItemQuery(present, { missing: "include" })).toBe(true);
    expect(matchesItemQuery(gone, { missing: "include" })).toBe(true);
  });

  it("filters by kind, favourite and folder", () => {
    const track = item("/media/a.flac", { kind: "audio", favourite: true, folderId: "folder:1" });

    expect(matchesItemQuery(track, { kind: "audio" })).toBe(true);
    expect(matchesItemQuery(track, { kind: "video" })).toBe(false);
    expect(matchesItemQuery(track, { favourite: true })).toBe(true);
    expect(matchesItemQuery(track, { favourite: false })).toBe(false);
    expect(matchesItemQuery(track, { folderId: "folder:1" })).toBe(true);
    expect(matchesItemQuery(track, { folderId: "folder:2" })).toBe(false);
  });

  it("restricts to a list of ids, which is how a playlist's entries resolve", () => {
    const a = item("/media/a.mkv");
    const b = item("/media/b.mkv");

    expect(matchesItemQuery(a, { mediaIds: [a.id, b.id] })).toBe(true);
    expect(matchesItemQuery(a, { mediaIds: [b.id] })).toBe(false);
    expect(matchesItemQuery(a, { mediaIds: [] })).toBe(false);
  });

  it("searches title, artist, album and album artist, case-insensitively", () => {
    const track = item("/media/a.flac", {
      title: "Nocturne",
      artist: "Ana Marie",
      album: "Night Pieces",
      albumArtist: "Various",
    });

    expect(matchesItemQuery(track, { text: "noct" })).toBe(true);
    expect(matchesItemQuery(track, { text: "ANA" })).toBe(true);
    expect(matchesItemQuery(track, { text: "night pieces" })).toBe(true);
    expect(matchesItemQuery(track, { text: "various" })).toBe(true);
    expect(matchesItemQuery(track, { text: "missing" })).toBe(false);
  });

  it("normalises the needle and ignores a blank one", () => {
    // A search box holding only whitespace must show the library, not nothing.
    const movie = item("/media/a.mkv", { title: "A  Movie" });
    expect(matchesItemQuery(movie, { text: "   " })).toBe(true);
    expect(matchesItemQuery(movie, { text: "  a movie " })).toBe(true);
  });

  it("does not match on a field the user cannot see in the row", () => {
    // Matching `metadata.raw` would surface rows whose visible text contains
    // nothing the user typed, which reads as a broken search.
    const movie = item("/media/a.mkv", { title: "Holiday" });
    expect(itemSearchText(movie)).toBe("holiday");
    expect(
      matchesItemQuery(
        { ...movie, metadata: { ...movie.metadata, raw: { comment: "secret" } } },
        { text: "secret" },
      ),
    ).toBe(false);
  });

  it("combines filters as a conjunction", () => {
    const track = item("/media/a.flac", { kind: "audio", favourite: true, title: "Song" });
    expect(matchesItemQuery(track, { kind: "audio", favourite: true, text: "song" })).toBe(true);
    expect(matchesItemQuery(track, { kind: "audio", favourite: false, text: "song" })).toBe(false);
  });
});

describe("compareItems", () => {
  it("orders by addition, both ways", () => {
    const older = item("/media/a.mkv", { addedAt: 100 });
    const newer = item("/media/b.mkv", { addedAt: 200 });

    expect(
      sorted([older, newer], (a, b) => compareItems(a, b, "added-desc")).map((value) => value.id),
    ).toEqual([newer.id, older.id]);
    expect(
      sorted([older, newer], (a, b) => compareItems(a, b, "added-asc")).map((value) => value.id),
    ).toEqual([older.id, newer.id]);
  });

  it("orders titles naturally, so Episode 2 precedes Episode 10", () => {
    // A plain string sort puts "Episode 10" before "Episode 2", which turns an
    // episode list into a mess.
    const two = item("/media/2.mkv", { title: "Episode 2" });
    const ten = item("/media/10.mkv", { title: "Episode 10" });

    expect(sorted([ten, two], (a, b) => compareItems(a, b, "title-asc"))).toEqual([two, ten]);
    expect(sorted([two, ten], (a, b) => compareItems(a, b, "title-desc"))).toEqual([ten, two]);
  });

  it("orders titles case-insensitively, so 'apple' and 'Apple' do not split the list", () => {
    const lower = item("/media/a.mkv", { title: "apple" });
    const upper = item("/media/A.mkv", { title: "Apple" });
    const sortedTitles = sorted([upper, lower], (a, b) => compareItems(a, b, "title-asc"));

    expect(sortedTitles.length).toBe(2);
    // Whichever order the collator picks, it must be the same for both inputs.
    expect(
      sorted([lower, upper], (a, b) => compareItems(a, b, "title-asc")).map((value) => value.id),
    ).toEqual(sortedTitles.map((value) => value.id));
  });

  it("orders by updated, year and duration, treating a missing value as zero", () => {
    const short = item("/media/a.mkv", { duration: 60, updatedAt: 1 });
    const long = item("/media/b.mkv", { duration: 7_200, updatedAt: 2, year: 1999 });
    const unknown = item("/media/c.mkv");

    expect(sorted([short, long], (a, b) => compareItems(a, b, "duration-desc"))[0]).toBe(long);
    expect(sorted([short, long], (a, b) => compareItems(a, b, "updated-desc"))[0]).toBe(long);
    expect(sorted([unknown, long], (a, b) => compareItems(a, b, "year-desc"))[0]).toBe(long);
  });

  it("is a total order for every sort, which is what keeps pages from overlapping", () => {
    // The bug this catches: a scan writes a batch with one `addedAt`, and a
    // backend is then free to return those rows in a different order per page.
    const items = [
      item("/media/a.mkv", { addedAt: 5, updatedAt: 5, duration: 10, title: "Same" }),
      item("/media/b.mkv", { addedAt: 5, updatedAt: 5, duration: 10, title: "Same" }),
      item("/media/c.mkv", { addedAt: 5, updatedAt: 5, duration: 10, title: "Same" }),
    ];
    const sorts: LibraryItemSort[] = [
      "added-desc",
      "added-asc",
      "title-asc",
      "title-desc",
      "updated-desc",
      "year-desc",
      "duration-desc",
      "kind-asc",
    ];

    for (const sort of sorts) {
      const once = sorted(items, (a, b) => compareItems(a, b, sort)).map((value) => value.id);
      const twice = sorted([...items].reverse(), (a, b) => compareItems(a, b, sort)).map(
        (value) => value.id,
      );
      expect(once).toEqual(twice);
      expect(new Set(once).size).toBe(3);
    }
  });
});

describe("matchesProgressQuery", () => {
  it("selects unfinished rows, which is what Continue Watching asks for", () => {
    expect(matchesProgressQuery(progress({ finished: false }), { finished: false })).toBe(true);
    expect(matchesProgressQuery(progress({ finished: true }), { finished: false })).toBe(false);
    expect(matchesProgressQuery(progress({ finished: true }), {})).toBe(true);
  });

  it("drops rows with no duration when asked, so a live stream is not resume-able", () => {
    expect(matchesProgressQuery(progress({ position: 500 }), { requireDuration: true })).toBe(
      false,
    );
    expect(
      matchesProgressQuery(progress({ position: 500, duration: 0 }), { requireDuration: true }),
    ).toBe(false);
    expect(
      matchesProgressQuery(progress({ position: 500, duration: 100 }), { requireDuration: true }),
    ).toBe(true);
  });

  it("uses the two not-started windows as a disjunction, mirroring min()", () => {
    // `position > min(absolute, ratio * duration)` is the same as "past the
    // absolute window OR past the proportional one"; SQL can express the second
    // form and not the first.
    const query = { minPositionSeconds: 15, minProgressRatio: 0.02 };

    // Past the ratio, not the absolute window: a 3-hour film, 4 minutes in.
    expect(matchesProgressQuery(progress({ position: 240, duration: 10_800 }), query)).toBe(true);
    // Past neither: 10 seconds in.
    expect(matchesProgressQuery(progress({ position: 10, duration: 10_800 }), query)).toBe(false);
    // Past the absolute window only, because there is no duration to take a
    // ratio of — an unprobed row with a real position.
    expect(matchesProgressQuery(progress({ position: 20 }), query)).toBe(true);
  });

  it("applies no window at all when only one of the two fields is present", () => {
    // A caller that names one window is asking for that one; the other would
    // have to be invented.
    expect(
      matchesProgressQuery(progress({ position: 1, duration: 100 }), { minPositionSeconds: 15 }),
    ).toBe(true);
    expect(
      matchesProgressQuery(progress({ position: 1, duration: 100 }), { minProgressRatio: 0.5 }),
    ).toBe(true);
  });

  it("restricts to a list of media ids", () => {
    expect(matchesProgressQuery(progress({ mediaId: "file:1" }), { mediaIds: ["file:1"] })).toBe(
      true,
    );
    expect(matchesProgressQuery(progress({ mediaId: "file:1" }), { mediaIds: ["file:2"] })).toBe(
      false,
    );
  });
});

describe("continueWatchingQuery", () => {
  it("is the query every surface builds, so the rule lives in one place", () => {
    const query = continueWatchingQuery();

    expect(query.finished).toBe(false);
    expect(query.requireDuration).toBe(true);
    expect(query.sort).toBe("last-played-desc");
    expect(query.minPositionSeconds).toBeGreaterThan(0);
  });

  it("takes the windows from the configured rules", () => {
    const query = continueWatchingQuery({
      completionThreshold: 0.9,
      nearStartSeconds: 60,
      nearStartRatio: 0.05,
    });
    expect(query.minPositionSeconds).toBe(60);
    expect(query.minProgressRatio).toBe(0.05);
  });

  it("omits the page when the caller did not ask for one", () => {
    expect("page" in continueWatchingQuery()).toBe(false);
    expect(continueWatchingQuery(undefined, { limit: 5 }).page).toEqual({ limit: 5 });
  });

  it("agrees with isContinueWatchingRow on what belongs in the row", () => {
    // Two halves of one rule: the query narrows what storage returns, and
    // `isResumable` has the last word. A row the query selects must not be
    // dropped by the second check, or Continue Watching loses rows silently.
    const rules = { completionThreshold: 0.95, nearStartSeconds: 15, nearStartRatio: 0.02 };
    const query = continueWatchingQuery(rules);
    const rows = [
      progress({ mediaId: "file:1", position: 600, duration: 1_200, progress: 0.5 }),
      progress({ mediaId: "file:2", position: 240, duration: 10_800, progress: 0.02 }),
    ];

    for (const row of rows) {
      expect(matchesProgressQuery(row, query, rules)).toBe(true);
      expect(isContinueWatchingRow(row, rules)).toBe(true);
    }
  });
});

describe("compareProgress", () => {
  it("orders by when it was last played, and by progress", () => {
    const old = progress({ mediaId: "file:1", lastPlayedAt: 1, progress: 0.1 });
    const recent = progress({ mediaId: "file:2", lastPlayedAt: 9, progress: 0.9 });

    expect(compareProgress(recent, old, "last-played-desc")).toBeLessThan(0);
    expect(compareProgress(old, recent, "last-played-asc")).toBeLessThan(0);
    expect(compareProgress(recent, old, "progress-desc")).toBeLessThan(0);
  });

  it("breaks a tie on the media id, so two rows written in one millisecond page cleanly", () => {
    const a = progress({ mediaId: "file:a", lastPlayedAt: 5 });
    const b = progress({ mediaId: "file:b", lastPlayedAt: 5 });

    expect(compareProgress(a, b, "last-played-desc")).toBeLessThan(0);
    expect(compareProgress(b, a, "last-played-desc")).toBeGreaterThan(0);
    expect(compareProgress(a, a, "last-played-desc")).toBe(0);
  });
});

describe("matchesHistoryQuery / compareHistory", () => {
  it("filters by media, and by a time window that is inclusive", () => {
    const played = entry({ mediaId: "file:1", playedAt: 100 });

    expect(matchesHistoryQuery(played, { mediaIds: ["file:1"] })).toBe(true);
    expect(matchesHistoryQuery(played, { mediaIds: ["file:2"] })).toBe(false);
    expect(matchesHistoryQuery(played, { since: 100, until: 100 })).toBe(true);
    expect(matchesHistoryQuery(played, { since: 101 })).toBe(false);
    expect(matchesHistoryQuery(played, { until: 99 })).toBe(false);
  });

  it("orders newest first by default and ties on the entry id", () => {
    const first = entry({ id: "hist:a", playedAt: 5 });
    const second = entry({ id: "hist:b", playedAt: 5 });
    const older = entry({ id: "hist:c", playedAt: 1 });

    const order = sorted([first, older, second], (a, b) => compareHistory(a, b, "played-desc"));
    expect(order.map((value) => value.id)).toEqual(["hist:a", "hist:b", "hist:c"]);
    expect(
      sorted([first, older, second], (a, b) => compareHistory(a, b, "played-asc")).map(
        (value) => value.id,
      ),
    ).toEqual(["hist:c", "hist:a", "hist:b"]);
  });

  it("keeps two plays of one file apart, because history is a log", () => {
    // History stores one row per play; collapsing them is the Recently Played
    // view's job (`recentlyPlayed`), not the query's.
    const a = entry({ id: "hist:a", mediaId: "file:1", playedAt: 1 });
    const b = entry({ id: "hist:b", mediaId: "file:1", playedAt: 2 });

    expect(matchesHistoryQuery(a, {})).toBe(true);
    expect(matchesHistoryQuery(b, {})).toBe(true);
    expect(compareHistory(a, b, "played-desc")).toBeGreaterThan(0);
  });
});

describe("comparePlaylists", () => {
  it("orders by updated, created and name, tying on the id", () => {
    const older = summary({ id: "pl:a", name: "Beta", createdAt: 1, updatedAt: 1 });
    const newer = summary({ id: "pl:b", name: "Alpha", createdAt: 2, updatedAt: 2 });

    expect(comparePlaylists(newer, older, "updated-desc")).toBeLessThan(0);
    expect(comparePlaylists(newer, older, "created-desc")).toBeLessThan(0);
    // "Alpha" precedes "Beta", regardless of which is newer.
    expect(comparePlaylists(newer, older, "name-asc")).toBeLessThan(0);
    expect(comparePlaylists(older, older, "name-asc")).toBe(0);
  });

  it("orders a numeric playlist name naturally, like the item titles do", () => {
    const two = summary({ id: "pl:a", name: "Mix 2" });
    const ten = summary({ id: "pl:b", name: "Mix 10" });

    expect(comparePlaylists(two, ten, "name-asc")).toBeLessThan(0);
  });

  it("is total, so a list of identically-timestamped playlists is stable", () => {
    const a = summary({ id: "pl:a", name: "Same", createdAt: 1, updatedAt: 1 });
    const b = summary({ id: "pl:b", name: "Same", createdAt: 1, updatedAt: 1 });

    expect(
      sorted([b, a], (x, y) => comparePlaylists(x, y, "updated-desc")).map((value) => value.id),
    ).toEqual(["pl:a", "pl:b"]);
  });
});

describe("playlistSummary used as a query row", () => {
  it("carries the fields the comparators read", () => {
    const built = playlistSummary({
      id: "pl:1",
      name: "List",
      entries: [],
      createdAt: 1,
      updatedAt: 2,
      origin: "user",
    });

    expect(at([built], 0).id).toBe("pl:1");
    expect(built.updatedAt).toBe(2);
  });
});
