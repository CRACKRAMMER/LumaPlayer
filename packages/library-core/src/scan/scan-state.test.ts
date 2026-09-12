/**
 * Scan progress (§ 五十一): what the banner says and what the Cancel button
 * means. The strings are asserted exactly, because the brief names the screen —
 * `Scanning Videos 428 / 1,024  Current: movie.mkv` — and because a banner that
 * loses a part of itself is a scan the user cannot tell from a hang.
 */

import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_SCAN_COUNTS,
  ScanStatus,
  createScanProgress,
  describeCounts,
  isCancellable,
  scanBannerText,
  scanFraction,
  scanOutcomeText,
  type ScanProgress,
} from "./scan-state";
import type { ScanCounts } from "./scan-diff";

function progress(overrides: Partial<ScanProgress> = {}): ScanProgress {
  return {
    ...createScanProgress({
      scanId: "scan-1",
      folderId: "folder:videos",
      folderName: "Videos",
      mode: "incremental",
      startedAt: 1_000,
    }),
    ...overrides,
  };
}

function counts(overrides: Partial<ScanCounts> = {}): ScanCounts {
  return { ...EMPTY_SCAN_COUNTS, ...overrides };
}

describe("createScanProgress", () => {
  it("starts scanning, with nothing counted and no current item", () => {
    const created = progress();

    expect(created).toMatchObject({
      scanId: "scan-1",
      folderId: "folder:videos",
      folderName: "Videos",
      mode: "incremental",
      state: "scanning",
      total: 0,
      completed: 0,
      startedAt: 1_000,
    });
    expect(created.currentItem).toBeUndefined();
    expect(created.finishedAt).toBeUndefined();
    expect(created.counts).toEqual(EMPTY_SCAN_COUNTS);
  });
});

describe("scanBannerText", () => {
  it("renders the brief's line", () => {
    const text = scanBannerText(
      progress({ total: 1_024, completed: 428, currentItem: "movie.mkv" }),
    );
    expect(text).toBe("Scanning Videos 428 / 1,024 · Current: movie.mkv");
  });

  it("omits the count until the walk has counted the folder", () => {
    // "0 / 0" reads as a broken scan rather than as an unknown total.
    const text = scanBannerText(progress({ total: 0, currentItem: "movie.mkv" }));
    expect(text).toBe("Scanning Videos · Current: movie.mkv");
  });

  it("carries no trailing separator when nothing is in flight", () => {
    expect(scanBannerText(progress({ total: 10, completed: 3 }))).toBe("Scanning Videos 3 / 10");
  });

  it("says a manual rescan is a full rescan", () => {
    // Otherwise a manual rescan of an unchanged folder looks identical to an
    // incremental one that found nothing.
    expect(scanBannerText(progress({ mode: "manual", total: 10, completed: 1 }))).toBe(
      "Scanning Videos (full rescan) 1 / 10",
    );
    // The suffix is about what is *happening*; once it is done, the counts say
    // everything there is to say.
    expect(
      scanBannerText(
        progress({ mode: "manual", state: "completed", counts: counts({ unchanged: 4 }) }),
      ),
    ).toBe("Scanned Videos — nothing changed");
  });

  it("tells the truth while a cancellation is still in flight", () => {
    // Cancellation is not instant: the scan stops between files, so a user who
    // cancels a network probe waits for it. "Scanning" there makes the button
    // look broken; "Cancelling…" does not.
    expect(scanBannerText(progress({ state: "cancelling", total: 10, completed: 3 }))).toBe(
      "Cancelling Videos 3 / 10",
    );
  });

  it("reports what it did when it finished or was cancelled", () => {
    expect(
      scanBannerText(progress({ state: "completed", counts: counts({ added: 3, unchanged: 7 }) })),
    ).toBe("Scanned Videos — 3 added");
    expect(scanBannerText(progress({ state: "cancelled", total: 20, completed: 12 }))).toBe(
      "Scan cancelled: Videos 12 / 20",
    );
    expect(scanBannerText(progress({ state: "failed", total: 20, completed: 12 }))).toBe(
      "Scan failed: Videos 12 / 20",
    );
  });

  it("says nothing when there is no scan, or none in a named state", () => {
    // An empty string, not "Idle": the caller decides whether a banner exists.
    expect(scanBannerText(undefined)).toBe("");
    expect(scanBannerText(progress({ state: "idle" }))).toBe("");
  });

  it("groups thousands as the brief's example does", () => {
    expect(scanBannerText(progress({ total: 1_024, completed: 428 }))).toContain("1,024");
  });
});

describe("scanFraction", () => {
  it("is undefined while the total is unknown, so no bar is drawn", () => {
    expect(scanFraction(undefined)).toBeUndefined();
    expect(scanFraction(progress({ total: 0 }))).toBeUndefined();
  });

  it("never exceeds one, even if the walk found more than it counted", () => {
    expect(scanFraction(progress({ total: 10, completed: 4 }))).toBe(0.4);
    expect(scanFraction(progress({ total: 10, completed: 14 }))).toBe(1);
  });
});

