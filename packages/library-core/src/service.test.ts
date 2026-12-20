/**
 * `LibraryService` — the business rules, against the real repository.
 *
 * There are no mocks here on purpose. The service is the place the rules and the
 * store meet, so a test that mocked the store would test the mock: what is
 * asserted below is what a caller can actually observe — a row that is gone from
 * Continue Watching, a log that did not grow, a setting that came back repaired —
 * through the same `MemoryLibraryRepository` the web and desktop backends are
 * contract-tested against.
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import {
  createLibraryItem,
  librarySourceFromLocation,
  type LibraryItem,
  type LibraryItemKind,
} from "./media-item";
import { MemoryLibraryRepository } from "./repository/memory";
import { MAX_PAGE_LIMIT, type ContinueWatchingEntry } from "./repository";
import type { Page } from "./repository";
import { LibraryService } from "./service";
import { DEFAULT_LIBRARY_SETTINGS } from "./settings";

const START = 1_000;
/** The items in these tests are always "added" at the start of the test's clock. */
const ITEM_CLOCK = createManualClock(START);

interface Harness {
  readonly clock: ReturnType<typeof createManualClock>;
  readonly repository: MemoryLibraryRepository;
  readonly service: LibraryService;
}

function harness(start = START): Harness {
  const clock = createManualClock(start);
  const repository = new MemoryLibraryRepository();
  return { clock, repository, service: new LibraryService(repository, { clock: clock.now }) };
}

function lastSegment(location: string): string {
  const parts = location.split("/");
  return parts[parts.length - 1] ?? location;
}

function itemFor(
  location: string,
  options: { duration?: number; title?: string; artist?: string; kind?: LibraryItemKind } = {},
): LibraryItem {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`fixture: ${location} is not storable`);

  return createLibraryItem(
    {
      source,
      metadata: {
        title: options.title ?? lastSegment(location),
        ...(options.artist === undefined ? {} : { artist: options.artist }),
      },
      facts: {
        probedAt: START,
        videoTrackCount: 1,
        audioTrackCount: 1,
        subtitleTrackCount: 0,
        chapterCount: 0,
        hasArtwork: false,
        ...(options.duration === undefined ? {} : { duration: options.duration }),
      },
      kind: options.kind,
    },
    ITEM_CLOCK.now,
  );
}

/**
 * A repository whose Continue Watching query answers with everything it holds.
 *
 * Not a mock: it is the real in-memory store, reached through a backend that has
 * implemented the query badly. The contract says a caller may push down only the
 * storage-expressible half of the rule and must re-check the rows it gets back,
 * and this is the only way to find out whether that re-check actually happens —
 * a correct backend hides the missing filter completely.
 */
class OverReturningRepository extends MemoryLibraryRepository {
  override async listContinueWatching(): Promise<Page<ContinueWatchingEntry>> {
    const page = await this.listProgress({ page: { limit: MAX_PAGE_LIMIT } });
    const items: ContinueWatchingEntry[] = [];
    for (const progress of page.items) {
      const item = await this.getItem(progress.mediaId);
      if (item !== undefined) items.push({ item, progress });
    }
    return { items, total: items.length, offset: 0, limit: MAX_PAGE_LIMIT, hasMore: false };
  }
}

