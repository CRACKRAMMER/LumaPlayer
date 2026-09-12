/**
 * The playlist as a *stored document*: a named, ordered collection with entry
 * ids that survive a reorder and an M3U round trip through media-core's parser.
 * Nothing here knows what is playing — that is `@luma/player-core`'s queue.
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import {
  MAX_PLAYLIST_ITEMS,
  MAX_PLAYLIST_NAME_LENGTH,
  addPlaylistItems,
  buildPlaylistItem,
  createPlaylistDocument,
  describePlaylist,
  exportPlaylistDocument,
  importPlaylistDocument,
  movePlaylistItem,
  movePlaylistItemTo,
  normalisePlaylistName,
  playlistSummary,
  removePlaylistItem,
  removePlaylistItems,
  renamePlaylist,
  reorderPlaylist,
  type PlaylistDocument,
} from "./playlist";

const clock = createManualClock(1_000);

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`The test expected an element at index ${index}`);
  return value;
}

function playlist(name = "Road trip", locations: readonly string[] = []): PlaylistDocument {
  return createPlaylistDocument(
    { name, items: locations.map((location) => ({ location })) },
    clock.now,
  );
}

function ids(document: PlaylistDocument): string[] {
  return document.entries.map((entry) => entry.title);
}

describe("normalisePlaylistName", () => {
  it("never produces a nameless playlist", () => {
    expect(normalisePlaylistName("   ")).toBe("Untitled playlist");
    expect(normalisePlaylistName("  Road\ttrip ")).toBe("Road trip");
    expect(normalisePlaylistName("x".repeat(400)).length).toBe(MAX_PLAYLIST_NAME_LENGTH);
  });
});

describe("buildPlaylistItem", () => {
  it("derives the media identity from the location, so an entry matches a library row", () => {
    const item = buildPlaylistItem({ location: "/Media/Films/./a.mkv" });

    expect(item.location).toBe("/Media/Films/a.mkv");
    expect(item.mediaId?.startsWith("file:")).toBe(true);
    expect(item.isUrl).toBe(false);
    expect(item.title).toBe("a.mkv");
  });

  it("marks a URL entry and keeps its query string", () => {
    const item = buildPlaylistItem({ location: "https://cdn.example.com/live.m3u8?token=abc" });
    expect(item.isUrl).toBe(true);
    expect(item.location).toContain("token=abc");
  });

  it("treats an entry with no duration as a stream", () => {
    expect(buildPlaylistItem({ location: "/media/a.mkv" }).isStream).toBe(true);
    expect(buildPlaylistItem({ location: "/media/a.mkv", durationSeconds: 120 }).isStream).toBe(
      false,
    );
    expect(
      buildPlaylistItem({ location: "/media/a.mkv", durationSeconds: 120, isStream: true })
        .isStream,
    ).toBe(true);
  });

  it("keeps an entry the library cannot store, without an identity", () => {
    // An imported list routinely names things Luma will not open; dropping the
    // row silently would lose the user's edit.
    const item = buildPlaylistItem({ location: "javascript:alert(1)" });
    expect(item.location).toBe("javascript:alert(1)");
    expect(item.mediaId).toBeUndefined();
  });

  it("gives every entry its own id, so a UI can key rows by it", () => {
    const a = buildPlaylistItem({ location: "/media/a.mkv" });
    const b = buildPlaylistItem({ location: "/media/a.mkv" });
    expect(a.id).not.toBe(b.id);
  });
});

describe("createPlaylistDocument", () => {
  it("stamps both timestamps and records where it came from", () => {
    const document = createPlaylistDocument(
      { name: "Imported", origin: "imported", importedFrom: "/tmp/list.m3u" },
      clock.now,
    );
    expect(document.createdAt).toBe(1_000);
    expect(document.updatedAt).toBe(1_000);
    expect(document.origin).toBe("imported");
    expect(document.importedFrom).toBe("/tmp/list.m3u");
    expect(document.id.startsWith("pl")).toBe(true);
  });
});

describe("addPlaylistItems", () => {
  it("appends by default and inserts at an index when asked", () => {
    const document = playlist("List", ["a.mkv", "b.mkv"]);
    const appended = addPlaylistItems(document, [{ location: "c.mkv" }], clock.now);
    expect(ids(appended.playlist)).toEqual(["a.mkv", "b.mkv", "c.mkv"]);

    const inserted = addPlaylistItems(document, [{ location: "c.mkv" }], clock.now, { at: 1 });
    expect(ids(inserted.playlist)).toEqual(["a.mkv", "c.mkv", "b.mkv"]);
  });

  it("allows a duplicate, because 'play this twice' is a legitimate list", () => {
    const document = playlist("List", ["a.mkv"]);
    const twice = addPlaylistItems(document, [{ location: "a.mkv" }], clock.now);
    expect(twice.playlist.entries.length).toBe(2);
    expect(twice.rejected).toEqual([]);
  });

  it("returns the same document when nothing was added", () => {
    const document = playlist("List");
    expect(addPlaylistItems(document, [], clock.now).playlist).toBe(document);
  });

  it("reports what it could not add rather than dropping it silently", () => {
    const full = createPlaylistDocument(
      {
        name: "Full",
        items: Array.from({ length: MAX_PLAYLIST_ITEMS }, (_unused, index) => ({
          location: `/media/${index}.mkv`,
        })),
      },
      clock.now,
    );

    const blocked = addPlaylistItems(full, [{ location: "/media/extra.mkv" }], clock.now);
    expect(blocked.playlist).toBe(full);
    expect(at(blocked.rejected, 0)).toContain("full");

    const partial = addPlaylistItems(
      playlist("Small"),
      [{ location: "/media/one.mkv" }, { location: "/media/two.mkv" }],
      clock.now,
      { at: 0 },
    );
    expect(partial.playlist.entries.length).toBe(2);
    expect(partial.rejected).toEqual([]);
  });
});

describe("removePlaylistItem / removePlaylistItems", () => {
  it("removes by id and returns the same document when there is nothing to remove", () => {
    const document = playlist("List", ["a.mkv", "b.mkv"]);
    const removed = removePlaylistItem(document, at(document.entries, 0).id, clock.now);

    expect(ids(removed)).toEqual(["b.mkv"]);
    expect(removePlaylistItem(document, "pli:nope", clock.now)).toBe(document);
    expect(removePlaylistItems(document, [], clock.now)).toBe(document);
  });

  it("removes a batch in one pass", () => {
    const document = playlist("List", ["a.mkv", "b.mkv", "c.mkv"]);
    const removed = removePlaylistItems(
      document,
      [at(document.entries, 0).id, at(document.entries, 2).id],
      clock.now,
    );
    expect(ids(removed)).toEqual(["b.mkv"]);
  });
});

describe("movePlaylistItem", () => {
  it("takes the index the entry should occupy in the resulting list", () => {
    // The classic drag-reorder off-by-one: moving forward means the target index
    // is measured after the removal.
    const document = playlist("List", ["a.mkv", "b.mkv", "c.mkv"]);
    expect(ids(movePlaylistItem(document, 0, 2, clock.now))).toEqual(["b.mkv", "c.mkv", "a.mkv"]);
    expect(ids(movePlaylistItem(document, 2, 0, clock.now))).toEqual(["c.mkv", "a.mkv", "b.mkv"]);
    expect(ids(movePlaylistItem(document, 1, 1, clock.now))).toEqual(["a.mkv", "b.mkv", "c.mkv"]);
  });

  it("clamps a drop at the very top or bottom, so both ends are reachable", () => {
    const document = playlist("List", ["a.mkv", "b.mkv", "c.mkv"]);
    expect(ids(movePlaylistItem(document, 0, 99, clock.now))).toEqual(["b.mkv", "c.mkv", "a.mkv"]);
    expect(ids(movePlaylistItem(document, 2, -5, clock.now))).toEqual(["c.mkv", "a.mkv", "b.mkv"]);
  });

  it("returns the same document for an index that cannot exist", () => {
    const document = playlist("List", ["a.mkv"]);
    expect(movePlaylistItem(document, 5, 0, clock.now)).toBe(document);
    expect(movePlaylistItem(document, -1, 0, clock.now)).toBe(document);
    expect(movePlaylistItem(document, 1.5, 0, clock.now)).toBe(document);
    expect(movePlaylistItem(playlist("Empty"), 0, 0, clock.now).entries.length).toBe(0);
  });

  it("keeps entry ids across the move, and knows nothing about what is playing", () => {
    const document = playlist("List", ["a.mkv", "b.mkv"]);
    const before = document.entries.map((entry) => entry.id);
    const moved = movePlaylistItem(document, 0, 1, clock.now);

    expect([...moved.entries].reverse().map((entry) => entry.id)).toEqual(before);
    expect("currentIndex" in moved).toBe(false);
  });

  it("moves by id, for a drop target that identifies rows by id", () => {
    const document = playlist("List", ["a.mkv", "b.mkv", "c.mkv"]);
    const moved = movePlaylistItemTo(document, at(document.entries, 2).id, 0, clock.now);
    expect(ids(moved)).toEqual(["c.mkv", "a.mkv", "b.mkv"]);
    expect(movePlaylistItemTo(document, "pli:nope", 0, clock.now)).toBe(document);
  });
});

describe("reorderPlaylist", () => {
  it("applies the given order and keeps anything the caller did not mention", () => {
    // A stale id list must not delete entries.
    const document = playlist("List", ["a.mkv", "b.mkv", "c.mkv"]);
    const reordered = reorderPlaylist(document, [at(document.entries, 2).id], clock.now);

    expect(ids(reordered)).toEqual(["c.mkv", "a.mkv", "b.mkv"]);
  });

  it("ignores ids that are not in the document", () => {
    const document = playlist("List", ["a.mkv", "b.mkv"]);
    const reordered = reorderPlaylist(
      document,
      ["pli:ghost", at(document.entries, 1).id],
      clock.now,
    );
    expect(ids(reordered)).toEqual(["b.mkv", "a.mkv"]);
  });
});

describe("renamePlaylist / describePlaylist", () => {
  it("returns the same document when the name did not change", () => {
    // Referential equality is what makes a no-op edit cost no write.
    const document = playlist("Road trip");
    expect(renamePlaylist(document, "Road trip", clock.now)).toBe(document);
    expect(renamePlaylist(document, "  Road trip  ", clock.now)).toBe(document);
    expect(renamePlaylist(document, "Other", clock.now).name).toBe("Other");
  });

  it("turns a cleared name into the default rather than storing a nameless row", () => {
    // Clearing the field and saving is a real user action; a playlist with no
    // name is unreachable in the sidebar, so the module's rule is that a
    // playlist always has a name.
    const cleared = renamePlaylist(playlist("Road trip"), "   ", clock.now);
    expect(cleared.name).toBe("Untitled playlist");
  });

  it("clears a description that was emptied rather than storing whitespace", () => {
    const described = describePlaylist(playlist("List"), "  Films  ", clock.now);
    expect(described.description).toBe("Films");
    expect(describePlaylist(described, "Films", clock.now)).toBe(described);
    expect(describePlaylist(described, "   ", clock.now).description).toBeUndefined();
  });
});

describe("playlistSummary", () => {
  it("counts entries and totals the durations, without loading the entries", () => {
    const document = createPlaylistDocument(
      {
        name: "List",
        items: [
          { location: "/media/a.mkv", durationSeconds: 120 },
          { location: "/media/b.mkv", durationSeconds: 61 },
          { location: "https://example.com/live.m3u8" },
        ],
      },
      clock.now,
    );
    const summary = playlistSummary(document);

    expect(summary.entryCount).toBe(3);
    expect(summary.totalDurationSeconds).toBe(181);
    expect("entries" in summary).toBe(false);
  });
});

// --- Import / export -------------------------------------------------------

const M3U = [
  "#EXTM3U",
  "#PLAYLIST:Ana's list",
  "#EXTINF:120,Episode 1",
  "/media/shows/ep1.mkv",
  "#EXTGRP:Shows",
  "#EXTINF:-1,Channel One",
  "https://example.com/live.m3u8",
  "",
].join("\n");

describe("importPlaylistDocument", () => {
  it("takes the name from the file, then from the caller, then from the filename", () => {
    expect(importPlaylistDocument(M3U, {}, clock.now).document.name).toBe("Ana's list");
    expect(
      importPlaylistDocument("#EXTM3U\n#EXTINF:1,a\n/x.mkv\n", { name: "Named" }, clock.now)
        .document.name,
    ).toBe("Named");
    expect(
      importPlaylistDocument(
        "#EXTM3U\n#EXTINF:1,a\n/x.mkv\n",
        { importedFrom: "/tmp/road trip.m3u8" },
        clock.now,
      ).document.name,
    ).toBe("road trip");
  });

  it("maps entries onto the stored shape, identity included", () => {
    const imported = importPlaylistDocument(M3U, {}, clock.now);
    const first = at(imported.document.entries, 0);

    expect(first.title).toBe("Episode 1");
    expect(first.durationSeconds).toBe(120);
    expect(first.isStream).toBe(false);
    expect(first.mediaId?.startsWith("file:")).toBe(true);

    const second = at(imported.document.entries, 1);
    expect(second.isUrl).toBe(true);
    expect(second.isStream).toBe(true);
  });

  it("reports what the parser refused instead of dropping it quietly", () => {
    const hostile = [
      "#EXTM3U",
      "#EXTINF:1,Click me",
      "javascript:alert(1)",
      "#EXTINF:1,ok",
      "/media/a.mkv",
    ].join("\n");
    const imported = importPlaylistDocument(hostile, {}, clock.now);

    expect(imported.document.entries.length).toBe(1);
    expect(imported.warnings.join(" ")).toContain("javascript");
  });

  it("guards a local-path entry when the caller has no filesystem", () => {
    const web = importPlaylistDocument(M3U, { allowLocalPaths: false }, clock.now);
    expect(web.document.entries.length).toBe(1);
    expect(at(web.document.entries, 0).isUrl).toBe(true);
  });

  it("records that it was imported, and from where", () => {
    const imported = importPlaylistDocument(M3U, { importedFrom: "/tmp/list.m3u" }, clock.now);
    expect(imported.document.origin).toBe("imported");
    expect(imported.document.importedFrom).toBe("/tmp/list.m3u");
  });
});

describe("exportPlaylistDocument", () => {
  it("round-trips locations and titles through M3U", () => {
    const document = importPlaylistDocument(M3U, {}, clock.now).document;
    const roundTripped = importPlaylistDocument(
      exportPlaylistDocument(document),
      {},
      clock.now,
    ).document;

    expect(roundTripped.entries.map((entry) => entry.location)).toEqual(
      document.entries.map((entry) => entry.location),
    );
    expect(roundTripped.entries.map((entry) => entry.title)).toEqual(
      document.entries.map((entry) => entry.title),
    );
    expect(roundTripped.entries.map((entry) => entry.durationSeconds)).toEqual(
      document.entries.map((entry) => entry.durationSeconds),
    );
  });

  it("writes the playlist name and a header", () => {
    const text = exportPlaylistDocument(playlist("Road trip", ["/media/a.mkv"]));
    expect(text.startsWith("#EXTM3U")).toBe(true);
    expect(text).toContain("#PLAYLIST:Road trip");
  });

  it("does not launder a blocked scheme back out into a file", () => {
    // The entries are re-validated on the way out, so a playlist that passed
    // through Luma cannot hand another player a `javascript:` location.
    const document = createPlaylistDocument(
      { name: "Sneaky", items: [{ location: "https://ok.example.com/a.mkv" }] },
      clock.now,
    );
    const poisoned: PlaylistDocument = {
      ...document,
      entries: [
        ...document.entries,
        { ...at(document.entries, 0), id: "pli:x", location: "javascript:alert(1)" },
      ],
    };

    const text = exportPlaylistDocument(poisoned);
    expect(text).not.toContain("javascript:");
    expect(text).toContain("https://ok.example.com/a.mkv");
  });

  it("drops local paths when the caller says they are meaningless", () => {
    const text = exportPlaylistDocument(playlist("List", ["/media/a.mkv"]), {
      allowLocalPaths: false,
    });
    expect(text).not.toContain("/media/a.mkv");
  });
});
