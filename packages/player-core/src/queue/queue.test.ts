import { describe, expect, it } from "vitest";

import { urlSource, type MediaSource } from "@luma/media-core";

import {
  DEFAULT_SHUFFLE_SEED,
  EMPTY_QUEUE,
  advance,
  clear,
  createQueue,
  currentEntry,
  currentPosition,
  enqueue,
  enqueueNext,
  findEntry,
  isEmpty,
  jumpTo,
  isShuffled,
  move,
  orderedEntries,
  playOrder,
  remove,
  reshuffle,
  retreat,
  setRepeat,
  setShuffle,
  upcomingEntries,
  type PlaybackQueue,
  type QueueEntry,
} from "./index";

function entry(id: string): QueueEntry {
  const source: MediaSource = urlSource(`https://example.test/${id}.mp4`, {
    origin: "playlist",
  });
  return { id, source, title: id };
}

function queueOf(...ids: string[]): QueueEntry[] {
  return ids.map(entry);
}

/** The ids in the order they would be played. */
function order(queue: PlaybackQueue): readonly string[] {
  return playOrder(queue);
}

describe("construction", () => {
  it("starts empty with nothing current", () => {
    expect(isEmpty(EMPTY_QUEUE)).toBe(true);
    expect(EMPTY_QUEUE.currentId).toBeNull();
    expect(currentEntry(EMPTY_QUEUE)).toBeUndefined();
    expect(currentPosition(EMPTY_QUEUE)).toBe(-1);
  });

  it("makes the first entry current by default", () => {
    const queue = createQueue(queueOf("a", "b", "c"));
    expect(queue.currentId).toBe("a");
    expect(currentEntry(queue)?.id).toBe("a");
  });

  it("keeps a usable cursor when an initial list repeats ids or omits its start entry", () => {
    const queue = createQueue(queueOf("a", "a", "b"), { startAtId: "gone" });
    expect(queue.currentId).toBe("a");
    expect(queue.entries.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("honours startAtId", () => {
    expect(createQueue(queueOf("a", "b", "c"), { startAtId: "c" }).currentId).toBe("c");
  });

  it("keeps startAtId when shuffle moves that entry", () => {
    // The nasty combination: shuffle on *and* an explicit start. The current
    // entry is tracked by id, so it must survive the permutation regardless of
    // where the shuffle put it.
    const queue = createQueue(queueOf("a", "b", "c", "d", "e"), {
      shuffle: true,
      startAtId: "d",
    });
    expect(queue.currentId).toBe("d");
    expect(currentPosition(queue)).toBe(0);
    expect(order(queue)[0]).toBe("d");
  });
});

describe("enqueue", () => {
  it("appends to the end", () => {
    const queue = enqueue(createQueue(queueOf("a")), entry("b"));
    expect(order(queue)).toEqual(["a", "b"]);
  });

  it("accepts a list", () => {
    const queue = enqueue(EMPTY_QUEUE, queueOf("a", "b", "c"));
    expect(order(queue)).toEqual(["a", "b", "c"]);
  });

  it("makes the first entry added to an empty queue current", () => {
    // "Add one track, press play" must work without a separate jumpTo.
    expect(enqueue(EMPTY_QUEUE, entry("a")).currentId).toBe("a");
  });

  it("does not steal the current entry when the queue is non-empty", () => {
    const queue = enqueue(createQueue(queueOf("a", "b")), entry("c"));
    expect(queue.currentId).toBe("a");
  });

  it("ignores an entry whose id is already present", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(enqueue(before, entry("a"))).toBe(before);
  });

  it("ignores duplicates within the same batch", () => {
    const queue = enqueue(EMPTY_QUEUE, queueOf("a", "a", "b"));
    expect(order(queue)).toEqual(["a", "b"]);
  });

  it("returns the same queue for an empty batch", () => {
    const before = createQueue(queueOf("a"));
    expect(enqueue(before, [])).toBe(before);
  });

  it("appends to the end of the play order while shuffled", () => {
    // Not to the end of `entries`: while shuffled, the permutation is the
    // sequence the user sees, so a new track goes after the last one in it.
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c")), true);
    const queue = enqueue(shuffled, entry("d"));
    expect(order(queue)).toEqual([...order(shuffled), "d"]);
    expect(queue.entries.map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("enqueueNext", () => {
  it("inserts directly after the current entry", () => {
    const queue = enqueueNext(createQueue(queueOf("a", "b", "c")), entry("x"));
    expect(order(queue)).toEqual(["a", "x", "b", "c"]);
    expect(queue.currentId).toBe("a");
  });

  it("keeps the inserted order for a batch", () => {
    const queue = enqueueNext(createQueue(queueOf("a", "b")), queueOf("x", "y"));
    expect(order(queue)).toEqual(["a", "x", "y", "b"]);
  });

  it("appends when nothing is current", () => {
    const empty: PlaybackQueue = { ...createQueue(queueOf("a")), currentId: null };
    const queue = enqueueNext(empty, entry("x"));
    expect(order(queue)).toEqual(["a", "x"]);
    expect(queue.currentId).toBe("a");
  });

  it("inserts after the current entry in the shuffled order", () => {
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c", "d")), true, 7);
    const queue = enqueueNext(shuffled, entry("x"));

    const after = order(queue);
    expect(after.indexOf("x")).toBe(after.indexOf(queue.currentId!) + 1);
    // Everyone who was already queued keeps their relative position.
    expect(after.filter((id) => id !== "x")).toEqual(order(shuffled));
  });

  it("ignores entries already present", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(enqueueNext(before, entry("b"))).toBe(before);
  });
});

describe("removing", () => {
  it("removes a non-current entry and leaves the current one alone", () => {
    const queue = remove(createQueue(queueOf("a", "b", "c")), "b");
    expect(order(queue)).toEqual(["a", "c"]);
    expect(queue.currentId).toBe("a");
  });

  it("advances to the next entry when the current one is removed", () => {
    const queue = remove(createQueue(queueOf("a", "b", "c"), { startAtId: "b" }), "b");
    expect(queue.currentId).toBe("c");
  });

  it("falls back to the previous entry when the last one is removed", () => {
    const queue = remove(createQueue(queueOf("a", "b", "c"), { startAtId: "c" }), "c");
    expect(queue.currentId).toBe("b");
  });

  it("clears the current entry when the queue empties", () => {
    const queue = remove(createQueue(queueOf("a")), "a");
    expect(isEmpty(queue)).toBe(true);
    expect(queue.currentId).toBeNull();
  });

  it("returns the same queue for an unknown id", () => {
    const before = createQueue(queueOf("a"));
    expect(remove(before, "zzz")).toBe(before);
  });

  it("keeps the permutation a permutation after a removal", () => {
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c", "d")), true, 3);
    const queue = remove(shuffled, "b");
    expect([...order(queue)].sort()).toEqual(["a", "c", "d"]);
    expect(orderedEntries(queue).map((e) => e.id)).toEqual(order(queue));
  });
});

describe("clear", () => {
  it("empties the queue but keeps the repeat preference", () => {
    const queue = clear(setRepeat(createQueue(queueOf("a", "b")), "all"));
    expect(isEmpty(queue)).toBe(true);
    expect(queue.repeat).toBe("all");
    expect(isShuffled(queue)).toBe(false);
  });

  it("returns the same queue when already empty", () => {
    expect(clear(EMPTY_QUEUE)).toBe(EMPTY_QUEUE);
  });
});

describe("move", () => {
  it("reorders without changing the current entry", () => {
    // Dragging a track must not change what is playing. This is the whole
    // reason the current entry is tracked by id rather than by index.
    const queue = move(createQueue(queueOf("a", "b", "c")), "c", 0);
    expect(order(queue)).toEqual(["c", "a", "b"]);
    expect(queue.currentId).toBe("a");
  });

  it("clamps a target index past either end", () => {
    const base = createQueue(queueOf("a", "b", "c"));
    expect(order(move(base, "a", 99))).toEqual(["b", "c", "a"]);
    expect(order(move(base, "c", -5))).toEqual(["c", "a", "b"]);
  });

  it("is a no-op when the index does not change", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(move(before, "b", 1)).toBe(before);
  });

  it("ignores an unknown id", () => {
    const before = createQueue(queueOf("a"));
    expect(move(before, "zzz", 0)).toBe(before);
  });

  it("reorders the entries themselves when shuffle is off", () => {
    // So that turning shuffle on later permutes the order the user arranged,
    // not the order they had before they arranged it.
    const queue = move(createQueue(queueOf("a", "b", "c")), "c", 0);
    expect(queue.entries.map((e) => e.id)).toEqual(["c", "a", "b"]);
  });

  it("reorders the permutation, not the entries, when shuffle is on", () => {
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c")), true, 11);
    const queue = move(shuffled, order(shuffled)[2]!, 0);

    expect(queue.entries.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(order(queue)[0]).toBe(order(shuffled)[2]);
  });
});

describe("jumpTo", () => {
  it("changes the current entry", () => {
    expect(jumpTo(createQueue(queueOf("a", "b")), "b").currentId).toBe("b");
  });

  it("ignores an unknown id rather than clearing the current entry", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(jumpTo(before, "zzz")).toBe(before);
  });

  it("returns the same queue when already current", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(jumpTo(before, "a")).toBe(before);
  });
});

describe("shuffle", () => {
  it("is off by default", () => {
    const queue = createQueue(queueOf("a", "b"));
    expect(isShuffled(queue)).toBe(false);
    expect(order(queue)).toEqual(["a", "b"]);
  });

  it("produces a permutation of the queue, not a subset", () => {
    const queue = setShuffle(createQueue(queueOf("a", "b", "c", "d", "e", "f")), true, 42);
    expect([...order(queue)].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("is deterministic for a given seed", () => {
    const base = createQueue(queueOf("a", "b", "c", "d", "e"));
    expect(order(setShuffle(base, true, 99))).toEqual(order(setShuffle(base, true, 99)));
  });

  it("threads the seed through rather than accepting and ignoring it", () => {
    // Deliberately not "seed 1 differs from seed 2": with n entries there are
    // only n! permutations, so any two particular seeds can collide by chance
    // (seeds 2 and 3 do, for four entries). Asserting over a range instead
    // tests that the seed reaches the generator without being flaky.
    const base = createQueue(queueOf("a", "b", "c", "d", "e", "f"));
    const orders = new Set(
      Array.from({ length: 30 }, (_, i) => order(setShuffle(base, true, i + 1)).join("")),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it("draws from many different permutations, not a handful", () => {
    // A weak generator collapses onto a few orders. Thirty seeds over six
    // entries should land on far more than a couple of distinct sequences.
    const base = createQueue(queueOf("a", "b", "c", "d", "e", "f"));
    const orders = new Set(
      Array.from({ length: 100 }, (_, i) => order(setShuffle(base, true, i + 1)).join("")),
    );
    expect(orders.size).toBeGreaterThan(50);
  });

  it("puts the current entry first so next walks into the shuffled rest", () => {
    const base = createQueue(queueOf("a", "b", "c", "d", "e"), { startAtId: "c" });
    const queue = setShuffle(base, true, 5);
    expect(order(queue)[0]).toBe("c");
    expect(queue.currentId).toBe("c");
    expect(currentPosition(queue)).toBe(0);
  });

  it("does not reshuffle when turned off and on again", () => {
    // The defect this guards: if disabling discarded the seed, re-enabling
    // would have to draw a fresh permutation and the user would lose their
    // place in a sequence they were part-way through.
    const base = createQueue(queueOf("a", "b", "c", "d", "e", "f"));
    const on = setShuffle(base, true, 21);
    const off = setShuffle(on, false);
    const again = setShuffle(off, true);

    expect(order(again)).toEqual(order(on));
    expect(again.shuffle.seed).toBe(21);
  });

  it("retains the seed while disabled", () => {
    const off = setShuffle(setShuffle(createQueue(queueOf("a", "b")), true, 77), false);
    expect(off.shuffle.enabled).toBe(false);
    expect(off.shuffle.seed).toBe(77);
  });

  it("restores the original order exactly when turned off", () => {
    const base = createQueue(queueOf("a", "b", "c", "d"));
    const off = setShuffle(setShuffle(base, true, 8), false);
    expect(order(off)).toEqual(["a", "b", "c", "d"]);
  });

  it("is idempotent when already enabled with the same seed", () => {
    const on = setShuffle(createQueue(queueOf("a", "b")), true, 4);
    expect(setShuffle(on, true, 4)).toBe(on);
    expect(setShuffle(on, true)).toBe(on);
  });

  it("moving the current entry keeps it current across the permutation", () => {
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c", "d")), true, 17);
    const playing = shuffled.currentId!;
    const queue = setShuffle(setShuffle(shuffled, false), true);
    expect(queue.currentId).toBe(playing);
  });

  it("reshuffles from a new seed without changing the current entry", () => {
    const shuffled = setShuffle(createQueue(queueOf("a", "b", "c", "d", "e")), true, 2);
    const playing = shuffled.currentId!;
    const before = order(shuffled).join();

    // Any particular pair of seeds can happen to produce the same order — with
    // five entries there are only 120 permutations — so search for a seed that
    // differs rather than assuming two chosen ones do.
    const changed = Array.from({ length: 20 }, (_, i) => i + 100)
      .map((seed) => reshuffle(shuffled, seed))
      .find((candidate) => order(candidate).join() !== before);

    expect(changed).toBeDefined();
    expect(changed!.currentId).toBe(playing);
    expect(order(changed!)[0]).toBe(playing);
  });

  it("ignores reshuffle when shuffle is off", () => {
    const before = createQueue(queueOf("a", "b"));
    expect(reshuffle(before, 5)).toBe(before);
  });

  it("uses a fixed default seed so runs are reproducible", () => {
    const base = createQueue(queueOf("a", "b", "c", "d", "e"));
    expect(order(setShuffle(base, true))).toEqual(
      order(setShuffle(base, true, DEFAULT_SHUFFLE_SEED)),
    );
  });

  it("shuffles a single-entry queue trivially", () => {
    const queue = setShuffle(createQueue(queueOf("a")), true, 1);
    expect(order(queue)).toEqual(["a"]);
  });
});

describe("setRepeat", () => {
  it("changes the mode", () => {
    expect(setRepeat(EMPTY_QUEUE, "one").repeat).toBe("one");
  });

  it("returns the same queue for the same mode", () => {
    expect(setRepeat(EMPTY_QUEUE, "off")).toBe(EMPTY_QUEUE);
  });
});

describe("advance", () => {
  it("steps to the next entry", () => {
    const result = advance(createQueue(queueOf("a", "b", "c")));
    expect(result.entry?.id).toBe("b");
    expect(result.queue.currentId).toBe("b");
    expect(result.reason).toBe("next");
  });

  it("returns the entry moved to, not the one moved from", () => {
    const result = advance(createQueue(queueOf("a", "b", "c")));
    expect(result.entry?.id).not.toBe("a");
  });

  it("stops at the end with repeat off", () => {
    const result = advance(createQueue(queueOf("a", "b"), { startAtId: "b" }));
    expect(result.entry).toBeUndefined();
    expect(result.reason).toBe("end-of-queue");
    // The queue is left intact so pressing play replays the current entry.
    expect(result.queue.currentId).toBe("b");
  });

  it("wraps to the first entry with repeat all", () => {
    const base = setRepeat(createQueue(queueOf("a", "b"), { startAtId: "b" }), "all");
    const result = advance(base);
    expect(result.entry?.id).toBe("a");
    expect(result.reason).toBe("wrapped");
  });

  it("repeats the current entry on auto-advance with repeat one", () => {
    const base = setRepeat(createQueue(queueOf("a", "b")), "one");
    const result = advance(base, "auto");
    expect(result.entry?.id).toBe("a");
    expect(result.reason).toBe("repeat-one");
    expect(result.queue).toBe(base);
  });

  it("still advances when the user presses next under repeat one", () => {
    // The distinction that makes `trigger` worth having: a track *ending* under
    // repeat-one repeats, a user *pressing next* does not.
    const base = setRepeat(createQueue(queueOf("a", "b")), "one");
    const result = advance(base, "user");
    expect(result.entry?.id).toBe("b");
    expect(result.reason).toBe("next");
  });

  it("reports empty for an empty queue", () => {
    const result = advance(EMPTY_QUEUE);
    expect(result.entry).toBeUndefined();
    expect(result.reason).toBe("empty");
    expect(result.queue).toBe(EMPTY_QUEUE);
  });

  it("walks the whole queue in play order, wrapping at the end", () => {
    const base = setShuffle(setRepeat(createQueue(queueOf("a", "b", "c", "d")), "all"), true, 6);
    const playSeq = order(base);
    const seen: string[] = [];
    let queue = base;

    // `advance` reports the entry it moved *to*, so four steps from the first
    // entry visit the rest in order and then wrap back to it.
    for (let i = 0; i < playSeq.length; i++) {
      const result = advance(queue, "auto");
      seen.push(result.entry!.id);
      queue = result.queue;
    }

    expect(seen).toEqual([...playSeq.slice(1), playSeq[0]]);
    expect(queue.currentId).toBe(base.currentId);
  });

  it("handles a single-entry queue at the end", () => {
    const one = createQueue(queueOf("a"));
    expect(advance(one).reason).toBe("end-of-queue");
    expect(advance(setRepeat(one, "all")).reason).toBe("wrapped");
    expect(advance(setRepeat(one, "all")).entry?.id).toBe("a");
  });
});

describe("retreat", () => {
  it("steps to the previous entry", () => {
    const result = retreat(createQueue(queueOf("a", "b", "c"), { startAtId: "c" }));
    expect(result.entry?.id).toBe("b");
    expect(result.reason).toBe("next");
  });

  it("restarts the current entry at the start with repeat off", () => {
    // There is nothing before the first entry, so the honest answer is to
    // restart rather than to run off the front of the queue.
    const result = retreat(createQueue(queueOf("a", "b")));
    expect(result.entry?.id).toBe("a");
    expect(result.reason).toBe("restarted");
    expect(result.queue.currentId).toBe("a");
  });

  it("wraps to the last entry with repeat all", () => {
    const base = setRepeat(createQueue(queueOf("a", "b", "c")), "all");
    const result = retreat(base);
    expect(result.entry?.id).toBe("c");
    expect(result.reason).toBe("wrapped");
  });

  it("restarts rather than wrapping a single-entry queue", () => {
    const base = setRepeat(createQueue(queueOf("a")), "all");
    expect(retreat(base).reason).toBe("restarted");
  });

  it("reports empty for an empty queue", () => {
    expect(retreat(EMPTY_QUEUE).reason).toBe("empty");
  });
});

describe("queries", () => {
  it("lists upcoming entries in play order", () => {
    expect(upcomingEntries(createQueue(queueOf("a", "b", "c"))).map((e) => e.id)).toEqual([
      "b",
      "c",
    ]);
  });

  it("lists everything upcoming when nothing is current", () => {
    const queue: PlaybackQueue = { ...createQueue(queueOf("a", "b")), currentId: null };
    expect(upcomingEntries(queue).map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("lists nothing upcoming at the end", () => {
    const queue = createQueue(queueOf("a", "b"), { startAtId: "b" });
    expect(upcomingEntries(queue)).toEqual([]);
  });

  it("finds entries by id", () => {
    const queue = createQueue(queueOf("a", "b"));
    expect(findEntry(queue, "b")?.title).toBe("b");
    expect(findEntry(queue, "zzz")).toBeUndefined();
  });

  it("filters an entry whose id is not in the entries list", () => {
    // Defensive: orderedEntries must never emit an entry that is not in the
    // queue, even if the two ever disagree.
    const queue: PlaybackQueue = {
      ...createQueue(queueOf("a")),
      currentId: "a",
      shuffle: { enabled: true, seed: 1, order: ["a", "ghost"] },
    };
    expect(orderedEntries(queue).map((e) => e.id)).toEqual(["a"]);
  });
});

describe("immutability", () => {
  it("never mutates the queue it is given", () => {
    const base = setShuffle(createQueue(queueOf("a", "b", "c")), true, 13);
    const before = structuredClone(base);

    enqueue(base, entry("d"));
    enqueueNext(base, entry("e"));
    remove(base, "b");
    move(base, "c", 0);
    jumpTo(base, "b");
    setRepeat(base, "all");
    setShuffle(base, false);
    advance(base, "auto");
    retreat(base);
    clear(base);

    expect(base).toEqual(before);
  });

  it("never mutates the caller's entry array", () => {
    const entries = queueOf("a", "b");
    const snapshot = structuredClone(entries);
    enqueue(createQueue(entries), entry("c"));
    expect(entries).toEqual(snapshot);
  });
});
