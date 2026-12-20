/**
 * `IndexedDbLibraryRepository` against the contract.
 *
 * `MemoryLibraryRepository` defines the contract, so the interesting tests here
 * are the ones where this backend could *quietly* disagree with it. Three shapes
 * of that, and each has a test:
 *
 *  - **Order.** This backend sorts with `library-core`'s comparators rather than
 *    an index collation, because IndexedDB cannot express `localeCompare` with
 *    numeric collation or a compound tie-break. So the pages are asserted against
 *    the same comparators applied to the whole set, including a walk through a
 *    sort where every primary key ties.
 *  - **Counting.** `Page.total` is a full pass, while the page itself is a
 *    bounded selection. A `total` that counted the *kept* rows would be right for
 *    a small library and wrong for a big one, which is the worst kind of bug.
 *  - **Atomicity.** The transaction session is write-only, and the buffer is
 *    applied after the caller's callback returns. So a throw writes nothing, and
 *    a read-modify-write inside one write sees what that same write just wrote.
 *
 * The one place where a divergence from the reference is deliberate — which of
 * two simultaneously-played entries survives a history trim — is asserted against
 * *both* implementations, so the divergence is a tested property rather than a
 * claim in a comment.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HISTORY_POLICY,
  MemoryLibraryRepository,
  compareItems,
  createLibraryItem,
  createManualClock,
  createPlaylistDocument,
  libraryFolderFromPath,
  librarySourceFromLocation,
  type HistoryEntry,
  type LibraryFolder,
  type LibraryItem,
  type LibraryTransaction,
  type MediaFacts,
  type PlaybackProgress,
  type PlaylistDocument,
} from "@luma/library-core";
import { isStorageError } from "../../contracts/storage";
import { IndexedDbLibraryRepository } from "./repository";
import { createTransactionBuffer, normaliseRetain } from "./operations";

afterEach(() => {
  vi.restoreAllMocks();
});

const clock = createManualClock(1_000);

// --- Fixtures ---------------------------------------------------------------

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

interface ItemOptions {
  readonly title?: string;
  readonly addedAt?: number;
  readonly updatedAt?: number;
  readonly year?: number;
  readonly duration?: number;
  readonly kind?: LibraryItem["kind"];
  readonly folderId?: string;
  readonly favourite?: boolean;
  readonly missingAt?: number;
}

function item(location: string, options: ItemOptions = {}): LibraryItem {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`The test expected ${location} to be storable`);

  const built = createLibraryItem(
    {
      source,
      metadata: {
        title: options.title ?? location,
        ...(options.year === undefined ? {} : { year: options.year }),
      },
      facts: facts(options.duration === undefined ? {} : { duration: options.duration }),
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.folderId === undefined ? {} : { folderId: options.folderId }),
    },
    clock.now,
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
    position: 600,
    duration: 1_200,
    progress: 0.5,
    lastPlayedAt: 10,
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

function folder(path: string): LibraryFolder {
  const built = libraryFolderFromPath(path, clock.now);
  if (built === undefined) throw new Error(`The test expected ${path} to be a root`);
  return built;
}

function playlist(name: string, locations: readonly string[] = []): PlaylistDocument {
  return createPlaylistDocument(
    { name, items: locations.map((location) => ({ location })) },
    clock.now,
  );
}

function titlesOf(items: readonly LibraryItem[]): string[] {
  return items.map((value) => value.metadata.title);
}

function idsOf<T extends { readonly id: string }>(rows: readonly T[]): string[] {
  return rows.map((row) => row.id);
}

/** A repository over a private database, so no test can see another's rows. */
function repository(): IndexedDbLibraryRepository {
  return new IndexedDbLibraryRepository({ factory: new IDBFactory() });
}

/**
 * Two repositories holding the same one-item library.
 *
 * For the cases where the question is "does this backend still agree with the
 * contract", the answer is the reference implementation's behaviour, not an
 * expectation written out here.
 */
async function pair(
  movie: LibraryItem,
): Promise<{ indexed: IndexedDbLibraryRepository; reference: MemoryLibraryRepository }> {
  const indexed = repository();
  const reference = new MemoryLibraryRepository();
  await indexed.upsertItems([movie]);
  await reference.upsertItems([movie]);
  return { indexed, reference };
}

