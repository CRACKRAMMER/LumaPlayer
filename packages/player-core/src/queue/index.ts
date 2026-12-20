/**
 * The runtime play queue.
 *
 * This is the list being played *right now* — the current entry, the play
 * order, shuffle and repeat. It is deliberately not the same thing as a saved
 * playlist: a playlist is a stored document with a name that lives in the
 * library, and this is transient state that exists only while a player is open.
 * `@luma/library-core` owns the former; the two are kept apart so that neither
 * grows an opinion about the other (a stored playlist has no notion of
 * "currently playing", and a queue has no notion of persistence).
 *
 * Everything here is a pure function over a value. The controller owns the
 * instance; this module owns the rules.
 *
 * ## `entries` is the list, `order` is the sequence
 *
 * The two are separate because shuffle is not a sort. `entries` is the
 * canonical membership: what is in the queue, in the order the user added it.
 * `order` exists only while shuffle is on, and is a permutation of `entries`
 * by id.
 *
 * Modelling shuffle as a re-sort of `entries` is the obvious approach and it is
 * wrong three ways: turning shuffle off cannot restore the original order
 * (the information is gone), turning it on again reshuffles (so the user loses
 * their place), and adding a track mid-shuffle reshuffles everything already
 * played. Keeping the permutation as explicit derived state makes all three
 * fall out for free.
 */

import type { MediaSource } from "@luma/media-core";

export type RepeatMode = "off" | "one" | "all";

export const REPEAT_MODES: readonly RepeatMode[] = ["off", "one", "all"];

/**
 * The default shuffle seed.
 *
 * Deliberately a constant rather than `Date.now()` or `Math.random()`: a queue
 * built by a test, a story or a showcase has to shuffle the same way every run,
 * and a caller that wants variety passes its own seed. Random-by-default is how
 * a "flaky" test is born.
 */
export const DEFAULT_SHUFFLE_SEED = 0x5eed_1234;

export interface QueueEntry {
  /** Stable across reorders. Identifies the entry, not the media. */
  readonly id: string;
  readonly source: MediaSource;
  /** Shown in the queue list before the media has been probed. */
  readonly title?: string;
  /** Known length, when the caller already has it. Advisory only. */
  readonly duration?: number;
}

/**
 * Shuffle as explicit state, so that turning it off is information-preserving.
 *
 * The seed is a field of the shuffle state rather than of "shuffle being on",
 * and the object is always present even when disabled. That is deliberate: if
 * disabling meant `shuffle: undefined`, the seed would be destroyed by the act
 * of turning shuffle off, and turning it back on would have to draw a fresh
 * permutation — silently losing the user's place in a sequence they were
 * part-way through. Keeping the object means "off" is a flag, not an erasure.
 */
export interface ShuffleState {
  readonly enabled: boolean;
  /**
   * The seed the permutation was generated from.
   *
   * Retained while disabled, which is what makes off-then-on reproduce the
   * same order rather than reshuffling.
   */
  readonly seed: number;
  /**
   * Entry ids in play order while enabled.
   *
   * Always a permutation of the queue's entries whenever shuffle is enabled;
   * left stale while disabled, and regenerated from the seed on enable.
   */
  readonly order: readonly string[];
}

export interface PlaybackQueue {
  readonly entries: readonly QueueEntry[];
  /** The entry being played, or `null` when nothing has been started. */
  readonly currentId: string | null;
  readonly repeat: RepeatMode;
  readonly shuffle: ShuffleState;
}

export const EMPTY_QUEUE: PlaybackQueue = {
  entries: [],
  currentId: null,
  repeat: "off",
  shuffle: { enabled: false, seed: DEFAULT_SHUFFLE_SEED, order: [] },
};

// --- Construction ----------------------------------------------------------

export interface QueueOptions {
  readonly repeat?: RepeatMode;
  readonly shuffle?: boolean;
  /** Deterministic shuffle seed. Defaults to a fixed value, not a random one. */
  readonly seed?: number;
  /** Entry to make current. Defaults to the first in play order. */
  readonly startAtId?: string;
}

