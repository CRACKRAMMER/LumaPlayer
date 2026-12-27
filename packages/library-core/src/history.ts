/**
 * Playback history, and the privacy rule attached to it (§ 三十五).
 *
 * History and Continue Watching are deliberately *different* records even though
 * both mention a position. Continue Watching is one row per media, overwritten
 * each time; history is an append-only log of play events. Collapsing them
 * loses the two questions the UI actually asks — "where was I?" (one row,
 * current) and "what did I play?" (many rows, chronological) — and a log that
 * overwrites itself cannot answer the second.
 *
 * ## Disabling history
 *
 * The privacy setting is a *forward-looking* statement. Turning it off must stop
 * new records and must not delete what is there: the toggle is one click in a
 * settings panel, the data is unrecoverable, and a user who flips it expecting
 * "stop recording" and finds their history erased has been robbed by a checkbox.
 * So when it is off:
 *
 *  - `recordPlay` returns `undefined` and the caller stores nothing;
 *  - existing entries stay readable, so the History screen can show them with a
 *    note and the Clear All control next to it;
 *  - only an explicit Clear Entry / Clear All removes anything.
 *
 * `historyPrivacy` returns that policy as a value rather than leaving it in this
 * comment, so a UI can render the explanation and a test can assert it.
 */

import { normaliseText, shortId } from "@luma/shared";
import type { LibraryItemKind } from "./media-item";

/** Longest title kept in a history row. Titles come from files, so they are input. */
const MAX_HISTORY_TITLE_LENGTH = 512;

export interface HistoryPolicy {
  /** Whether new play events are recorded at all. */
  readonly enabled: boolean;
  /**
   * Upper bound on retained entries.
   *
   * An append-only log grows without limit otherwise, and on the web it lives in
   * IndexedDB inside the user's browser profile — discovering that a media
   * player has grown a 40 MB log is not a pleasant surprise. Oldest entries are
   * dropped first.
   */
  readonly maxEntries: number;
}

export const DEFAULT_HISTORY_POLICY: HistoryPolicy = { enabled: true, maxEntries: 5_000 };

/**
 * Largest retention a caller may configure.
 *
 * The point of the cap is that the log is bounded; letting a setting raise it
 * without limit would put the unbounded growth back, just opt-in.
 */
export const MAX_HISTORY_RETENTION = 50_000;

/** Persistent source locator so single-opened files and URLs remain replayable across restarts. */
export interface HistorySourceRef {
  readonly kind: "file" | "url" | "handle";
  readonly location: string;
  readonly mimeType?: string;
}

export interface HistoryEntry {
  /** Unique per play event; two plays of one file are two rows. */
  readonly id: string;
  readonly mediaId: string;
  readonly playedAt: number;
  /**
   * Rendered directly. A history row must survive the item it refers to being
   * removed from the library — the user *did* watch it, and a History page full
   * of blank rows after a re-scan is worse than one with a stale title.
   */
  readonly title: string;
  readonly artist?: string;
  readonly kind?: LibraryItemKind;
  /** Seconds, when known. */
  readonly duration?: number;
  /** Where playback stopped. `0` when it was never reported. */
  readonly position?: number;
  /** True when this play reached the completion threshold. */
  readonly completed: boolean;
  /** Which entry point started the play, for a "opened from a drop" line. */
  readonly origin?: string;
  /** Persistent source locator for direct replay across sessions. */
  readonly sourceRef?: HistorySourceRef;
}

export interface HistoryPlay {
  readonly mediaId: string;
  readonly title: string;
  readonly artist?: string;
  readonly kind?: LibraryItemKind;
  readonly duration?: number;
  readonly position?: number;
  /**
   * Derived by the caller from the progress rules, not from this module: whether
   * a play is "complete" is a Continue Watching rule, and duplicating the
   * threshold here is how the two drift apart.
   */
  readonly completed?: boolean;
  readonly origin?: string;
  readonly sourceRef?: HistorySourceRef;
  readonly at?: number;
}

/**
 * Record one play event, or nothing at all when history is disabled.
 *
 * Returns `undefined` rather than a flag so the caller cannot accidentally store
 * the result of a suppressed record; the type system does the reminding.
 */
export function recordPlay(
  play: HistoryPlay,
  policy: HistoryPolicy,
  now: number,
): HistoryEntry | undefined {
  if (!policy.enabled) return undefined;

  const title = normaliseText(play.title).slice(0, MAX_HISTORY_TITLE_LENGTH);

  return {
    id: shortId("hist"),
    mediaId: play.mediaId,
    playedAt: play.at ?? now,
    // A title-less row is unreachable in the UI, so fall back to the media id
    // rather than storing an empty string.
    title: title === "" ? play.mediaId : title,
    ...(play.artist === undefined ? {} : { artist: normaliseText(play.artist) }),
    ...(play.kind === undefined ? {} : { kind: play.kind }),
    ...(play.duration === undefined ? {} : { duration: play.duration }),
    ...(play.position === undefined ? {} : { position: play.position }),
    completed: play.completed ?? false,
    ...(play.origin === undefined ? {} : { origin: play.origin }),
    ...(play.sourceRef === undefined ? {} : { sourceRef: play.sourceRef }),
  };
}

/**
 * Collapse a played-newest-first list into one row per media.
 *
 * "Recently Played" is a distinct view from "History" in the brief's sidebar for
 * a reason: playing the same album three times in a row should not push
 * everything else off the row. The list is assumed newest-first, so the first
 * occurrence of each media id is the most recent one.
 */
export function recentlyPlayed(
  entries: readonly HistoryEntry[],
  limit: number,
): readonly HistoryEntry[] {
  if (limit <= 0) return [];

  const seen = new Set<string>();
  const out: HistoryEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.mediaId)) continue;
    seen.add(entry.mediaId);
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

/** Clamp a retention setting into `[1, MAX_HISTORY_RETENTION]`. */
export function normaliseRetention(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1)
    return DEFAULT_HISTORY_POLICY.maxEntries;
  return Math.min(MAX_HISTORY_RETENTION, Math.floor(value));
}

/**
 * The privacy policy as a value, so the UI can explain it and tests can assert
 * it. See the header for why disabling history is non-destructive.
 */
export interface HistoryPrivacy {
  readonly recordNewPlays: boolean;
  readonly retainsExistingEntries: boolean;
  readonly requiresExplicitClear: boolean;
  /** Copy for the settings panel, phrased for a user rather than for a log. */
  readonly explanation: string;
}

export function historyPrivacy(policy: HistoryPolicy): HistoryPrivacy {
  if (policy.enabled) {
    return {
      recordNewPlays: true,
      retainsExistingEntries: true,
      requiresExplicitClear: true,
      explanation: "Luma records what you play so it can show it in History.",
    };
  }
  return {
    recordNewPlays: false,
    retainsExistingEntries: true,
    requiresExplicitClear: true,
    explanation:
      "Playback history is off. Nothing new will be recorded. Entries recorded earlier are still here and are not removed unless you use Clear History.",
  };
}