/** A factory that counts how many connections were opened. */
function countingFactory(): { factory: IDBFactory; opens: () => number } {
  const inner = new IDBFactory();
  let count = 0;
  const factory = {
    open: (name: string, version?: number) => {
      count += 1;
      return inner.open(name, version);
    },
  } as unknown as IDBFactory;
  return { factory, opens: () => count };
}

async function failureFrom(
  run: Promise<unknown>,
): Promise<{ kind: string; retryable: boolean; message: string }> {
  try {
    await run;
  } catch (error) {
    if (!isStorageError(error)) throw error;
    return error;
  }
  throw new Error("The test expected a storage failure, and the call resolved.");
}

// --- Items ------------------------------------------------------------------

describe("items", () => {
  it("stores, reads back and overwrites by id", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv", { title: "Movie" });

    await library.upsertItems([movie]);
    expect(await library.getItem(movie.id)).toEqual(movie);

    await library.upsertItems([{ ...movie, metadata: { title: "Renamed" } }]);
    expect((await library.getItem(movie.id))?.metadata.title).toBe("Renamed");
    expect((await library.listItems()).total).toBe(1);
  });

  it("resolves a batch in the order it was asked for, dropping what is not there", async () => {
    const library = repository();
    const [a, b, c] = [item("/media/a.mkv"), item("/media/b.mkv"), item("/media/c.mkv")];
    await library.upsertItems([a, b, c]);

    expect(idsOf(await library.getItems([c.id, "gone", a.id]))).toEqual([c.id, a.id]);
    expect(await library.getItems([b.id, b.id])).toEqual([b, b]);
  });

  it("orders by every sort the domain names", async () => {
    const library = repository();
    // One item per kind, and distinct on every field a sort reads, so each order
    // below is decided by its own comparison and nothing else.
    const audio = item("/media/Episode 2.mp3", {
      title: "Episode 2",
      kind: "audio",
      addedAt: 300,
      updatedAt: 100,
      year: 2020,
      duration: 120,
    });
    const image = item("/media/Episode 10.jpg", {
      title: "Episode 10",
      kind: "image",
      addedAt: 100,
      updatedAt: 300,
      year: 2000,
      duration: 60,
    });
    const video = item("/media/Movie.mkv", {
      title: "Movie",
      kind: "video",
      addedAt: 200,
      updatedAt: 200,
      year: 2010,
      duration: 30,
    });
    await library.upsertItems([audio, image, video]);

    const orders = [
      ["added-desc", ["Episode 2", "Movie", "Episode 10"]],
      ["added-asc", ["Episode 10", "Movie", "Episode 2"]],
      // The one an index could not have produced: `localeCompare` with numeric
      // collation puts "Episode 2" before "Episode 10", where a byte order would
      // put "Episode 10" first.
      ["title-asc", ["Episode 2", "Episode 10", "Movie"]],
      ["title-desc", ["Movie", "Episode 10", "Episode 2"]],
      ["updated-desc", ["Episode 10", "Movie", "Episode 2"]],
      ["year-desc", ["Episode 2", "Movie", "Episode 10"]],
      ["duration-desc", ["Episode 2", "Episode 10", "Movie"]],
      ["kind-asc", ["Episode 2", "Episode 10", "Movie"]],
    ] as const;

    for (const [sort, expected] of orders) {
      expect(titlesOf((await library.listItems({ sort })).items), sort).toEqual(expected);
    }
  });

  it("pages without a gap or a repeat when every primary key ties", async () => {
    // The case an index-ordered read gets wrong: every row ties on the sort key,
    // so the order is decided entirely by the comparator's id tie-break. If the
    // backend's selection and its paging disagreed about that tie-break, a row
    // would appear on two pages or on none.
    const library = repository();
    const rows = Array.from({ length: 7 }, (_, index) =>
      item(`/media/tied-${index}.mkv`, { addedAt: 500 }),
    );
    await library.upsertItems(rows);

    const expected = [...rows]
      .sort((a, b) => compareItems(a, b, "added-desc"))
      .map((row) => row.id);

    const walked: string[] = [];
    for (let offset = 0; offset < rows.length; offset += 2) {
      const page = await library.listItems({ sort: "added-desc", page: { offset, limit: 2 } });
      expect(page.total).toBe(rows.length);
      expect(page.offset).toBe(offset);
      expect(page.hasMore).toBe(offset + 2 < rows.length);
      walked.push(...idsOf(page.items));
    }

    expect(walked).toEqual(expected);
  });

  it("reports the total of the matches, not of the page", async () => {
    const library = repository();
    await library.upsertItems(Array.from({ length: 5 }, (_, index) => item(`/media/${index}.mkv`)));

    const first = await library.listItems({ page: { limit: 2 } });
    expect(first.items.length).toBe(2);
    // The number the contract requires on every page: a scrollbar sized from the
    // page length would be wrong here, and right in a library small enough to
    // test by hand.
    expect(first.total).toBe(5);
    expect(first.hasMore).toBe(true);

    const last = await library.listItems({ page: { offset: 4, limit: 2 } });
    expect(last.items.length).toBe(1);
    expect(last.total).toBe(5);
    expect(last.hasMore).toBe(false);
  });

  it("filters with the domain's matcher, including the missing-file filter", async () => {
    const library = repository();
    const root = folder("/media");
    const episodes = item("/media/Episode 1.mkv", { title: "Episode 1", folderId: root.id });
    const song = item("/media/Song.mp3", { title: "Song", kind: "audio" });
    const lost = item("/media/Lost.mkv", { title: "Lost Episode", missingAt: 42 });
    await library.upsertItems([episodes, song, lost]);
    await library.putFolder(root);

    expect(
      idsOf((await library.listItems({ text: "episode", missing: "include" })).items).sort(),
    ).toEqual([episodes.id, lost.id].sort());
    // And the default keeps it out of the results: a search does not surface a
    // row whose file is not there, however well its title matches.
    expect(idsOf((await library.listItems({ text: "episode" })).items)).toEqual([episodes.id]);
    expect(idsOf((await library.listItems({ kind: "audio" })).items)).toEqual([song.id]);
    expect(idsOf((await library.listItems({ folderId: root.id })).items)).toEqual([episodes.id]);

    // `exclude` is the default because the grid shows what is actually there,
    // and `only` backs the missing-files view.
    expect(idsOf((await library.listItems()).items).sort()).toEqual([episodes.id, song.id].sort());
    expect(idsOf((await library.listItems({ missing: "only" })).items)).toEqual([lost.id]);
    expect((await library.listItems({ missing: "include" })).total).toBe(3);

    expect(await library.countItems({ kind: "audio" })).toBe(1);
    expect(await library.countItems()).toBe(2);
  });

  it("toggles a favourite without losing the rest of the row", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv", { title: "Movie", addedAt: 100 });
    await library.upsertItems([movie]);

    await library.setFavourite([movie.id], true, 900);
    const favourited = await library.getItem(movie.id);
    expect(favourited?.favourite).toBe(true);
    // A replace rather than a merge would drop the title and the addition time,
    // and the loss would only show up as an item that vanished from
    // "Recently Added" after the user starred it.
    expect(favourited?.metadata.title).toBe("Movie");
    expect(favourited?.addedAt).toBe(100);
    expect(idsOf((await library.listItems({ favourite: true })).items)).toEqual([movie.id]);
  });

  it("ignores a favourite for an item that is gone, rather than failing the write", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");
    await library.upsertItems([movie]);

    // A scan may have removed the row between the click and the write.
    await library.setFavourite([movie.id, "gone"], true, 900);
    expect((await library.getItem(movie.id))?.favourite).toBe(true);
  });

  it("opens no connection at all for a call with nothing to do", async () => {
    const { factory, opens } = countingFactory();
    const library = new IndexedDbLibraryRepository({ factory });

    // Every one of these would otherwise pay for a database open to learn that
    // there is no work — and on a cold start that is a several-millisecond cost
    // on a keystroke path.
    await library.upsertItems([]);
    await library.deleteItems([]);
    await library.setFavourite([], true, 0);
    await library.getItems([]);
    await library.putProgress([]);
    await library.deleteProgress([]);
    await library.getProgressBatch([]);
    await library.appendHistory([]);

    expect(opens()).toBe(0);
  });

  it("opens one connection for concurrent first reads", async () => {
    const { factory, opens } = countingFactory();
    const library = new IndexedDbLibraryRepository({ factory });

    await Promise.all([library.listItems(), library.listItems(), library.getProgress("x")]);
    // Two connections to one version is how a page ends up blocking its own next
    // upgrade, so the first open is shared rather than raced.
    expect(opens()).toBe(1);
  });
});