export function createQueue(
  entries: readonly QueueEntry[] = [],
  options: QueueOptions = {},
): PlaybackQueue {
  const base: PlaybackQueue = {
    entries: withoutDuplicates(EMPTY_QUEUE, entries),
    // `startAtId` needs no special handling below: the current entry is tracked
    // by id, so it survives being permuted by an initial shuffle.
    currentId: entries.find((entry) => entry.id === options.startAtId)?.id ?? entries[0]?.id ?? null,
    repeat: options.repeat ?? "off",
    shuffle: {
      enabled: false,
      seed: options.seed ?? DEFAULT_SHUFFLE_SEED,
      order: [],
    },
  };

  return options.shuffle ? setShuffle(base, true) : base;
}

// --- Queries ---------------------------------------------------------------

/** Whether the queue is currently playing in a shuffled order. */
export function isShuffled(queue: PlaybackQueue): boolean {
  return queue.shuffle.enabled;
}

/** Entry ids in play order: the shuffled permutation, or the natural order. */
export function playOrder(queue: PlaybackQueue): readonly string[] {
  return queue.shuffle.enabled ? queue.shuffle.order : queue.entries.map((entry) => entry.id);
}

export function currentEntry(queue: PlaybackQueue): QueueEntry | undefined {
  return queue.currentId === null
    ? undefined
    : queue.entries.find((entry) => entry.id === queue.currentId);
}

export function findEntry(queue: PlaybackQueue, id: string): QueueEntry | undefined {
  return queue.entries.find((entry) => entry.id === id);
}

/** Position of the current entry in play order, or -1. */
export function currentPosition(queue: PlaybackQueue): number {
  return queue.currentId === null ? -1 : playOrder(queue).indexOf(queue.currentId);
}

/** The whole queue in the order it will be played. */
export function orderedEntries(queue: PlaybackQueue): readonly QueueEntry[] {
  const byId = new Map(queue.entries.map((entry) => [entry.id, entry]));
  return playOrder(queue)
    .map((id) => byId.get(id))
    .filter((entry): entry is QueueEntry => entry !== undefined);
}

/** Entries after the current one, in play order. */
export function upcomingEntries(queue: PlaybackQueue): readonly QueueEntry[] {
  const position = currentPosition(queue);
  if (position < 0) return orderedEntries(queue);
  return orderedEntries(queue).slice(position + 1);
}

export function isEmpty(queue: PlaybackQueue): boolean {
  return queue.entries.length === 0;
}

// --- Mutation --------------------------------------------------------------

/**
 * Whether the caller passed one entry or a list of them.
 *
 * `Array.isArray` narrows the true branch but leaves a `readonly` array member
 * in the union on the false branch, where it is not assignable to `any[]`. An
 * explicit predicate states the intent and gives callers real narrowing.
 */
function isSingleEntry(value: QueueEntry | readonly QueueEntry[]): value is QueueEntry {
  return !Array.isArray(value);
}

function toEntryList(value: QueueEntry | readonly QueueEntry[]): readonly QueueEntry[] {
  return isSingleEntry(value) ? [value] : value;
}

/**
 * Drop entries whose id is already queued, or already accepted in this batch.
 *
 * `taken` starts as the ids in the queue and grows as entries are accepted, so
 * a batch naming the same id twice keeps only the first. Filtering against the
 * queue alone would let the duplicate through, and a duplicate id silently
 * breaks the uniqueness invariant every other function here depends on:
 * `findEntry` returns only the first match, `playOrder` cannot address the
 * second, and the shuffle permutation stops being a bijection.
 */
function withoutDuplicates(
  queue: PlaybackQueue,
  added: readonly QueueEntry[],
): readonly QueueEntry[] {
  const taken = new Set(queue.entries.map((entry) => entry.id));
  return added.filter((entry) => {
    if (taken.has(entry.id)) return false;
    taken.add(entry.id);
    return true;
  });
}

/**
 * Give a queue that has contents but no current entry one.
 *
 * This is how "add one track and press play" works without a separate
 * `jumpTo`: on an empty queue the first entry in play order is the one just
 * added, so appending makes it current.
 *
 * The entry chosen is the first in play order rather than the one just added,
 * because those differ when the queue already had contents but no current entry
 * — a state only a caller can hand us, since nothing here produces it. In that
 * case the entry just added is at the *end*, and making it current would jump
 * playback past everything already queued.
 */
function ensureCurrent(queue: PlaybackQueue): PlaybackQueue {
  if (queue.currentId !== null) return queue;
  return { ...queue, currentId: playOrder(queue)[0] ?? null };
}