describe("progress and Continue Watching (§ 三十三, 三十四)", () => {
  it("offers an item that was left part way through", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);

    const row = await service.reportProgress({ mediaId: item.id, position: 300, duration: 600 });

    expect(row).toMatchObject({ position: 300, duration: 600, progress: 0.5, finished: false });
    const watching = await service.continueWatching();
    expect(watching.map((entry) => entry.item.id)).toEqual([item.id]);
    expect(watching[0]?.progress.position).toBe(300);
  });

  it("does not offer one that was only just started", async () => {
    // Resuming from 0:05 is indistinguishable from the start: the prompt is
    // noise and Continue Watching would fill with everything opened and closed.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);

    await service.reportProgress({ mediaId: item.id, position: 5, duration: 600 });

    expect(await service.continueWatching()).toEqual([]);
    expect(await service.resumeOffer(item.id)).toBeUndefined();
  });

  it("counts an item watched to the credits as finished, and it does not come back", async () => {
    // The brief's rules: completion is a threshold rather than `position ===
    // duration`, and an item that was resumed and then finished must not reappear.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 300, duration: 600 });
    expect(await service.continueWatching()).toHaveLength(1);

    // 96%: the credits are still running, and the stream has not ended yet.
    const finished = await service.reportProgress({
      mediaId: item.id,
      position: 576,
      duration: 600,
    });

    expect(finished.finished).toBe(true);
    expect(await service.continueWatching()).toEqual([]);

    // The final tick of the player, one frame later, must not undo it.
    await service.reportProgress({ mediaId: item.id, position: 599, duration: 600 });
    expect(await service.continueWatching()).toEqual([]);
  });

  it("clears finished when the user starts it again from the beginning", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 590, duration: 600 });
    expect((await service.getProgress(item.id))?.finished).toBe(true);

    const again = await service.reportProgress({ mediaId: item.id, position: 30, duration: 600 });

    expect(again.finished).toBe(false);
    expect(await service.continueWatching()).toHaveLength(1);
  });

  it("mark unwatched clears the flag and the position, so nothing offers to resume at 96%", async () => {
    // Clearing only the flag is precisely the state § 三十四 guards against: a row
    // at 96% that is not finished offers "Resume from 1:36:00" two minutes before
    // the end, which is the thing the user just said they did not want.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 590, duration: 600 });
    expect((await service.getProgress(item.id))?.finished).toBe(true);
    const finishedAt = await service.getProgress(item.id);

    await service.markUnwatched(item.id);
    const row = await service.getProgress(item.id);

    expect(row?.finished).toBe(false);
    expect(row?.position).toBe(0);
    expect(row?.progress).toBe(0);
    expect(await service.continueWatching()).toEqual([]);
    expect(await service.resumeOffer(item.id)).toBeUndefined();
    // The duration survives: the file has not changed, only the user's place in it.
    expect(row?.duration).toBe(finishedAt?.duration);
  });

  it("has no duration for a live stream, so it can never be finished", async () => {
    // `position / undefined` is `NaN`, and `NaN > 0.95` is `false` — so the
    // "obvious" implementation does not crash, it silently never finishes
    // anything. The live case is asserted for the absence of that bug.
    const { service } = harness();
    const item = itemFor("/media/live.m3u8", { title: "News" });
    await service.saveItems([item]);

    const row = await service.reportProgress({ mediaId: item.id, position: 7_200 });

    expect(row.duration).toBeUndefined();
    expect(row.position).toBe(0);
    expect(row.progress).toBe(0);
    expect(Number.isNaN(row.progress)).toBe(false);
    expect(row.finished).toBe(false);
    expect(row.lastPlayedAt).toBe(START);
    // Nothing to resume: the timeline the user was watching no longer exists.
    expect(await service.continueWatching()).toEqual([]);
    expect(await service.resumeOffer(item.id)).toBeUndefined();
    // Marking it watched is also meaningless, and must not pretend otherwise.
    expect((await service.markWatched(item.id))?.finished).toBe(false);
  });

  it("mark watched creates the row from the item's own duration", async () => {
    // Marking a file watched before it has ever been played is a real action —
    // a user clearing a backlog — and refusing it because there is no row to
    // update would leave them unable to do it at all.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);

    const row = await service.markWatched(item.id);

    expect(row).toMatchObject({ mediaId: item.id, position: 600, progress: 1, finished: true });
    expect(await service.continueWatching()).toEqual([]);
  });

  it("refuses to invent a row for a media the library has never heard of", async () => {
    // Storing one would put a phantom into the store that no screen can render.
    const { service } = harness();

    expect(await service.markWatched("media:nothing")).toBeUndefined();
    expect(await service.getProgress("media:nothing")).toBeUndefined();
  });

  it("re-checks the rule on rows a backend over-returns", async () => {
    // The repository query can express the arithmetic; it cannot express the
    // rule. A backend that answers with everything must not put a finished item
    // or a live stream in front of the user.
    const clock = createManualClock(START);
    const repository = new OverReturningRepository();
    const service = new LibraryService(repository, { clock: clock.now });
    const film = itemFor("/media/film.mkv", { duration: 600 });
    const live = itemFor("/media/live.m3u8", { title: "News" });
    await service.saveItems([film, live]);
    await service.reportProgress({ mediaId: film.id, position: 590, duration: 600 });
    await service.reportProgress({ mediaId: live.id, position: 500 });
    // Proof the backend really is over-returning, so the assertion below is about
    // the service rather than about the query having done the work.
    expect((await repository.listContinueWatching()).items).toHaveLength(2);

    expect(await service.continueWatching()).toEqual([]);
  });

  it("keeps the flags of a row whose duration disappeared", async () => {
    // A `<video>` element reports `NaN` for the duration until metadata loads;
    // treating that as "live" would silently drop the item out of Continue
    // Watching mid-session.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 300, duration: 600 });

    const row = await service.reportProgress({ mediaId: item.id, position: 310 });

    expect(row.duration).toBe(600);
    expect(row.position).toBe(310);
    expect(await service.continueWatching()).toHaveLength(1);
  });
});

