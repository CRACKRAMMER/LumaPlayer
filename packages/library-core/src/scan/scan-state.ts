/**
 * Scan progress (§ 五十一): the state the UI renders while a scan runs.
 *
 * The brief's screen is specific — `Scanning Videos 428 / 1,024  Current:
 * movie.mkv` with a Cancel button — and that string is built here rather than in
 * the component, because a scan missing any of its parts is a scan the user
 * cannot tell from a hang: a total without a current item gives no sense of
 * progress, a current item without a total gives no sense of how long, and a
 * Cancel button that does not say what it cancels is a trap.
 *
 * The state is a `Signal`, so a view subscribes and re-renders on change instead
 * of polling — and, more importantly, so there is exactly one object describing
 * the scan. Two sources (a progress field on the job record and a separate
 * counter on the scanner) is how a banner ends up reading 428 / 1,024 while the
 * grid has already shown 600 items.
 *
 * ## Cancellation is a state, not an absence
 *
 * `cancelling` exists as its own state because cancellation is not instant: the
 * scan stops *between* files, so a user who cancels a probe in flight waits for
 * it to finish. Showing "Scanning" for that period makes the button look broken
 * and invites a second click; showing "Cancelling…" tells the truth, and the
 * scan cannot be restarted until it settles.
 */

import { Signal, type Unsubscribe } from "@luma/shared";
import type { JobFailure } from "../jobs/job";
import type { ScanCounts } from "./scan-diff";

export const SCAN_MODES = [
  /** First scan of a new folder: everything is added. */
  "initial",
  /** The routine one: only what the fingerprint says changed (§ 五十). */
  "incremental",
  /** The user asked for a full re-read; nothing is trusted. */
  "manual",
] as const;
export type ScanMode = (typeof SCAN_MODES)[number];

export const SCAN_STATES = [
  "idle",
  "scanning",
  /** The user asked to stop; the scan is finishing the file in flight. */
  "cancelling",
  "completed",
  "cancelled",
  "failed",
] as const;
export type ScanState = (typeof SCAN_STATES)[number];

export interface ScanProgress {
  readonly scanId: string;
  readonly folderId: string;
  /** "Videos" — the sidebar name of the folder being walked. */
  readonly folderName: string;
  readonly mode: ScanMode;
  readonly state: ScanState;
  /** Files found so far. Grows as the walk proceeds, hence not a fixed total. */
  readonly total: number;
  readonly completed: number;
  /** The file being worked on now: "movie.mkv". */
  readonly currentItem?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly counts: ScanCounts;
  /** Set on `failed`: the scan itself broke, as opposed to one file failing. */
  readonly failure?: JobFailure;
}

export const EMPTY_SCAN_COUNTS: ScanCounts = {
  added: 0,
  changed: 0,
  unchanged: 0,
  missing: 0,
  restored: 0,
  moved: 0,
};

export interface ScanProgressInit {
  readonly scanId: string;
  readonly folderId: string;
  readonly folderName: string;
  readonly mode: ScanMode;
  readonly startedAt: number;
}

export function createScanProgress(init: ScanProgressInit): ScanProgress {
  return {
    scanId: init.scanId,
    folderId: init.folderId,
    folderName: init.folderName,
    mode: init.mode,
    state: "scanning",
    total: 0,
    completed: 0,
    startedAt: init.startedAt,
    counts: EMPTY_SCAN_COUNTS,
  };
}

/**
 * A subscriber to scan progress.
 *
 * The scanner owns one of these and the UI subscribes to it. `set` is
 * deliberately not part of the public surface below: a view that could write
 * progress would be a second author of the same state.
 */
export class ScanStatus {
  private readonly signal: Signal<ScanProgress | undefined>;

  constructor(initial?: ScanProgress) {
    this.signal = new Signal<ScanProgress | undefined>(initial);
  }

  /** The scan in progress or last settled, or `undefined` before the first one. */
  get current(): ScanProgress | undefined {
    return this.signal.value;
  }