// --- Progress ---------------------------------------------------------------

describe("progress", () => {
  it("round-trips a row keyed by media id", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");
    await library.upsertItems([movie]);

    await library.putProgress([progress({ mediaId: movie.id, position: 300 })]);
    const stored = await library.getProgress(movie.id);
    expect(stored?.position).toBe(300);
    // The row is the media identity's progress, so there is exactly one of it —
    // which is why the store is keyed by `mediaId` and not by a generated `id`.
    expect(stored?.mediaId).toBe(movie.id);

    await library.putProgress([progress({ mediaId: movie.id, position: 400 })]);
    expect((await library.getProgress(movie.id))?.position).toBe(400);
    expect((await library.listProgress()).total).toBe(1);

    await library.deleteProgress([movie.id]);
    expect(await library.getProgress(movie.id)).toBeUndefined();
  });

  it("resolves a batch in the order it was asked for", async () => {
    const library = repository();
    const first = item("/media/a.mkv");
    const second = item("/media/b.mkv");
    await library.putProgress([
      progress({ mediaId: first.id, lastPlayedAt: 1 }),
      progress({ mediaId: second.id, lastPlayedAt: 2 }),
    ]);

    const batch = await library.getProgressBatch([second.id, "gone", first.id]);
    expect(batch.map((row) => row.mediaId)).toEqual([second.id, first.id]);
  });

  it("orders by each progress sort", async () => {
    const library = repository();
    await library.putProgress([
      progress({ mediaId: "a", lastPlayedAt: 10, progress: 0.9 }),
      progress({ mediaId: "b", lastPlayedAt: 30, progress: 0.2 }),
      progress({ mediaId: "c", lastPlayedAt: 20, progress: 0.5 }),
    ]);

    const orders = [
      ["last-played-desc", ["b", "c", "a"]],
      ["last-played-asc", ["a", "c", "b"]],
      ["progress-desc", ["a", "c", "b"]],
    ] as const;

    for (const [sort, expected] of orders) {
      const page = await library.listProgress({ sort });
      expect(
        page.items.map((row) => row.mediaId),
        sort,
      ).toEqual(expected);
    }
  });
});