describe("isCancellable", () => {
  it("is offered only while the scan is running", () => {
    expect(isCancellable(progress())).toBe(true);
    // Already cancelling: a second click must not be offered.
    expect(isCancellable(progress({ state: "cancelling" }))).toBe(false);
    expect(isCancellable(progress({ state: "completed" }))).toBe(false);
    expect(isCancellable(progress({ state: "cancelled" }))).toBe(false);
    expect(isCancellable(progress({ state: "failed" }))).toBe(false);
    expect(isCancellable(progress({ state: "idle" }))).toBe(false);
    expect(isCancellable(undefined)).toBe(false);
  });
});

describe("scanOutcomeText", () => {
  it("reports what a cancelled scan managed to do", () => {
    // A cancelled incremental scan has usually still added something. A user who
    // cancels and then sees nothing new would reasonably think the cancel undid
    // their work.
    expect(
      scanOutcomeText(
        progress({ state: "cancelled", counts: counts({ added: 12, unchanged: 3 }) }),
      ),
    ).toBe("Scan cancelled. 12 added before stopping.");
  });

  it("reports the failure when the scan itself broke", () => {
    expect(
      scanOutcomeText(
        progress({
          state: "failed",
          failure: {
            errorType: "permission",
            message: "Permission was refused",
            retryCount: 0,
            retryable: false,
            at: 1,
          },
        }),
      ),
    ).toBe("The scan failed: Permission was refused");
    // Unreachable through the scanner, which always writes a failure — but the
    // renderer must not be the thing that throws.
    expect(scanOutcomeText(progress({ state: "failed" }))).toBe("The scan failed.");
  });

  it("says a completed scan is finished, with its counts", () => {
    expect(scanOutcomeText(progress({ state: "completed", counts: counts({ missing: 2 }) }))).toBe(
      "Scan finished: 2 missing.",
    );
  });

  it("says plainly that an unfinished scan has not finished", () => {
    for (const state of ["scanning", "cancelling", "idle"] as const) {
      expect(scanOutcomeText(progress({ state }))).toBe("The scan has not finished.");
    }
  });
});

describe("describeCounts", () => {
  it("lists only what happened, in a fixed order", () => {
    expect(
      describeCounts(
        counts({ added: 1, changed: 2, moved: 3, restored: 4, missing: 5, unchanged: 6 }),
      ),
    ).toBe("1 added, 2 updated, 3 moved, 4 found again, 5 missing");
  });

  it("distinguishes a folder that changed nothing from one with no files", () => {
    // These are different facts: one says the scan worked and found nothing new,
    // the other says the folder is empty or was not walked.
    expect(describeCounts(counts({ unchanged: 9 }))).toBe("nothing changed");
    expect(describeCounts(EMPTY_SCAN_COUNTS)).toBe("no files");
  });

  it("groups thousands", () => {
    expect(describeCounts(counts({ added: 1_024 }))).toBe("1,024 added");
  });
});

describe("ScanStatus", () => {
  it("has no scan before the first one", () => {
    const status = new ScanStatus();
    expect(status.current).toBeUndefined();
    expect(status.busy).toBe(false);
  });

  it("is busy while a scan runs or is cancelling, and not otherwise", () => {
    // `busy` is what gates starting another scan of the same folder.
    const status = new ScanStatus();
    status.begin(progress());
    expect(status.busy).toBe(true);

    status.update((current) => ({ ...current, state: "cancelling" }));
    expect(status.busy).toBe(true);

    status.update((current) => ({ ...current, state: "completed" }));
    expect(status.busy).toBe(false);
  });

  it("delivers the current progress to a new subscriber immediately", () => {
    const status = new ScanStatus();
    status.begin(progress({ total: 10 }));
    const listener = vi.fn();

    status.subscribe(listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0]).toMatchObject({ total: 10 });
  });

  it("notifies subscribers of every update, and stops after unsubscribe", () => {
    const status = new ScanStatus(progress());
    const listener = vi.fn();
    const unsubscribe = status.subscribe(listener);
    listener.mockClear();

    status.update((current) => ({ ...current, completed: 1 }));
    status.update((current) => ({ ...current, completed: 2 }));
    unsubscribe();
    status.update((current) => ({ ...current, completed: 3 }));

    expect(listener).toHaveBeenCalledTimes(2);
    expect(status.current?.completed).toBe(3);
  });

  it("ignores an update with no scan in progress", () => {
    // The scanner's write path is not allowed to invent a scan.
    const status = new ScanStatus();
    status.update((current) => ({ ...current, completed: 5 }));
    expect(status.current).toBeUndefined();
  });

  it("forgets the scan when cleared", () => {
    const status = new ScanStatus(progress());
    status.clear();
    expect(status.current).toBeUndefined();
    expect(status.busy).toBe(false);
  });
});