  subscribe(listener: (progress: ScanProgress | undefined) => void): Unsubscribe {
    return this.signal.subscribe(listener, { immediate: true });
  }

  /** Whether a scan is running, which is what gates starting another one. */
  get busy(): boolean {
    const state = this.signal.value?.state;
    return state === "scanning" || state === "cancelling";
  }

  /** @internal — the scanner's own write path. */
  update(change: (progress: ScanProgress) => ScanProgress): void {
    const current = this.signal.value;
    if (current === undefined) return;
    this.signal.set(change(current));
  }

  /** @internal */
  begin(progress: ScanProgress): void {
    this.signal.set(progress);
  }

  clear(): void {
    this.signal.set(undefined);
  }
}

/**
 * The banner line: "Scanning Videos 428 / 1,024 · Current: movie.mkv".
 *
 * The total is shown only once the walk has counted the folder — before that it
 * is genuinely unknown, and showing "0 / 0" reads as a broken scan. The mode
 * suffix exists because a manual rescan of an unchanged folder otherwise looks
 * identical to an incremental one that found nothing.
 */
export function scanBannerText(progress: ScanProgress | undefined): string {
  if (progress === undefined) return "";

  const verb =
    progress.state === "cancelling"
      ? "Cancelling"
      : progress.state === "scanning"
        ? "Scanning"
        : progress.state === "completed"
          ? "Scanned"
          : progress.state === "cancelled"
            ? "Scan cancelled:"
            : progress.state === "failed"
              ? "Scan failed:"
              : "";

  if (verb === "") return "";

  const counted =
    progress.total > 0
      ? `${formatCount(progress.completed)} / ${formatCount(progress.total)}`
      : "";
  const current = progress.currentItem === undefined ? "" : ` · Current: ${progress.currentItem}`;
  const mode =
    progress.mode === "manual" && progress.state === "scanning" ? " (full rescan)" : "";

  const head =
    progress.state === "completed"
      ? `${verb} ${progress.folderName} — ${describeCounts(progress.counts)}`
      : `${verb} ${progress.folderName}${mode}`;

  return `${head}${counted === "" ? "" : ` ${counted}`}${current}`.trim();
}

/** Fraction for a progress bar, or `undefined` while the total is unknown. */
export function scanFraction(progress: ScanProgress | undefined): number | undefined {
  if (progress === undefined || progress.total <= 0) return undefined;
  return Math.min(1, progress.completed / progress.total);
}

/** Whether the scan can be cancelled right now. */
export function isCancellable(progress: ScanProgress | undefined): boolean {
  return progress?.state === "scanning";
}

/**
 * How the scan ended, for the toast or the record.
 *
 * A cancelled scan reports what it *did* before stopping, because a cancelled
 * incremental scan has usually still added something — and a user who cancels
 * and then sees nothing new in the grid would reasonably think the cancel undid
 * their work.
 */
export function scanOutcomeText(progress: ScanProgress): string {
  switch (progress.state) {
    case "completed":
      return `Scan finished: ${describeCounts(progress.counts)}.`;
    case "cancelled":
      return `Scan cancelled. ${describeCounts(progress.counts)} before stopping.`;
    case "failed":
      return progress.failure === undefined
        ? "The scan failed."
        : `The scan failed: ${progress.failure.message}`;
    case "scanning":
    case "cancelling":
    case "idle":
      return "The scan has not finished.";
  }
}

export function describeCounts(counts: ScanCounts): string {
  const parts: string[] = [];
  if (counts.added > 0) parts.push(`${formatCount(counts.added)} added`);
  if (counts.changed > 0) parts.push(`${formatCount(counts.changed)} updated`);
  if (counts.moved > 0) parts.push(`${formatCount(counts.moved)} moved`);
  if (counts.restored > 0) parts.push(`${formatCount(counts.restored)} found again`);
  if (counts.missing > 0) parts.push(`${formatCount(counts.missing)} missing`);
  if (parts.length === 0) return counts.unchanged > 0 ? "nothing changed" : "no files";
  return parts.join(", ");
}

/** Thousands separators, as the brief's example ("1,024") shows them. */
function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}