// --- Continue Watching ------------------------------------------------------

describe("continue watching", () => {
  it("joins the item onto the progress and drops rows whose item is gone", async () => {
    const library = repository();
    const resumable = item("/media/Resumable.mkv");
    const finishedItem = item("/media/Finished.mkv");
    await library.upsertItems([resumable, finishedItem]);
    await library.putProgress([
      progress({ mediaId: resumable.id, lastPlayedAt: 50 }),
      // Watched to the end: `isResumable` is the authority, so it must not appear.
      progress({ mediaId: finishedItem.id, position: 1_190, progress: 0.99, finished: true }),
      // Barely started: the not-started window is not a resume position.
      progress({ mediaId: "never-started", position: 2, progress: 0.001 }),
    ]);

    const page = await library.listContinueWatching();
    // A progress row with no item is not a row the UI can render — counting it
    // before the join would put a page's worth of invisible rows in `total`.
    expect(page.total).toBe(1);
    expect(page.items[0]?.item.id).toBe(resumable.id);
    expect(page.items[0]?.progress.mediaId).toBe(resumable.id);
  });

  it("excludes items a scan could not find, unless asked not to", async () => {
    const library = repository();
    const here = item("/media/Here.mkv");
    const gone = item("/media/Gone.mkv", { missingAt: 7 });
    await library.upsertItems([here, gone]);
    await library.putProgress([
      progress({ mediaId: here.id, lastPlayedAt: 20 }),
      progress({ mediaId: gone.id, lastPlayedAt: 30 }),
    ]);

    const excluded = await library.listContinueWatching();
    expect(idsOf(excluded.items.map((row) => row.item))).toEqual([here.id]);

    const included = await library.listContinueWatching({ excludeMissing: false });
    expect(included.total).toBe(2);
    // Newest first, so the missing one leads — the option exists for the view
    // that wants to show the user what an unmounted drive cost them.
    expect(idsOf(included.items.map((row) => row.item))).toEqual([gone.id, here.id]);
  });

  it("applies the user resume threshold and text filter before paging", async () => {
    const library = repository();
    const here = item("/media/Here.mkv");
    const other = item("/media/Elsewhere.mkv");
    await library.upsertItems([here, other]);
    await library.putProgress([
      progress({ mediaId: here.id, position: 2, duration: 600, lastPlayedAt: 10 }),
      progress({ mediaId: other.id, lastPlayedAt: 20 }),
    ]);
    const page = await library.listContinueWatching({
      rules: { completionThreshold: 0.95, nearStartSeconds: 0, nearStartRatio: 0.02 },
      text: here.metadata.title,
      page: { limit: 1 },
    });
    expect(page.items[0]?.item.id).toBe(here.id);
    expect(page.total).toBe(1);
  });

  it("pages the joined rows", async () => {
    const library = repository();
    const rows = Array.from({ length: 3 }, (_, index) => item(`/media/${index}.mkv`));
    await library.upsertItems(rows);
    await library.putProgress(
      rows.map((row, index) => progress({ mediaId: row.id, lastPlayedAt: index + 1 })),
    );

    const page = await library.listContinueWatching({ page: { limit: 2 } });
    expect(page.total).toBe(3);
    expect(page.items.length).toBe(2);
    expect(page.hasMore).toBe(true);
  });
});