/**
 * Replace the entry list, keeping the shuffle permutation consistent.
 *
 * The permutation must stay a permutation of the entries or `orderedEntries`
 * silently drops tracks. Rather than rebuild it — which would reshuffle what
 * the user has not heard yet — ids that survived keep their relative positions,
 * and genuinely new ids are appended.
 */
function withEntries(
  queue: PlaybackQueue,
  entries: readonly QueueEntry[],
  insertion?: { readonly afterId: string; readonly ids: readonly string[] },
): PlaybackQueue {
  const next: PlaybackQueue = { ...queue, entries };
  if (!queue.shuffle.enabled) return next;

  const live = new Set(entries.map((entry) => entry.id));
  const kept = queue.shuffle.order.filter((id) => live.has(id));
  const known = new Set(kept);

  // New ids go where the caller asked, or at the end. Order matters for
  // "play next": the whole point is that it plays before everything else.
  const inserted = (insertion?.ids ?? entries.map((entry) => entry.id)).filter(
    (id) => !known.has(id) && live.has(id),
  );

  const anchor = insertion ? kept.indexOf(insertion.afterId) : -1;
  const order =
    anchor === -1
      ? [...kept, ...inserted]
      : [...kept.slice(0, anchor + 1), ...inserted, ...kept.slice(anchor + 1)];

  return { ...next, shuffle: { ...queue.shuffle, order } };
}

/**
 * Append entries to the end of the queue.
 *
 * The first entry appended to an empty queue becomes current, so that "add one
 * track and press play" works without a separate `jumpTo`.
 */
export function enqueue(
  queue: PlaybackQueue,
  entries: QueueEntry | readonly QueueEntry[],
): PlaybackQueue {
  const added = toEntryList(entries);
  if (added.length === 0) return queue;

  const deduped = withoutDuplicates(queue, added);
  if (deduped.length === 0) return queue;

  return ensureCurrent(withEntries(queue, [...queue.entries, ...deduped]));
}

/**
 * Insert entries directly after the current one — "play next".
 *
 * With nothing current, or an unknown current, this is an ordinary append:
 * "next" has no meaning without a position to be next to.
 */
export function enqueueNext(
  queue: PlaybackQueue,
  entries: QueueEntry | readonly QueueEntry[],
): PlaybackQueue {
  const added = toEntryList(entries);
  if (added.length === 0) return queue;

  const deduped = withoutDuplicates(queue, added);
  if (deduped.length === 0) return queue;

  if (queue.currentId === null) return enqueue(queue, deduped);

  const order = playOrder(queue);
  const position = order.indexOf(queue.currentId);
  if (position === -1) return enqueue(queue, deduped);

  const ids = deduped.map((entry) => entry.id);
  const nextEntries = [...queue.entries, ...deduped];

  if (!queue.shuffle.enabled) {
    // With no permutation to maintain, the entries array *is* the play order,
    // so the insertion has to happen there.
    const at = queue.entries.findIndex((entry) => entry.id === queue.currentId);
    const entriesWithInsert = [
      ...queue.entries.slice(0, at + 1),
      ...deduped,
      ...queue.entries.slice(at + 1),
    ];
    return { ...queue, entries: entriesWithInsert };
  }

  return withEntries({ ...queue, entries: nextEntries }, nextEntries, {
    afterId: queue.currentId,
    ids,
  });
}

/**
 * Remove an entry.
 *
 * When the removed entry was current, the next one in play order becomes
 * current — falling back to the previous when the last entry was removed, so
 * that deleting the final track does not leave the queue with no current entry
 * while it still has contents.
 */
export function remove(queue: PlaybackQueue, id: string): PlaybackQueue {
  const entries = queue.entries.filter((entry) => entry.id !== id);
  if (entries.length === queue.entries.length) return queue;

  const order = playOrder(queue);
  const removedAt = order.indexOf(id);

  let currentId = queue.currentId;
  if (currentId === id) {
    const remaining = order.filter((candidate) => candidate !== id);
    currentId = remaining[Math.min(removedAt, remaining.length - 1)] ?? null;
  }

  return withEntries({ ...queue, currentId }, entries);
}

export function clear(queue: PlaybackQueue): PlaybackQueue {
  if (isEmpty(queue)) return queue;
  return { ...EMPTY_QUEUE, repeat: queue.repeat };
}