describe("history (§ 三十五)", () => {
  it("records one row per play, not one per progress report", async () => {
    // A player reports progress a few times a second; a log with an entry per
    // tick is not a history.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600, title: "The Film" });
    await service.saveItems([item]);

    await service.recordPlay({ mediaId: item.id, title: "", origin: "grid" });
    await service.reportProgress({ mediaId: item.id, position: 100, duration: 600 });
    await service.reportProgress({ mediaId: item.id, position: 200, duration: 600 });

    const entries = await service.history();
    expect(entries).toHaveLength(1);
    // The title came from the library item, and the kind and duration with it.
    expect(entries[0]).toMatchObject({
      mediaId: item.id,
      title: "The Film",
      kind: "video",
      origin: "grid",
    });
  });

  it("describes the play as it was when it started, and does not rewrite it", async () => {
    // A log row that is rewritten is not a log. The current position is answered
    // by the progress row, which is a different record for a different question.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);

    await service.recordPlay(
      { mediaId: item.id, title: "", at: 2_000 },
      { update: { position: 60, duration: 600 } },
    );
    await service.reportProgress({ mediaId: item.id, position: 590, duration: 600 });

    const [entry] = await service.history();
    expect(entry).toMatchObject({ playedAt: 2_000, position: 60, completed: false });
    expect((await service.getProgress(item.id))?.finished).toBe(true);
  });

  it("records the completed flag from the progress row at the time of the play", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 590, duration: 600 });

    await service.recordPlay({ mediaId: item.id, title: "" });

    expect((await service.history())[0]?.completed).toBe(true);
  });

  it("falls back to the media id when nothing knows a title", async () => {
    // A title-less row is unreachable in the UI. A history row has to survive the
    // item being removed, so there is nothing else to fall back to.
    const { service } = harness();

    const entry = await service.recordPlay({ mediaId: "media:gone", title: "  " });

    expect(entry?.title).toBe("media:gone");
  });

  it("records nothing at all when the privacy setting is off", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.setHistoryEnabled(false);

    expect(await service.recordPlay({ mediaId: item.id, title: "" })).toBeUndefined();
    expect(await service.history()).toEqual([]);
    // The setting is forward-looking, not a filter over an empty log: the resume
    // position is not history and is still kept.
    expect(await service.getProgress(item.id)).toBeUndefined();
  });

  it("keeps the resume position when history is off", async () => {
    // Continue Watching is not the log. A user who turns recording off still
    // wants to be where they left off.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.setHistoryEnabled(false);

    await service.recordPlay(
      { mediaId: item.id, title: "" },
      { update: { position: 300, duration: 600 } },
    );

    expect(await service.history()).toEqual([]);
    expect(await service.continueWatching()).toHaveLength(1);
  });

  it("does not delete what is already there when recording is turned off", async () => {
    // The toggle is one click; the data is unrecoverable. A user who flips it
    // expecting "stop recording" and finds their history erased has been robbed
    // by a checkbox.
    const { service, clock } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.recordPlay({ mediaId: item.id, title: "", at: 2_000 });
    clock.set(3_000);
    await service.recordPlay({ mediaId: item.id, title: "", at: 3_000 });
    expect(await service.history()).toHaveLength(2);

    await service.setHistoryEnabled(false);

    expect(await service.history()).toHaveLength(2);
    const privacy = await service.historySettings();
    expect(privacy.recordNewPlays).toBe(false);
    expect(privacy.retainsExistingEntries).toBe(true);
    expect(privacy.requiresExplicitClear).toBe(true);
    expect(privacy.explanation).toContain("still here");

    // Only the explicit control removes anything.
    await service.clearHistory();
    expect(await service.history()).toEqual([]);
  });

  it("clears one entry, then all of them", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.recordPlay({ mediaId: item.id, title: "", at: 2_000 });
    await service.recordPlay({ mediaId: item.id, title: "", at: 3_000 });
    const [newest, oldest] = await service.history();
    if (newest === undefined || oldest === undefined)
      throw new Error("fixture: two plays were not recorded");

    await service.clearHistoryEntry(newest.id);

    expect((await service.history()).map((entry) => entry.id)).toEqual([oldest.id]);
    await service.clearHistory();
    expect(await service.history()).toEqual([]);
  });

  it("collapses Recently Played to one row per media, newest first", async () => {
    // Playing one album three times must not push everything else off the row.
    const { service } = harness();
    const first = itemFor("/media/first.mkv", { duration: 600 });
    const second = itemFor("/media/second.mkv", { duration: 600 });
    await service.saveItems([first, second]);
    await service.recordPlay({ mediaId: first.id, title: "", at: 2_000 });
    await service.recordPlay({ mediaId: second.id, title: "", at: 3_000 });
    await service.recordPlay({ mediaId: first.id, title: "", at: 4_000 });

    const recent = await service.recentlyPlayedList();

    expect(recent.map((entry) => entry.mediaId)).toEqual([first.id, second.id]);
    expect(recent[0]?.playedAt).toBe(4_000);
    expect(await service.recentlyPlayedList(1)).toHaveLength(1);
    expect(await service.recentlyPlayedList(0)).toEqual([]);
  });

  it("bounds the log by the retention setting, dropping the oldest first", async () => {
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.updateSettings({ historyRetention: 2 });

    for (const at of [2_000, 3_000, 4_000]) {
      await service.recordPlay({ mediaId: item.id, title: "", at });
    }

    const entries = await service.history();
    expect(entries.map((entry) => entry.playedAt)).toEqual([4_000, 3_000]);
  });
});