// --- History ----------------------------------------------------------------

describe("history", () => {
  it("appends, lists in either order, and deletes", async () => {
    const library = repository();
    await library.appendHistory([
      entry({ id: "h1", playedAt: 10 }),
      entry({ id: "h2", playedAt: 20 }),
      entry({ id: "h3", playedAt: 30 }),
    ]);

    expect(idsOf((await library.listHistory()).items)).toEqual(["h3", "h2", "h1"]);
    expect(idsOf((await library.listHistory({ sort: "played-asc" })).items)).toEqual([
      "h1",
      "h2",
      "h3",
    ]);
    expect((await library.listHistory()).total).toBe(3);

    await library.deleteHistoryEntry("h2");
    expect(idsOf((await library.listHistory()).items)).toEqual(["h3", "h1"]);

    await library.clearHistory();
    expect((await library.listHistory()).total).toBe(0);
  });

  it("keeps only the newest entries, in the same write", async () => {
    const library = repository();
    await library.appendHistory(
      [
        entry({ id: "h1", playedAt: 10 }),
        entry({ id: "h2", playedAt: 20 }),
        entry({ id: "h3", playedAt: 30 }),
        entry({ id: "h4", playedAt: 40 }),
      ],
      { retain: 2 },
    );

    expect(idsOf((await library.listHistory()).items)).toEqual(["h4", "h3"]);

    // Retention of zero is a legal request ("keep nothing"), and it has to empty
    // the log rather than skip the trim: `advance(0)` throws, so the obvious
    // implementation of "skip the newest zero" is a `TypeError` instead.
    await library.appendHistory([entry({ id: "h5", playedAt: 50 })], { retain: 0 });
    expect((await library.listHistory()).total).toBe(0);
  });

  it("keeps the newest entries when two were played in the same millisecond — and says which one the reference keeps instead", async () => {
    // The one deliberate divergence from `MemoryLibraryRepository`, pinned here
    // against both implementations so that changing either one is a failing test
    // rather than a surprise. The set kept is the same size and covers the same
    // millisecond; only the tie-break differs, and only for plays that share it.
    const simultaneous = [
      entry({ id: "h1", playedAt: 500 }),
      entry({ id: "h2", playedAt: 500 }),
      entry({ id: "h3", playedAt: 500 }),
    ];

    const library = repository();
    await library.appendHistory(simultaneous, { retain: 2 });
    // A key cursor can only walk `(playedAt desc, primary key desc)`, so the two
    // it keeps are the two highest ids.
    expect(idsOf((await library.listHistory()).items)).toEqual(["h2", "h3"]);

    const reference = new MemoryLibraryRepository();
    await reference.appendHistory(simultaneous, { retain: 2 });
    // The reference sorts with `compareHistory`, whose tie-break is id ascending.
    expect(idsOf((await reference.listHistory()).items)).toEqual(["h1", "h2"]);
  });

  it("does not invent a retention number of its own", () => {
    // The default has to be the domain's policy rather than a number chosen
    // here, or the two backends disagree about how much history a library keeps.
    expect(normaliseRetain(undefined)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    // A cursor step has to be a whole number, and `advance(Infinity)` throws.
    expect(normaliseRetain(2.7)).toBe(2);
    expect(normaliseRetain(Number.NaN)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(normaliseRetain(Number.POSITIVE_INFINITY)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    // Clamped rather than passed through: the reference throws a `RangeError`
    // from inside its applier for this, and a `TypeError` from `advance` is no
    // more useful.
    expect(normaliseRetain(-5)).toBe(0);
  });
});

// --- Playlists, folders and settings ---------------------------------------

describe("playlists", () => {
  it("stores a document and lists a summary of it", async () => {
    const library = repository();
    const mix = playlist("Mix", ["/media/a.mkv", "/media/b.mkv"]);

    await library.putPlaylist(mix);
    expect(await library.getPlaylist(mix.id)).toEqual(mix);

    const page = await library.listPlaylists();
    const summary = page.items[0];
    // A summary, not the document: the list view renders a name and a count, and
    // shipping every entry of every playlist to draw it is the cost the
    // `PlaylistSummary` contract exists to avoid.
    expect(summary?.id).toBe(mix.id);
    expect(summary?.name).toBe("Mix");
    expect(summary?.entryCount).toBe(2);
    expect(summary).not.toHaveProperty("items");

    await library.deletePlaylist(mix.id);
    expect(await library.getPlaylist(mix.id)).toBeUndefined();
  });

  it("orders by each playlist sort", async () => {
    const library = repository();
    const first = playlist("Mix 2");
    const second = playlist("Mix 10");
    const third = playlist("Album");
    await library.putPlaylist({
      ...first,
      createdAt: 100,
      updatedAt: 300,
    });
    await library.putPlaylist({ ...second, createdAt: 200, updatedAt: 100 });
    await library.putPlaylist({ ...third, createdAt: 300, updatedAt: 200 });

    const orders = [
      ["updated-desc", ["Mix 2", "Album", "Mix 10"]],
      ["created-desc", ["Album", "Mix 10", "Mix 2"]],
      // Natural order again: "Mix 2" before "Mix 10".
      ["name-asc", ["Album", "Mix 2", "Mix 10"]],
    ] as const;

    for (const [sort, expected] of orders) {
      const page = await library.listPlaylists({ sort });
      expect(
        page.items.map((row) => row.name),
        sort,
      ).toEqual(expected);
    }
  });
});

describe("folders", () => {
  it("lists every root in path order, unpaged", async () => {
    const library = repository();
    const series = folder("/media/Series");
    const movies = folder("/media/Movies");
    const music = folder("/music");
    await library.putFolder(series);
    await library.putFolder(movies);
    await library.putFolder(music);

    // Unpaged on purpose: a library has a handful of roots and the sidebar
    // renders all of them, so there is no page size to invent. Byte order by
    // path, which is the one answer both backends can produce identically.
    expect(idsOf(await library.listFolders())).toEqual([movies.id, series.id, music.id]);

    await library.deleteFolder(movies.id);
    expect(idsOf(await library.listFolders())).toEqual([series.id, music.id]);
  });
});

describe("settings", () => {
  it("starts empty and merges a patch into the stored record", async () => {
    const library = repository();
    expect(await library.readSettings()).toEqual({});

    const first = await library.writeSettings({ completionThreshold: 0.9 });
    const second = await library.writeSettings({ nearStartSeconds: 20 });

    // The write reports what it stored rather than what it was given: the caller
    // is the settings screen, and a record missing the keys another screen set
    // would be re-rendered from a stale copy.
    expect(first).toEqual({ completionThreshold: 0.9 });
    expect(second).toEqual({ completionThreshold: 0.9, nearStartSeconds: 20 });
    expect(await library.readSettings()).toEqual(second);
  });

  it("keeps what a later patch does not name", async () => {
    const library = repository();
    await library.writeSettings({ playbackHistoryEnabled: true, historyRetention: 250 });
    await library.writeSettings({ historyRetention: 500 });

    // A patch is a patch, not a replacement — the settings screen sends only the
    // field the user touched, and a write that dropped the rest would silently
    // reset every other setting to its default.
    expect(await library.readSettings()).toEqual({
      playbackHistoryEnabled: true,
      historyRetention: 500,
    });
  });

  it("applies two patches in one transaction, both of them", async () => {
    const library = repository();
    await library.transaction(async (tx) => {
      tx.writeSettings({ completionThreshold: 0.8 });
      tx.writeSettings({ nearStartSeconds: 30 });
    });

    // Both keys survive because the merge is a read-modify-write *inside* the
    // transaction: patch the second from a copy read before the first was
    // written and the threshold would be gone.
    expect(await library.readSettings()).toEqual({
      completionThreshold: 0.8,
      nearStartSeconds: 30,
    });
  });
});

// --- Atomicity --------------------------------------------------------------

describe("transactions", () => {
  it("applies every mutation of one transaction as a unit", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");
    const song = item("/media/Song.mp3");
    const mix = playlist("Mix", ["/media/Movie.mkv"]);

    await library.transaction(async (tx) => {
      tx.upsertItems([movie, song]);
      tx.putPlaylist(mix);
      tx.putProgress([progress({ mediaId: movie.id, lastPlayedAt: 5 })]);
      tx.appendHistory([entry({ id: "h1", mediaId: movie.id, playedAt: 5 })]);
    });

    expect((await library.listItems()).total).toBe(2);
    expect(await library.getPlaylist(mix.id)).toEqual(mix);
    expect((await library.getProgress(movie.id))?.lastPlayedAt).toBe(5);
    expect((await library.listHistory()).total).toBe(1);
  });

  it("discards every write when the caller's callback throws", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");

    await expect(
      library.transaction(async (tx) => {
        tx.upsertItems([movie]);
        tx.putPlaylist(playlist("Mix"));
        throw new Error("the caller changed its mind");
      }),
    ).rejects.toThrow("the caller changed its mind");

    // Discarded by construction rather than by rollback: the mutations only ever
    // sat in an array, and the transaction that would have applied them never
    // opened. An implementation that applied as it went would need a real undo
    // log here, and would lose this guarantee the first time a write failed
    // half way through one.
    expect((await library.listItems()).total).toBe(0);
    expect((await library.listPlaylists()).total).toBe(0);
  });

  it("returns the callback's result, and commits nothing when it wrote nothing", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");
    await library.upsertItems([movie]);

    const found = await library.transaction(async (tx) => {
      tx.setFavourite([movie.id], true, 10);
      return "done";
    });

    expect(found).toBe("done");
    expect((await library.getItem(movie.id))?.favourite).toBe(true);
  });

  it("applies mutations in the order they were buffered, seeing its own writes", async () => {
    // The read-modify-write that proves the buffer is applied *inside* one
    // transaction: the favourite is computed from the row the upsert above it
    // wrote, which does not exist until this write runs. Applied the other way
    // round, or outside the transaction, it would find nothing and skip.
    const library = repository();
    const movie = item("/media/Movie.mkv");

    await library.transaction(async (tx) => {
      tx.upsertItems([movie]);
      tx.setFavourite([movie.id], true, 10);
    });

    expect((await library.getItem(movie.id))?.favourite).toBe(true);
  });

  it("matches the reference when the same row is written twice in one transaction", async () => {
    // Two mutations on one row in one write is where a read-modify-write can
    // quietly lose the first: its write is queued behind the second's read, so
    // the second would compute from the value before the first. Asserted against
    // the reference implementation rather than against a hand-written
    // expectation, because "what applying them in order means" is exactly what
    // the reference defines.
    const movie = item("/media/Movie.mkv");
    const { indexed, reference } = await pair(movie);

    const toggles = async (tx: LibraryTransaction): Promise<void> => {
      tx.setFavourite([movie.id], true, 10);
      tx.setFavourite([movie.id], false, 20);
    };
    await indexed.transaction(toggles);
    await reference.transaction(toggles);
    expect((await indexed.getItem(movie.id))?.favourite).toBe(false);
    expect(await indexed.getItem(movie.id)).toEqual(await reference.getItem(movie.id));

    const patches = async (tx: LibraryTransaction): Promise<void> => {
      tx.writeSettings({ completionThreshold: 0.8 });
      tx.writeSettings({ nearStartSeconds: 30 });
    };
    await indexed.transaction(patches);
    await reference.transaction(patches);
    expect(await indexed.readSettings()).toEqual(await reference.readSettings());
  });

  it("lets a delete in the same transaction win over a favourite decided before it", async () => {
    // The other half of the same problem: the favourite's write lands *after*
    // the delete, so without the cancellation it would put the row back — an
    // item the user removed, still in the library and starred.
    const movie = item("/media/Movie.mkv");
    const { indexed, reference } = await pair(movie);

    const sequence = async (tx: LibraryTransaction): Promise<void> => {
      tx.setFavourite([movie.id], true, 10);
      tx.deleteItems([movie.id]);
    };
    await indexed.transaction(sequence);
    await reference.transaction(sequence);

    expect(await indexed.getItem(movie.id)).toBeUndefined();
    expect(await indexed.getItem(movie.id)).toEqual(await reference.getItem(movie.id));
  });

  it("hands out a session that is write-only by shape", () => {
    // The contract made the session write-only because neither backend can
    // promise read-your-own-writes inside it — IndexedDB ends a transaction at
    // the first `await`. A promise is worth more than the comment that makes it,
    // so the shape is asserted: there is no read method to call.
    const { session, mutations } = createTransactionBuffer();

    expect(Object.keys(session).sort()).toEqual(
      [
        "appendHistory",
        "clearHistory",
        "deleteFolder",
        "deleteHistoryEntry",
        "deleteItems",
        "deletePlaylist",
        "deleteProgress",
        "putFolder",
        "putPlaylist",
        "putProgress",
        "setFavourite",
        "upsertItems",
        "writeSettings",
      ].sort(),
    );

    for (const read of ["getItem", "getItems", "listItems", "listHistory", "readSettings"]) {
      expect(read in session, read).toBe(false);
    }

    // And synchronous: a buffered call returns nothing to await, which is what
    // makes "do not await anything in here" a rule the type checker enforces.
    expect(session.upsertItems([item("/media/a.mkv")])).toBeUndefined();
    expect(mutations.length).toBe(1);
  });
});

