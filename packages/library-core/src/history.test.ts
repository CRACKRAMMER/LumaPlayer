import { describe, expect, it } from "vitest";
import {
  DEFAULT_HISTORY_POLICY,
  MAX_HISTORY_RETENTION,
  historyPrivacy,
  normaliseRetention,
  recentlyPlayed,
  recordPlay,
  type HistoryEntry,
  type HistoryPolicy,
} from "./history";

const OFF: HistoryPolicy = { enabled: false, maxEntries: 100 };
const ON = DEFAULT_HISTORY_POLICY;

function entry(overrides: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: "hist:1",
    mediaId: "file:1",
    playedAt: 0,
    title: "Movie",
    completed: false,
    ...overrides,
  };
}

describe("recordPlay", () => {
  it("records nothing at all when history is disabled", () => {
    // The privacy rule is the whole point of the policy argument, and this is
    // the one place it can be enforced for every caller.
    expect(recordPlay({ mediaId: "file:1", title: "Movie" }, OFF, 1_000)).toBeUndefined();
  });

  it("records the event when it is enabled", () => {
    const recorded = recordPlay({ mediaId: "file:1", title: "Movie" }, ON, 1_000);
    expect(recorded?.playedAt).toBe(1_000);
    expect(recorded?.completed).toBe(false);
    expect(recorded?.id.startsWith("hist")).toBe(true);
  });

  it("gives two plays of one file two ids", () => {
    // History is a log: collapsing it here is what loses "what did I play?".
    const first = recordPlay({ mediaId: "file:1", title: "Movie" }, ON, 1);
    const second = recordPlay({ mediaId: "file:1", title: "Movie" }, ON, 2);
    expect(first?.id).not.toBe(second?.id);
  });

  it("falls back to the media id rather than storing an empty title", () => {
    // A title-less row is unreachable in the History screen.
    expect(recordPlay({ mediaId: "file:1", title: "   " }, ON, 0)?.title).toBe("file:1");
  });

  it("normalises the title and bounds its length", () => {
    const long = "x".repeat(600);
    const recorded = recordPlay({ mediaId: "file:1", title: "  A\n B  " }, ON, 0);
    expect(recorded?.title).toBe("A B");
    expect(recordPlay({ mediaId: "file:1", title: long }, ON, 0)?.title.length).toBe(512);
  });

  it("normalises the artist too, and omits absent optional fields", () => {
    const recorded = recordPlay(
      { mediaId: "file:1", title: "Song", artist: "  Ana\nMarie " },
      ON,
      0,
    );
    expect(recorded?.artist).toBe("Ana Marie");
    expect("kind" in (recorded as object)).toBe(false);
    expect("duration" in (recorded as object)).toBe(false);
    expect("origin" in (recorded as object)).toBe(false);
  });

  it("keeps the position, completion and origin it was given", () => {
    const recorded = recordPlay(
      {
        mediaId: "file:1",
        title: "Movie",
        position: 42,
        completed: true,
        origin: "drop",
        duration: 100,
        kind: "video",
      },
      ON,
      0,
    );
    expect(recorded).toMatchObject({
      position: 42,
      completed: true,
      origin: "drop",
      duration: 100,
      kind: "video",
    });
  });

  it("takes an explicit timestamp over the clock", () => {
    expect(recordPlay({ mediaId: "file:1", title: "Movie", at: 77 }, ON, 1_000)?.playedAt).toBe(77);
  });
});

describe("recentlyPlayed", () => {
  const log = [
    entry({ id: "a", mediaId: "file:1", playedAt: 50 }),
    entry({ id: "b", mediaId: "file:2", playedAt: 40 }),
    entry({ id: "c", mediaId: "file:1", playedAt: 30 }),
    entry({ id: "d", mediaId: "file:3", playedAt: 20 }),
    entry({ id: "e", mediaId: "file:2", playedAt: 10 }),
  ];

  it("collapses to one row per media, keeping the most recent", () => {
    // Playing one album three times must not push everything else off the row.
    const played = recentlyPlayed(log, 10);
    expect(played.map((value) => value.id)).toEqual(["a", "b", "d"]);
  });

  it("honours the limit and the empty case", () => {
    expect(recentlyPlayed(log, 2).map((value) => value.id)).toEqual(["a", "b"]);
    expect(recentlyPlayed(log, 0)).toEqual([]);
    expect(recentlyPlayed(log, -1)).toEqual([]);
  });
});

describe("normaliseRetention", () => {
  it("clamps into a range that still bounds the log", () => {
    // Letting a setting raise the cap without limit puts unbounded growth back,
    // just opt-in.
    expect(normaliseRetention(undefined)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(normaliseRetention(0)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(normaliseRetention(-5)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(normaliseRetention(Number.NaN)).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(normaliseRetention(1e9)).toBe(MAX_HISTORY_RETENTION);
    expect(normaliseRetention(12.7)).toBe(12);
    expect(normaliseRetention(250)).toBe(250);
  });
});

describe("historyPrivacy", () => {
  it("says a disabled history keeps what is already there", () => {
    // The toggle is one click, the data is unrecoverable, and a user who flips
    // it expecting "stop recording" must not find their history erased.
    const privacy = historyPrivacy(OFF);
    expect(privacy.recordNewPlays).toBe(false);
    expect(privacy.retainsExistingEntries).toBe(true);
    expect(privacy.requiresExplicitClear).toBe(true);
    expect(privacy.explanation).toContain("not removed unless");
  });

  it("says an enabled history records plays", () => {
    const privacy = historyPrivacy(ON);
    expect(privacy.recordNewPlays).toBe(true);
    expect(privacy.explanation).toContain("History");
  });
});