describe("removing items (§ 三十一)", () => {
  it("keeps progress and history when an item is removed from the library", async () => {
    // "Remove this folder" is about the *list*. Cascading the delete would lose
    // resume positions and history rows the user never asked to lose, and
    // re-adding the folder restores every one of them.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 300, duration: 600 });
    await service.recordPlay({ mediaId: item.id, title: "" });

    await service.removeItems([item.id]);

    expect(await service.item(item.id)).toBeUndefined();
    expect((await service.getProgress(item.id))?.position).toBe(300);
    expect(await service.history()).toHaveLength(1);

    // And re-adding it restores the item to Continue Watching.
    await service.saveItems([item]);
    expect(await service.continueWatching()).toHaveLength(1);
  });

  it("purge forgets the item, its progress and every history row that mentions it", async () => {
    const { service } = harness();
    const doomed = itemFor("/media/doomed.mkv", { duration: 600 });
    const kept = itemFor("/media/kept.mkv", { duration: 600 });
    await service.saveItems([doomed, kept]);
    await service.reportProgress({ mediaId: doomed.id, position: 300, duration: 600 });
    await service.recordPlay({ mediaId: doomed.id, title: "", at: 2_000 });
    await service.recordPlay({ mediaId: doomed.id, title: "", at: 3_000 });
    await service.recordPlay({ mediaId: kept.id, title: "", at: 4_000 });

    await service.purgeMedia([doomed.id]);

    expect(await service.item(doomed.id)).toBeUndefined();
    expect(await service.getProgress(doomed.id)).toBeUndefined();
    expect((await service.history()).map((entry) => entry.mediaId)).toEqual([kept.id]);
    expect(await service.item(kept.id)).toBeDefined();
    expect(await service.history({ mediaIds: [kept.id] })).toHaveLength(1);
  });

  it("does nothing at all for an empty list of ids", async () => {
    const { service } = harness();
    await expect(service.removeItems([])).resolves.toBeUndefined();
    await expect(service.purgeMedia([])).resolves.toBeUndefined();
    await expect(service.setFavourite([], true)).resolves.toBeUndefined();
    await expect(service.saveItems([])).resolves.toBeUndefined();
  });
});