// --- Maintenance ------------------------------------------------------------

describe("maintenance", () => {
  it("clears every store", async () => {
    const library = repository();
    const movie = item("/media/Movie.mkv");
    await library.upsertItems([movie]);
    await library.putProgress([progress({ mediaId: movie.id })]);
    await library.appendHistory([entry({ id: "h1" })]);
    await library.putPlaylist(playlist("Mix"));
    await library.putFolder(folder("/media"));
    await library.writeSettings({ completionThreshold: 0.9 });

    await library.clear();

    expect((await library.listItems()).total).toBe(0);
    expect((await library.listProgress()).total).toBe(0);
    expect((await library.listHistory()).total).toBe(0);
    expect((await library.listPlaylists()).total).toBe(0);
    expect(await library.listFolders()).toEqual([]);
    expect(await library.readSettings()).toEqual({});
  });

  it("surfaces a full origin as a quota failure rather than as an abort", async () => {
    // The stub is at the DOM boundary, because `fake-indexeddb` enforces no
    // quota and no honest in-process refusal exists. What is under test is this
    // backend's handling, not a replacement of it.
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });

    const library = repository();
    const failure = await failureFrom(library.upsertItems([item("/media/Movie.mkv")]));
    expect(failure.kind).toBe("quota");
    // § 五十五: a full origin refuses the same write forever, so this is the one
    // kind the UI must not offer to retry — it offers eviction instead.
    expect(failure.retryable).toBe(false);
    expect(failure.message).toContain("Free some space");
  });

  it("refuses further reads once closed, and closes idempotently", async () => {
    const { factory, opens } = countingFactory();
    const library = new IndexedDbLibraryRepository({ factory });
    await library.listItems();
    expect(opens()).toBe(1);

    library.close();
    library.close();

    const failure = await failureFrom(library.listItems());
    expect(failure.kind).toBe("unavailable");
    expect(failure.message).toContain("closed");
    // Not retryable despite the kind's default: nothing reopens it, so a retry
    // loop would spin. The remedy is a new repository instance.
    expect(failure.retryable).toBe(false);
  });

  it("closes before the first read has finished opening", async () => {
    const { factory } = countingFactory();
    const library = new IndexedDbLibraryRepository({ factory });

    // `close()` while the open is still in flight: the connection is closed as
    // soon as it exists, so the app can shut down at any moment without leaving
    // a connection behind to block the next schema upgrade.
    library.close();
    expect((await failureFrom(library.listItems())).kind).toBe("unavailable");
  });

  it("releases the connection, so a later schema upgrade is not blocked", async () => {
    const factory = new IDBFactory();
    const library = new IndexedDbLibraryRepository({ factory });
    await library.listItems();
    library.close();

    let blocked = false;
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open("luma-library", 2);
      request.onblocked = () => {
        blocked = true;
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });

    // A closed app that blocks a migration is a bug the user sees as a blank
    // screen in the *other* window.
    expect(blocked).toBe(false);
    expect(upgraded.version).toBe(2);
    upgraded.close();
  });
});