/**
 * Move an entry to a new position in play order.
 *
 * Reordering never changes which entry is current: the queue is a sequence the
 * user is editing, and having the playing track change because something else
 * was dragged would be startling. The current entry is tracked by id precisely
 * so that this is free.
 *
 * With shuffle on, this reorders the shuffled sequence — which is the list the
 * user is looking at. With it off, it reorders the entries themselves.
 */
export function move(queue: PlaybackQueue, id: string, toIndex: number): PlaybackQueue {
  const order = playOrder(queue);
  const from = order.indexOf(id);
  if (from === -1) return queue;

  const to = Math.min(Math.max(Math.trunc(toIndex), 0), order.length - 1);
  if (to === from) return queue;

  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, id);

  if (queue.shuffle.enabled) {
    return { ...queue, shuffle: { ...queue.shuffle, order: next } };
  }

  // No permutation: reorder the entries themselves, so that turning shuffle on
  // later permutes the order the user just arranged rather than the old one.
  const byId = new Map(queue.entries.map((entry) => [entry.id, entry]));
  const entries = next
    .map((entryId) => byId.get(entryId))
    .filter((entry): entry is QueueEntry => entry !== undefined);
  return { ...queue, entries };
}

/** Make an entry current. Unknown ids are ignored. */
export function jumpTo(queue: PlaybackQueue, id: string): PlaybackQueue {
  if (queue.currentId === id) return queue;
  if (findEntry(queue, id) === undefined) return queue;
  return { ...queue, currentId: id };
}

export function setRepeat(queue: PlaybackQueue, repeat: RepeatMode): PlaybackQueue {
  return queue.repeat === repeat ? queue : { ...queue, repeat };
}

/**
 * Turn shuffle on or off.
 *
 * Turning it on builds the permutation from a seed, and the seed is retained
 * across off/on so the order is stable. The entry that is playing is moved to
 * the front of the permutation, so that "next" walks into the shuffled rest
 * rather than jumping to a random point — the track playing when shuffle is
 * pressed is the one the user chose to hear.
 */
export function setShuffle(
  queue: PlaybackQueue,
  enabled: boolean,
  seed: number = queue.shuffle.seed,
): PlaybackQueue {
  if (!enabled) {
    if (!queue.shuffle.enabled) return queue;
    // The order is left as it stands rather than cleared. It is stale while
    // disabled, and regenerated on enable, but keeping it makes the state
    // inspectable and the "off then on" path a pure no-op on the permutation.
    return { ...queue, shuffle: { ...queue.shuffle, enabled: false } };
  }

  if (queue.shuffle.enabled && queue.shuffle.seed === seed) return queue;

  return { ...queue, shuffle: permute(queue, seed) };
}

/**
 * The default repeat behaviour when the user presses "next" at the end.
 *
 * Repeat-one is excluded: it means "repeat *this* track", and a user pressing
 * next wants the next track. Treating the button press as the same thing as the
 * track ending is a small distinction that users notice immediately.
 */
export type AdvanceTrigger = "auto" | "user";

export type AdvanceReason =
  "next" | "repeat-one" | "wrapped" | "restarted" | "end-of-queue" | "empty";

export interface AdvanceResult {
  readonly queue: PlaybackQueue;
  /** What to play, or `undefined` when playback should stop. */
  readonly entry: QueueEntry | undefined;
  readonly reason: AdvanceReason;
}

/**
 * Step forward.
 *
 * `trigger` is not cosmetic. When a track *ends* under repeat-one it repeats;
 * when the user *presses next* under repeat-one it advances. Both are "next"
 * and they must not do the same thing.
 */
export function advance(queue: PlaybackQueue, trigger: AdvanceTrigger = "user"): AdvanceResult {
  if (isEmpty(queue)) return { queue, entry: undefined, reason: "empty" };

  const order = playOrder(queue);
  const position = currentPosition(queue);
  const current = currentEntry(queue);

  if (trigger === "auto" && queue.repeat === "one" && current) {
    return { queue, entry: current, reason: "repeat-one" };
  }

  const atEnd = position === -1 || position >= order.length - 1;

  if (!atEnd) {
    const nextId = order[position + 1];
    const advanced = nextId === undefined ? queue : jumpTo(queue, nextId);
    return { queue: advanced, entry: currentEntry(advanced), reason: "next" };
  }

  if (queue.repeat === "all") {
    const firstId = order[0];
    const wrapped = firstId === undefined ? queue : jumpTo(queue, firstId);
    return { queue: wrapped, entry: currentEntry(wrapped), reason: "wrapped" };
  }

  // Repeat off at the end: playback stops. The queue is left intact and the
  // current entry unchanged, so the user can press play to replay it.
  return { queue, entry: undefined, reason: "end-of-queue" };
}