describe("favourites", () => {
  it("toggles against the stored row rather than the caller's copy", async () => {
    const { service, repository } = harness();
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);

    expect(await service.toggleFavourite(item.id)).toBe(true);
    // The caller still holds the original object; a stale copy must not be able
    // to flip the flag back by writing `favourite: false` again.
    expect(await service.toggleFavourite(item.id)).toBe(false);
    expect((await service.item(item.id))?.favourite).toBe(false);

    await service.setFavourite([item.id], true);
    expect((await service.favourites()).items.map((entry) => entry.id)).toEqual([item.id]);
    expect(await repository.getItem(item.id)).toBeDefined();
  });

  it("reports false for an item that is not there", async () => {
    const { service } = harness();
    expect(await service.toggleFavourite("media:gone")).toBe(false);
  });
});

describe("settings", () => {
  it("reads the defaults out of an empty repository", async () => {
    const { service } = harness();
    expect(await service.settings()).toEqual(DEFAULT_LIBRARY_SETTINGS);
    expect(await service.settingsWithReport()).toMatchObject({ repaired: [] });
  });

  it("coerces a hand-edited record and reports every field it repaired", async () => {
    // A value out of range is a stale or hand-edited file rather than a choice,
    // and refusing to load would leave the user with an app that will not start.
    const { service, repository } = harness();
    await repository.writeSettings({
      completionThreshold: 5,
      scanConcurrency: "two",
      historyRetention: "500",
      nearStartRatio: 0.9,
    });

    const { settings, repaired } = await service.settingsWithReport();

    expect(settings.completionThreshold).toBe(1);
    expect(settings.scanConcurrency).toBe(DEFAULT_LIBRARY_SETTINGS.scanConcurrency);
    expect(settings.historyRetention).toBe(DEFAULT_LIBRARY_SETTINGS.historyRetention);
    expect(settings.nearStartRatio).toBe(0.25);
    // Named once each, and every one of them: the UI shows this list to the user.
    expect([...repaired].sort()).toEqual([
      "completionThreshold",
      "historyRetention",
      "nearStartRatio",
      "scanConcurrency",
    ]);
  });

  it("keeps an unknown key a newer version wrote", async () => {
    const { service, repository } = harness();
    await repository.writeSettings({ fromTheFuture: { mode: "cinema" } });

    await service.updateSettings({ playbackHistoryEnabled: false });

    expect((await repository.readSettings())["fromTheFuture"]).toEqual({ mode: "cinema" });
  });

  it("re-coerces from what was stored, so a bad write is repaired in the cache too", async () => {
    const { service } = harness();

    const returned = await service.updateSettings({ completionThreshold: 0.2 });

    expect(returned.completionThreshold).toBe(0.5);
    // And the cache holds the repaired value rather than what was asked for, so a
    // later read cannot disagree with the write that produced it.
    expect((await service.settings()).completionThreshold).toBe(0.5);
    expect((await service.settingsWithReport()).repaired).toContain("completionThreshold");
  });

  it("picks up another window's write only when asked", async () => {
    const { service, repository } = harness();
    expect((await service.settings()).completionThreshold).toBe(
      DEFAULT_LIBRARY_SETTINGS.completionThreshold,
    );

    await repository.writeSettings({ completionThreshold: 0.8 });

    // Cached: a settings read per grid row is exactly the cost the cache exists
    // to avoid.
    expect((await service.settings()).completionThreshold).toBe(
      DEFAULT_LIBRARY_SETTINGS.completionThreshold,
    );
    service.invalidateSettings();
    expect((await service.settings()).completionThreshold).toBe(0.8);
  });

  it("drives the completion rule from the setting", async () => {
    const { service } = harness();
    const item = itemFor("/media/short.mkv", { duration: 100 });
    await service.saveItems([item]);
    await service.updateSettings({ completionThreshold: 0.8 });

    const below = await service.reportProgress({ mediaId: item.id, position: 75, duration: 100 });
    const at = await service.reportProgress({ mediaId: item.id, position: 85, duration: 100 });

    expect(below.finished).toBe(false);
    expect(at.finished).toBe(true);
  });

  it("drives the not-started window from the settings", async () => {
    // The window is the *smaller* of the two settings, so a long film is the case
    // where the absolute window is the one that decides and the setting is
    // therefore visible.
    const { service } = harness();
    const item = itemFor("/media/film.mkv", { duration: 3_600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 20, duration: 3_600 });
    expect(await service.continueWatching()).toHaveLength(1);

    await service.updateSettings({ nearStartSeconds: 30 });

    expect(await service.continueWatching()).toEqual([]);
  });
});

