/**
 * `MemoryLibraryRepository` is the definition of the repository contract — the
 * platform backends are checked against it — so these tests are written as
 * contract tests. Anything asserted here is a promise `IndexedDbLibraryRepository`
 * and `SqliteLibraryRepository` have to keep.
 *
 * No mocks: the repository is the real thing, in memory.
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "../clock";
import {
  createLibraryItem,
  librarySourceFromLocation,
  type LibraryItem,
  type MediaFacts,
} from "../media-item";
import { createPlaylistDocument, type PlaylistDocument } from "../playlist";
import { libraryFolderFromPath, type LibraryFolder } from "../library-folder";
import type { HistoryEntry } from "../history";
import type { PlaybackProgress } from "../progress";
import { MemoryLibraryRepository } from "./memory";

const clock = createManualClock(1_000);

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

function item(
  location: string,
  options: { title?: string; addedAt?: number; kind?: LibraryItem["kind"] } = {},
): LibraryItem {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`The test expected ${location} to be storable`);

  const built = createLibraryItem(
    {
      source,
      metadata: { title: options.title ?? location },
      facts: facts(),
      ...(options.kind === undefined ? {} : { kind: options.kind }),
    },
    clock.now,
  );
  return options.addedAt === undefined ? built : { ...built, addedAt: options.addedAt };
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

function idsOf(items: readonly LibraryItem[]): string[] {
  return items.map((value) => value.id);
}

describe("items", () => {
  it("stores, reads back and overwrites by id", async () => {
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv", { title: "Movie" });

    await repository.upsertItems([movie]);
    expect(await repository.getItem(movie.id)).toEqual(movie);

    const renamed = { ...movie, metadata: { title: "Renamed" } };
    await repository.upsertItems([renamed]);

    expect((await repository.getItem(movie.id))?.metadata.title).toBe("Renamed");
    expect((await repository.listItems()).total).toBe(1);
  });

  it("resolves a batch in the order it was asked for, not in insertion order", async () => {
    // A playlist resolves its entries this way; re-sorting afterwards is work
    // every caller would otherwise repeat, and the order is the whole point of
    // a playlist.
    const repository = new MemoryLibraryRepository();
    const a = item("/media/a.mkv");
    const b = item("/media/b.mkv");
    const c = item("/media/c.mkv");
    await repository.upsertItems([a, b, c]);

    expect(idsOf(await repository.getItems([c.id, a.id, b.id]))).toEqual([c.id, a.id, b.id]);
  });

  it("skips ids it does not have, without failing the whole batch", async () => {
    // The item was deleted between rendering a list and reading it.
    const repository = new MemoryLibraryRepository();
    const a = item("/media/a.mkv");
    await repository.upsertItems([a]);

    expect(idsOf(await repository.getItems([a.id, "file:gone", a.id]))).toEqual([a.id, a.id]);
    expect(await repository.getItems([])).toEqual([]);
  });

  it("deletes a batch", async () => {
    const repository = new MemoryLibraryRepository();
    const a = item("/media/a.mkv");
    const b = item("/media/b.mkv");
    await repository.upsertItems([a, b]);

    await repository.deleteItems([a.id]);
    expect(await repository.getItem(a.id)).toBeUndefined();
    expect(await repository.countItems()).toBe(1);

    await repository.deleteItems(["file:gone"]);
    expect(await repository.countItems()).toBe(1);
  });

  it("counts what a query would return, not everything", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.upsertItems([
      item("/media/a.mkv", { kind: "video" }),
      item("/media/b.flac", { kind: "audio" }),
      { ...item("/media/c.flac", { kind: "audio" }), missingAt: 5 },
    ]);

    expect(await repository.countItems()).toBe(2);
    expect(await repository.countItems({ kind: "audio" })).toBe(1);
    expect(await repository.countItems({ missing: "only" })).toBe(1);
    expect(await repository.countItems({ missing: "include" })).toBe(3);
  });

  it("sorts and pages with the query's comparator", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.upsertItems([
      item("/media/a.mkv", { addedAt: 10 }),
      item("/media/b.mkv", { addedAt: 30 }),
      item("/media/c.mkv", { addedAt: 20 }),
    ]);

    const page = await repository.listItems({ sort: "added-asc", page: { limit: 2 } });
    expect(page.items.map((value) => value.addedAt)).toEqual([10, 20]);
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(true);
  });

  it("toggles a favourite, bumping updatedAt only when it changes", async () => {
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv");
    await repository.upsertItems([movie]);

    await repository.setFavourite([movie.id], true, 5_000);
    const favourited = await repository.getItem(movie.id);
    expect(favourited?.favourite).toBe(true);
    expect(favourited?.updatedAt).toBe(5_000);

    // The second click is not a change, so nothing is written.
    await repository.setFavourite([movie.id], true, 9_000);
    expect((await repository.getItem(movie.id))?.updatedAt).toBe(5_000);

    await repository.setFavourite([movie.id], false, 9_000);
    expect((await repository.getItem(movie.id))?.favourite).toBe(false);
  });

  it("ignores a favourite toggle for an item a concurrent scan removed", async () => {
    // Clicking a row that has just been deleted must not throw: the user's
    // intent is unrepresentable, not an error.
    const repository = new MemoryLibraryRepository();
    await expect(repository.setFavourite(["file:gone"], true, 1)).resolves.toBeUndefined();
  });
});

describe("progress", () => {
  it("puts and reads rows, in batch order", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.putProgress([
      progress({ mediaId: "file:1" }),
      progress({ mediaId: "file:2" }),
    ]);

    expect((await repository.getProgress("file:1"))?.mediaId).toBe("file:1");
    expect(await repository.getProgress("file:gone")).toBeUndefined();

    const batch = await repository.getProgressBatch(["file:2", "file:1", "file:gone"]);
    expect(batch.map((value) => value.mediaId)).toEqual(["file:2", "file:1"]);
  });

  it("overwrites a row for the same media rather than adding one", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.putProgress([progress({ mediaId: "file:1", position: 10 })]);
    await repository.putProgress([progress({ mediaId: "file:1", position: 20 })]);

    expect((await repository.getProgress("file:1"))?.position).toBe(20);
    expect((await repository.listProgress()).total).toBe(1);
  });

  it("deletes rows by media id", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.putProgress([
      progress({ mediaId: "file:1" }),
      progress({ mediaId: "file:2" }),
    ]);

    await repository.deleteProgress(["file:1", "file:gone"]);
    expect(await repository.listProgress()).toMatchObject({ total: 1 });
  });

  it("filters and orders through the progress query", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.putProgress([
      progress({ mediaId: "file:1", lastPlayedAt: 10 }),
      progress({ mediaId: "file:2", lastPlayedAt: 20 }),
      progress({ mediaId: "file:3", lastPlayedAt: 30, finished: true }),
      progress({ mediaId: "file:4", lastPlayedAt: 40, position: 500, duration: undefined }),
    ]);

    const unfinished = await repository.listProgress({ finished: false, requireDuration: true });
    // Default sort is last-played-desc, which is what Continue Watching reads.
    expect(unfinished.items.map((value) => value.mediaId)).toEqual(["file:2", "file:1"]);
    expect(unfinished.total).toBe(2);

    // `requireDuration: false` is the only way a live stream reaches this list:
    // it has a position but no duration, so the duration filter would drop it.
    const live = await repository.listProgress({ requireDuration: false, finished: false });
    expect(live.items.map((value) => value.mediaId)).toEqual(["file:4", "file:2", "file:1"]);
  });
});

describe("listContinueWatching", () => {
  it("joins progress to items, newest first, and drops what is not resumable", async () => {
    const repository = new MemoryLibraryRepository();
    const a = item("/media/a.mkv");
    const b = item("/media/b.mkv");
    await repository.upsertItems([a, b]);
    await repository.putProgress([
      progress({ mediaId: a.id, lastPlayedAt: 10 }),
      progress({ mediaId: b.id, lastPlayedAt: 20, finished: true }),
    ]);

    const page = await repository.listContinueWatching();
    expect(page.total).toBe(1);
    expect(at(page.items, 0).item.id).toBe(a.id);
    expect(at(page.items, 0).progress.mediaId).toBe(a.id);
  });

  it("skips a row whose item is gone, because a UI cannot render it", async () => {
    // Remove from library keeps the resume position, by design — so a dangling
    // progress row is a normal state, not corruption.
    const repository = new MemoryLibraryRepository();
    await repository.putProgress([progress({ mediaId: "file:gone" })]);

    const page = await repository.listContinueWatching();
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
  });

  it("hides a missing item's row by default and shows it on request", async () => {
    // A library on an unmounted drive: the row is not offered for resume, but
    // the user can still see what is waiting.
    const repository = new MemoryLibraryRepository();
    const gone = { ...item("/media/a.mkv"), missingAt: 5 };
    await repository.upsertItems([gone]);
    await repository.putProgress([progress({ mediaId: gone.id })]);

    expect((await repository.listContinueWatching()).total).toBe(0);
    expect((await repository.listContinueWatching({ excludeMissing: false })).total).toBe(1);
  });

  it("pages the joined rows", async () => {
    const repository = new MemoryLibraryRepository();
    const rows: LibraryItem[] = [];
    const plays: PlaybackProgress[] = [];
    for (let index = 0; index < 5; index += 1) {
      const value = item(`/media/${index}.mkv`);
      rows.push(value);
      plays.push(progress({ mediaId: value.id, lastPlayedAt: index }));
    }
    await repository.upsertItems(rows);
    await repository.putProgress(plays);

    const page = await repository.listContinueWatching({ page: { offset: 1, limit: 2 } });
    expect(page.total).toBe(5);
    expect(page.items.map((value) => value.progress.lastPlayedAt)).toEqual([3, 2]);
    expect(page.hasMore).toBe(true);
  });
});

describe("history", () => {
  it("appends and lists newest first", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.appendHistory([
      entry({ id: "hist:a", playedAt: 10 }),
      entry({ id: "hist:b", playedAt: 20 }),
    ]);

    const page = await repository.listHistory();
    expect(page.items.map((value) => value.id)).toEqual(["hist:b", "hist:a"]);
  });

  it("trims to the retention the caller asked for, keeping the newest", async () => {
    const repository = new MemoryLibraryRepository();
    for (let index = 0; index < 6; index += 1) {
      await repository.appendHistory([entry({ id: `hist:${index}`, playedAt: index })], {
        retain: 3,
      });
    }

    const page = await repository.listHistory();
    expect(page.items.map((value) => value.id)).toEqual(["hist:5", "hist:4", "hist:3"]);
  });

  it("keeps a whole batch when the batch itself is under the retention", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.appendHistory(
      [entry({ id: "hist:a", playedAt: 1 }), entry({ id: "hist:b", playedAt: 2 })],
      { retain: 5_000 },
    );
    expect((await repository.listHistory()).total).toBe(2);
  });

  it("filters by media and by time window", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.appendHistory([
      entry({ id: "hist:a", mediaId: "file:1", playedAt: 10 }),
      entry({ id: "hist:b", mediaId: "file:2", playedAt: 20 }),
    ]);

    expect(
      (await repository.listHistory({ mediaIds: ["file:1"] })).items.map((value) => value.id),
    ).toEqual(["hist:a"]);
    expect((await repository.listHistory({ since: 15 })).items.map((value) => value.id)).toEqual([
      "hist:b",
    ]);
  });

  it("clears one entry, and clears everything", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.appendHistory([entry({ id: "hist:a" }), entry({ id: "hist:b" })]);

    await repository.deleteHistoryEntry("hist:a");
    expect((await repository.listHistory()).items.map((value) => value.id)).toEqual(["hist:b"]);

    await repository.deleteHistoryEntry("hist:gone");
    expect((await repository.listHistory()).total).toBe(1);

    await repository.clearHistory();
    expect((await repository.listHistory()).total).toBe(0);
  });
});

describe("playlists", () => {
  it("stores a document and lists a summary of it", async () => {
    const repository = new MemoryLibraryRepository();
    const document = playlist("Road trip", ["/media/a.mkv", "/media/b.mkv"]);
    await repository.putPlaylist(document);

    const stored = await repository.getPlaylist(document.id);
    expect(stored?.entries.length).toBe(2);

    const list = await repository.listPlaylists();
    expect(list.total).toBe(1);
    // The summary is what the sidebar needs: no entries, so opening the
    // playlists screen does not load every entry of every playlist.
    expect(at(list.items, 0).entryCount).toBe(2);
    expect("entries" in at(list.items, 0)).toBe(false);
  });

  it("orders, renames through a put and deletes", async () => {
    const repository = new MemoryLibraryRepository();
    const older = { ...playlist("Beta"), createdAt: 1, updatedAt: 1 };
    const newer = { ...playlist("Alpha"), createdAt: 2, updatedAt: 2 };
    await repository.putPlaylist(older);
    await repository.putPlaylist(newer);

    expect((await repository.listPlaylists()).items.map((value) => value.name)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(
      (await repository.listPlaylists({ sort: "name-asc" })).items.map((value) => value.name),
    ).toEqual(["Alpha", "Beta"]);

    await repository.putPlaylist({ ...newer, name: "Gamma", updatedAt: 5 });
    expect((await repository.getPlaylist(newer.id))?.name).toBe("Gamma");

    await repository.deletePlaylist(newer.id);
    expect(await repository.getPlaylist(newer.id)).toBeUndefined();
    expect((await repository.listPlaylists()).total).toBe(1);
  });
});

describe("folders", () => {
  it("stores roots and lists them by path, so the sidebar order is stable", async () => {
    const repository = new MemoryLibraryRepository();
    await repository.putFolder(folder("/media/videos"));
    await repository.putFolder(folder("/media/audio"));
    await repository.putFolder(folder("/media/videos"));

    expect((await repository.listFolders()).map((value) => value.path)).toEqual([
      "/media/audio",
      "/media/videos",
    ]);

    const videos = at(await repository.listFolders(), 1);
    await repository.deleteFolder(videos.id);
    expect((await repository.listFolders()).map((value) => value.path)).toEqual(["/media/audio"]);
  });
});

describe("settings", () => {
  it("starts empty and returns a copy, so a caller cannot mutate the store", async () => {
    const repository = new MemoryLibraryRepository();
    const read = await repository.readSettings();

    // The cast *is* the point: the type says read-only, and this test is about a
    // caller who ignores that and mutates the object it was handed anyway.
    const mutable = read as Record<string, unknown>;
    mutable["completionThreshold"] = 0.5;
    mutable["injected"] = true;

    expect(await repository.readSettings()).toEqual({});
  });

  it("merges a patch over what is stored, carrying unknown keys through", async () => {
    const repository = new MemoryLibraryRepository({
      settings: { completionThreshold: 0.9, futureThing: 1 },
    });

    const written = await repository.writeSettings({ completionThreshold: 0.8 });
    expect(written["completionThreshold"]).toBe(0.8);
    expect(written["futureThing"]).toBe(1);
    expect(await repository.readSettings()).toEqual({ completionThreshold: 0.8, futureThing: 1 });
  });
});

describe("transactions", () => {
  it("applies every buffered write in one go", async () => {
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv");

    const result = await repository.transaction(async (tx) => {
      tx.upsertItems([movie]);
      tx.putProgress([progress({ mediaId: movie.id })]);
      tx.appendHistory([entry({ id: "hist:a", mediaId: movie.id })]);
      tx.putFolder(folder("/media"));
      tx.writeSettings({ completionThreshold: 0.8 });
      return "done";
    });

    expect(result).toBe("done");
    expect(await repository.getItem(movie.id)).toEqual(movie);
    expect((await repository.listProgress()).total).toBe(1);
    expect((await repository.listHistory()).total).toBe(1);
    expect((await repository.listFolders()).length).toBe(1);
    expect((await repository.readSettings())["completionThreshold"]).toBe(0.8);
  });

  it("writes nothing at all when the callback throws", async () => {
    // The reason the callback's writes are buffered rather than applied as they
    // go: a failure part-way through a purge must not leave the library half
    // deleted.
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv");
    await repository.upsertItems([movie]);

    await expect(
      repository.transaction(async (tx) => {
        tx.deleteItems([movie.id]);
        tx.clearHistory();
        throw new Error("the caller changed its mind");
      }),
    ).rejects.toThrow("the caller changed its mind");

    expect(await repository.getItem(movie.id)).toEqual(movie);
  });

  it("cannot be undone by a callback that returned before its writes landed", async () => {
    // The writes are applied when the callback's promise resolves, not when it
    // returns: a caller that awaits something inside sees a consistent store.
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv");

    await repository.transaction(async (tx) => {
      tx.upsertItems([movie]);
      expect(await repository.getItem(movie.id)).toBeUndefined();
    });

    expect(await repository.getItem(movie.id)).toEqual(movie);
  });

  it("composes two patches of the same collection", async () => {
    const repository = new MemoryLibraryRepository({ settings: { completionThreshold: 0.9 } });
    await repository.transaction(async (tx) => {
      tx.writeSettings({ completionThreshold: 0.7 });
      tx.writeSettings({ historyRetention: 10 });
    });

    expect(await repository.readSettings()).toEqual({
      completionThreshold: 0.7,
      historyRetention: 10,
    });
  });

  it("applies operations in the order they were buffered", async () => {
    // Last write wins, which is what a caller expects from a sequence.
    const repository = new MemoryLibraryRepository();
    const movie = item("/media/a.mkv");

    await repository.transaction(async (tx) => {
      tx.upsertItems([movie]);
      tx.deleteItems([movie.id]);
    });

    expect(await repository.getItem(movie.id)).toBeUndefined();
  });

  it("passes the callback's own value back", async () => {
    const repository = new MemoryLibraryRepository();
    const value = await repository.transaction(async () => ({ count: 3 }));
    expect(value).toEqual({ count: 3 });
  });
});

describe("seed data and clear", () => {
  it("takes seed data, which is how a test or a restored session starts", async () => {
    const movie = item("/media/a.mkv");
    const repository = new MemoryLibraryRepository({
      items: [movie],
      progress: [progress({ mediaId: movie.id })],
      history: [entry({ id: "hist:a" })],
      playlists: [playlist("List")],
      folders: [folder("/media")],
      settings: { completionThreshold: 0.8 },
    });

    expect(await repository.countItems()).toBe(1);
    expect((await repository.listProgress()).total).toBe(1);
    expect((await repository.listHistory()).total).toBe(1);
    expect((await repository.listPlaylists()).total).toBe(1);
    expect((await repository.listFolders()).length).toBe(1);
    expect(await repository.readSettings()).toEqual({ completionThreshold: 0.8 });
  });

  it("empties every collection on clear", async () => {
    const movie = item("/media/a.mkv");
    const repository = new MemoryLibraryRepository({
      items: [movie],
      progress: [progress({ mediaId: movie.id })],
      history: [entry({ id: "hist:a" })],
      playlists: [playlist("List")],
      folders: [folder("/media")],
      settings: { completionThreshold: 0.8 },
    });

    await repository.clear();

    expect(await repository.countItems()).toBe(0);
    expect((await repository.listProgress()).total).toBe(0);
    expect((await repository.listHistory()).total).toBe(0);
    expect((await repository.listPlaylists()).total).toBe(0);
    expect((await repository.listFolders()).length).toBe(0);
    expect(await repository.readSettings()).toEqual({});
  });
});
