/**
 * Playback history: what was opened, in what order, and where the user is in
 * that sequence.
 *
 * This is the "back" button, and it is *session* history — the list of things
 * opened since the player started. Persistent "recently played" is a different
 * feature with different rules (it survives restarts, it deduplicates by
 * source, and it is the library's business); mixing the two produces the
 * familiar bug where pressing back jumps to something played last week.
 *
 * ## Why a cursor rather than a stack
 *
 * Back and forward are both real buttons — the browser convention, and the one
 * users expect from anything with a Back. A stack can only pop, so "back then
 * forward" would re-open the item and push a duplicate entry, and the sequence
 * would grow without bound as the user toggled between two items. A cursor into
 * a list makes forward a move rather than a push.
 *
 * Navigating back does not push: the cursor moves, so the future is still
 * ahead of it. Pushing a *new* item while the cursor is in the past discards
 * the tail — the user chose a different path, and the abandoned one is not
 * somewhere Back should lead.
 */

import type { MediaSource } from "@luma/media-core";

export interface HistoryEntry {
  readonly source: MediaSource;
  /** Where the user was when they left it, for restoring on return. */
  readonly position: number;
  /** When it was opened, in ms since epoch. */
  readonly openedAt: number;
}

/** More than this and the list is nostalgia rather than navigation. */
export const DEFAULT_HISTORY_CAPACITY = 50;

export interface HistorySnapshot {
  readonly entries: readonly HistoryEntry[];
  /** Index of the current entry, or `-1` when the history is empty. */
  readonly index: number;
}

export const EMPTY_HISTORY: HistorySnapshot = { entries: [], index: -1 };

function currentOf(history: HistorySnapshot): HistoryEntry | undefined {
  return history.index < 0 ? undefined : history.entries[history.index];
}

export function historyCurrent(history: HistorySnapshot): HistoryEntry | undefined {
  return currentOf(history);
}

export function canGoBack(history: HistorySnapshot): boolean {
  return history.index > 0;
}

export function canGoForward(history: HistorySnapshot): boolean {
  return history.index >= 0 && history.index < history.entries.length - 1;
}

/**
 * Record a newly opened source.
 *
 * Re-opening the entry already at the cursor updates its position in place
 * rather than pushing a duplicate — a user repeatedly pressing play on the same
 * file should not fill their Back button with one item.
 */
export function pushHistory(
  history: HistorySnapshot,
  entry: HistoryEntry,
  capacity: number = DEFAULT_HISTORY_CAPACITY,
): HistorySnapshot {
  if (capacity <= 0) return EMPTY_HISTORY;

  const existing = currentOf(history);
  if (existing !== undefined && existing.source.id === entry.source.id) {
    const entries = [...history.entries];
    entries[history.index] = { ...entry, openedAt: existing.openedAt };
    return { entries, index: history.index };
  }

  // Opening something new while the cursor is in the past forks the sequence:
  // the abandoned future is dropped.
  const kept = history.entries.slice(0, history.index + 1);
  kept.push(entry);

  // Oldest first: the *oldest* entries are the least likely to be wanted.
  const overflow = kept.length - capacity;
  const entries = overflow > 0 ? kept.slice(overflow) : kept;

  return { entries, index: entries.length - 1 };
}

/**
 * Update the position of the current entry.
 *
 * Called as playback moves so that stepping back and returning to an item does
 * not restart it. Silently does nothing on an empty history.
 */
export function updateHistoryPosition(history: HistorySnapshot, position: number): HistorySnapshot {
  const existing = currentOf(history);
  if (existing === undefined || !Number.isFinite(position)) return history;
  const entries = [...history.entries];
  entries[history.index] = { ...existing, position };
  return { entries, index: history.index };
}

/** Move one step back. Returns the same history when there is nowhere to go. */
export function goBack(history: HistorySnapshot): HistorySnapshot {
  return canGoBack(history) ? { ...history, index: history.index - 1 } : history;
}

/** Move one step forward. Returns the same history when there is nowhere to go. */
export function goForward(history: HistorySnapshot): HistorySnapshot {
  return canGoForward(history) ? { ...history, index: history.index + 1 } : history;
}

/**
 * Drop every entry referring to a source.
 *
 * For when a file is deleted or a library root goes away: an entry that can no
 * longer be opened is a Back button that produces an error, which is worse than
 * a Back button that skips.
 *
 * The cursor shifts down by however many entries were removed ahead of it, then
 * clamps. That single expression covers all three cases: entries removed after
 * the cursor leave it where it is, entries removed before it pull it back by
 * the same amount, and the cursor's *own* entry being removed lands it on
 * whatever now occupies that position — the nearest surviving neighbour, which
 * is what a Back button should do rather than emptying the history.
 */
export function forgetFromHistory(history: HistorySnapshot, sourceId: string): HistorySnapshot {
  const removedBefore = history.entries
    .slice(0, Math.max(history.index, 0))
    .filter((entry) => entry.source.id === sourceId).length;

  const entries = history.entries.filter((entry) => entry.source.id !== sourceId);
  if (entries.length === history.entries.length) return history;
  if (entries.length === 0) return EMPTY_HISTORY;

  return {
    entries,
    index: Math.max(Math.min(history.index - removedBefore, entries.length - 1), 0),
  };
}

/** The sources to show in a "recently opened" menu, newest first. */
export function recentSources(history: HistorySnapshot, limit: number): readonly MediaSource[] {
  return history.entries
    .slice(Math.max(history.entries.length - limit, 0))
    .reverse()
    .map((entry) => entry.source);
}