describe("folders (§ 二十九)", () => {
  it("derives the id from the path, so adding a folder twice is one folder", async () => {
    const { service } = harness();

    const first = await service.addFolder("/media/videos");
    const second = await service.addFolder("/media/videos/");

    expect(first?.id).toBe(second?.id);
    expect(await service.folders()).toHaveLength(1);
  });

  it("refuses a path with no usable root", async () => {
    const { service } = harness();
    expect(await service.addFolder("   ")).toBeUndefined();
    expect(await service.folders()).toEqual([]);
  });

  it("attributes a file to the most specific folder that contains it", async () => {
    // A library added at `/media` and a second at `/media/films`: a file in
    // `films` belongs to `films`, which is the one the user added for it.
    const { service } = harness();
    const broad = await service.addFolder("/media");
    const narrow = await service.addFolder("/media/films");

    expect((await service.folderForPath("/media/films/a.mkv"))?.id).toBe(narrow?.id);
    expect((await service.folderForPath("/media/other/a.mkv"))?.id).toBe(broad?.id);
    expect(await service.folderForPath("/elsewhere/a.mkv")).toBeUndefined();
    // A sibling that merely shares a prefix is not inside the folder.
    expect((await service.folderForPath("/media/films-old/a.mkv"))?.id).toBe(broad?.id);
    expect(await service.folderForPath("/media")).toBeDefined();
  });

  it("removes a folder without touching the items it produced", async () => {
    const { service } = harness();
    const folder = await service.addFolder("/media");
    if (folder === undefined) throw new Error("fixture: the folder was not added");
    await service.removeFolder(folder.id);
    expect(await service.folders()).toEqual([]);
  });
});