/**
 * Step backward.
 *
 * Pure navigation: it always goes to the previous entry, or restarts the
 * current one when there is none. The "restart instead of stepping back when
 * more than a few seconds in" rule needs the playback position, which the queue
 * deliberately does not know about — it lives in the controller.
 *
 * With repeat off at the first entry there is nothing before it, so the current
 * entry is returned as `restarted` rather than the queue running off the front.
 */
export function retreat(queue: PlaybackQueue): AdvanceResult {
  if (isEmpty(queue)) return { queue, entry: undefined, reason: "empty" };

  const order = playOrder(queue);
  const position = currentPosition(queue);
  const current = currentEntry(queue);

  if (position > 0) {
    const previousId = order[position - 1];
    const moved = previousId === undefined ? queue : jumpTo(queue, previousId);
    return { queue: moved, entry: currentEntry(moved), reason: "next" };
  }

  if (queue.repeat === "all" && order.length > 1) {
    const lastId = order[order.length - 1];
    const wrapped = lastId === undefined ? queue : jumpTo(queue, lastId);
    return { queue: wrapped, entry: currentEntry(wrapped), reason: "wrapped" };
  }

  return { queue, entry: current, reason: "restarted" };
}

// --- Shuffle ---------------------------------------------------------------

/**
 * A seeded permutation of `ids`, with `pinned` first.
 *
 * Fisher–Yates over a copy, driven by a small deterministic PRNG. Two
 * properties matter and neither is incidental:
 *
 *  - **Deterministic given the seed.** The same seed always yields the same
 *    order, which is what makes "shuffle off, then on" not reshuffle and what
 *    makes a shuffle test able to assert anything at all.
 *  - **Unbiased.** `sort(() => Math.random() - 0.5)` is the usual shortcut and
 *    it is not a shuffle: the comparator is inconsistent, so the result depends
 *    on the engine's sort algorithm and some orders are far more likely than
 *    others. Fisher–Yates gives every permutation equal probability.
 */
function shuffledIds(
  ids: readonly string[],
  seed: number,
  pinned: string | null,
): readonly string[] {
  const pool = ids.filter((id) => id !== pinned);
  const random = mulberry32(seed);

  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = pool[i];
    const b = pool[j];
    // Both are in range by construction; the guard is for the type checker.
    if (a === undefined || b === undefined) continue;
    pool[i] = b;
    pool[j] = a;
  }

  return pinned === undefined || pinned === null || !ids.includes(pinned)
    ? pool
    : [pinned, ...pool];
}

/**
 * A deterministic 32-bit PRNG (mulberry32).
 *
 * Hand-written rather than `Math.random` because the shuffle must be
 * reproducible from its seed, and rather than a dependency because this is
 * fifteen lines and the package has no runtime dependencies.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b_79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Build the shuffle state for a seed: enabled, with that seed's permutation.
 *
 * Regenerated from the entries as they stand rather than retained from a
 * previous enable, so entries added or removed while shuffle was off are still
 * permuted. With the entries unchanged — the off-then-on case — the same seed
 * reproduces the previous order exactly, which is the property that makes
 * disabling shuffle non-destructive.
 */
function permute(queue: PlaybackQueue, seed: number): ShuffleState {
  return {
    enabled: true,
    seed,
    order: shuffledIds(
      queue.entries.map((entry) => entry.id),
      seed,
      queue.currentId,
    ),
  };
}

/**
 * Regenerate the shuffle permutation from a new seed.
 *
 * Exposed because "reshuffle" is a real user action, distinct from "turn
 * shuffle on" — turning it on twice must be idempotent.
 */
export function reshuffle(queue: PlaybackQueue, seed: number): PlaybackQueue {
  if (!queue.shuffle.enabled) return queue;
  return { ...queue, shuffle: permute(queue, seed) };
}