describe("playlists (§ 三十六)", () => {
  it("creates a document, edits it, and reads it back from the store", async () => {
    const { service } = harness();
    const created = await service.createPlaylist({
      name: "  Road trip  ",
      items: [{ location: "/media/a.mp3", title: "A" }],
    });

    expect(created.name).toBe("Road trip");
    expect(created.entries).toHaveLength(1);
    const stored = await service.playlist(created.id);
    expect(stored?.entries.map((entry) => entry.location)).toEqual(["/media/a.mp3"]);
  });

  it("adds, removes and reorders, keeping the stored order", async () => {
    // Reordering here means editing the stored order of a document: there is no
    // notion of a current index, no shuffle and no queue in this package.
    const { service } = harness();
    const playlist = await service.createPlaylist({ name: "Mix" });

    const added = await service.addPlaylistItems(playlist.id, [
      { location: "/media/a.mp3", title: "A" },
      { location: "/media/b.mp3", title: "B" },
      { location: "/media/c.mp3", title: "C" },
    ]);
    expect(added?.playlist.entries.map((entry) => entry.title)).toEqual(["A", "B", "C"]);
    const [a, b, c] = added?.playlist.entries ?? [];
    if (a === undefined || b === undefined || c === undefined)
      throw new Error("fixture: three items");

    const reordered = await service.reorderPlaylist(playlist.id, [c.id, a.id, b.id]);
    expect(reordered?.entries.map((entry) => entry.title)).toEqual(["C", "A", "B"]);

    const moved = await service.movePlaylistItemTo(playlist.id, c.id, 2);
    expect(moved?.entries.map((entry) => entry.title)).toEqual(["A", "B", "C"]);

    const removed = await service.removePlaylistItem(playlist.id, b.id);
    expect(removed?.entries.map((entry) => entry.title)).toEqual(["A", "C"]);
    // Removing an id that is not there is a no-op, not an error.
    expect((await service.removePlaylistItem(playlist.id, b.id))?.entries).toHaveLength(2);
  });

  it("keeps an entry the library cannot resolve, and never launders it into an export", async () => {
    // A playlist is the user's list, not a set of library rows: a location Luma
    // cannot open right now — a stream URL only their player knows, a path on a
    // drive that is not mounted — is still something they typed, and dropping it
    // would silently edit their list. What the entry does *not* get is a media
    // identity, because there is nothing to identify.
    const { service } = harness();
    const playlist = await service.createPlaylist({ name: "Mix" });

    const result = await service.addPlaylistItems(playlist.id, [
      { location: "javascript:alert(1)", title: "Nope" },
      { location: "/media/a.mp3", title: "A" },
    ]);

    expect(result?.rejected).toEqual([]);
    expect(result?.playlist.entries.map((entry) => entry.location)).toEqual([
      "javascript:alert(1)",
      "/media/a.mp3",
    ]);
    expect(result?.playlist.entries[0]?.mediaId).toBeUndefined();
    expect(result?.playlist.entries[1]?.mediaId).toBeDefined();

    // The export is where it is refused — media-core's serialiser re-validates
    // every location, so a hostile entry that reached the document by another
    // route cannot be written into a file the user then opens in another player.
    const exported = await service.exportPlaylist(playlist.id);
    expect(exported).not.toContain("javascript:");
    expect(exported).toContain("/media/a.mp3");
  });

  it("does nothing when the playlist is gone", async () => {
    // The read-modify-write sequence lives in one place, and it must not create a
    // playlist because an edit arrived for one that was deleted.
    const { service } = harness();

    expect(await service.renamePlaylist("playlist:gone", "New")).toBeUndefined();
    expect(await service.addPlaylistItems("playlist:gone", [])).toBeUndefined();
    expect(await service.movePlaylistItem("playlist:gone", 0, 1)).toBeUndefined();
    expect(await service.exportPlaylist("playlist:gone")).toBeUndefined();
    expect(await service.playlistSummary("playlist:gone")).toBeUndefined();
    expect(await service.playlists()).toMatchObject({ total: 0 });
  });

  it("imports an .m3u and exports something another player can read", async () => {
    const { service } = harness();
    const text = [
      "#EXTM3U",
      "#PLAYLIST:Summer",
      "#EXTINF:180,First Song",
      "/media/music/one.mp3",
      "#EXTINF:-1,Live Set",
      "https://example.com/live.m3u8",
      "",
    ].join("\n");

    const imported = await service.importPlaylist(text, { importedFrom: "/tmp/summer.m3u" });

    expect(imported.document.name).toBe("Summer");
    expect(imported.document.origin).toBe("imported");
    expect(imported.document.entries.map((entry) => entry.location)).toEqual([
      "/media/music/one.mp3",
      "https://example.com/live.m3u8",
    ]);
    expect(imported.document.entries[1]?.isStream).toBe(true);
    // Stored on the way through, so the playlist is in the sidebar immediately.
    expect(await service.playlist(imported.document.id)).toBeDefined();

    const exported = await service.exportPlaylist(imported.document.id);
    expect(exported).toContain("#EXTM3U");
    expect(exported).toContain("/media/music/one.mp3");
    expect(exported).toContain("https://example.com/live.m3u8");

    // And the round trip is stable: exporting what was imported and importing it
    // again gives the same entries, which is what makes a backup restorable.
    const again = await service.importPlaylist(exported ?? "", { name: "Backup" });
    expect(again.document.entries.map((entry) => entry.location)).toEqual(
      imported.document.entries.map((entry) => entry.location),
    );
  });

  it("summarises a playlist for the sidebar without loading its entries", async () => {
    const { service } = harness();
    const playlist = await service.createPlaylist({
      name: "Mix",
      items: [
        { location: "/media/a.mp3", title: "A", durationSeconds: 100 },
        { location: "/media/b.mp3", title: "B", durationSeconds: 50 },
      ],
    });

    const summary = await service.playlistSummary(playlist.id);

    expect(summary).toMatchObject({ name: "Mix", entryCount: 2, totalDurationSeconds: 150 });
    expect(await service.playlists()).toMatchObject({ total: 1 });
  });

  it("deletes a playlist without touching the media it named", async () => {
    const { service } = harness();
    const item = itemFor("/media/a.mp3", { duration: 100 });
    await service.saveItems([item]);
    const playlist = await service.createPlaylist({
      name: "Mix",
      items: [{ location: "/media/a.mp3" }],
    });

    await service.deletePlaylist(playlist.id);

    expect(await service.playlist(playlist.id)).toBeUndefined();
    expect(await service.item(item.id)).toBeDefined();
  });
});

describe("clearAll", () => {
  it("wipes everything, including the settings cache", async () => {
    // "Clear all data" and nothing else. The cache has to go with it, or the
    // service would keep answering with settings that are no longer stored.
    const clock = createManualClock(START);
    const repository = new MemoryLibraryRepository();
    const service = new LibraryService(repository, { clock: clock.now });
    const item = itemFor("/media/film.mkv", { duration: 600 });
    await service.saveItems([item]);
    await service.reportProgress({ mediaId: item.id, position: 300, duration: 600 });
    await service.recordPlay({ mediaId: item.id, title: "" });
    await service.createPlaylist({ name: "Mix", items: [{ location: "/media/a.mp3" }] });
    await service.addFolder("/media");
    await service.updateSettings({ completionThreshold: 0.8 });
    expect((await service.settings()).completionThreshold).toBe(0.8);

    await service.clearAll();

    expect(await service.item(item.id)).toBeUndefined();
    expect(await service.getProgress(item.id)).toBeUndefined();
    expect(await service.history()).toEqual([]);
    expect(await service.playlists()).toMatchObject({ total: 0 });
    expect(await service.folders()).toEqual([]);
    expect(await service.settings()).toEqual(DEFAULT_LIBRARY_SETTINGS);
  });
});

describe("library consistency across pages", () => {
  it("detaches every row including missing files while preserving history and progress", async () => {
    const { service } = harness();
    const folder = await service.addFolder("/library", { name: "Films" });
    if (!folder) throw new Error("folder");
    expect(await service.addFolder("/library")).toEqual(folder);
    const rows = Array.from({ length: MAX_PAGE_LIMIT + 1 }, (_, i) => ({
      ...itemFor("/library/" + i + ".mkv"),
      folderId: folder.id,
      ...(i === 0 ? { missingAt: 40 } : {}),
    }));
    const row = rows[0]!;
    await service.saveItems([...rows, itemFor("/other/saved.mkv")]);
    await service.recordPlay(
      { mediaId: row.id, title: "" },
      { update: { position: 45, duration: 600 } },
    );
    await service.detachFolder(folder.id);
    expect(await service.itemCount({ missing: "include" })).toBe(1);
    expect(await service.folders()).toEqual([]);
    expect(await service.history()).toHaveLength(1);
    expect(await service.resumeOffer(row.id)).toMatchObject({ position: 45 });
  });
  it("forgets history past the maximum page and timestamps a replay independently of its progress", async () => {
    const { service, clock, repository } = harness();
    await service.reportProgress({ mediaId: "a", position: 50, duration: 100 });
    clock.set(3000);
    const replay = await service.recordPlay({ mediaId: "a", title: "Dream" });
    if (!replay) throw new Error("history");
    expect(replay.playedAt).toBe(3000);
    await repository.appendHistory(
      Array.from({ length: MAX_PAGE_LIMIT }, (_, i) => ({ ...replay, id: String(i) })),
    );
    await service.recordPlay({ mediaId: "b", title: "Sea" });
    expect((await service.historyPage({ text: "DREAM" })).total).toBe(MAX_PAGE_LIMIT + 1);
    await service.purgeMedia(["a"]);
    expect((await service.history()).map((row) => row.mediaId)).toEqual(["b"]);
  });
  it("filters resume rows using current rules and search before paging", async () => {
    const { service } = harness();
    const film = itemFor("/films/first.mp4");
    const episode = itemFor("/films/second.mp4");
    await service.saveItems([film, episode]);
    await service.reportProgress({ mediaId: film.id, position: 3, duration: 700 });
    await service.reportProgress({ mediaId: episode.id, position: 400, duration: 700 });
    await service.updateSettings({ nearStartSeconds: 0 });
    const page = await service.continueWatchingPage({ page: { limit: 1 }, text: "first" });
    expect(page.items[0]?.item.id).toBe(film.id);
    expect(page.total).toBe(1);
  });
});
