/**
 * The completion rules (§ 三十四). Each block below is one of the brief's
 * explicit decisions, and each is tested at the boundary where a plausible
 * implementation gets it wrong — `position === duration`, `NaN` comparisons,
 * dividing by an absent duration.
 */

import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import {
  COMPLETION_THRESHOLD_MAX,
  COMPLETION_THRESHOLD_MIN,
  DEFAULT_COMPLETION_THRESHOLD,
  DEFAULT_PROGRESS_RULES,
  applyProgressUpdate,
  emptyProgress,
  isFinishedAt,
  isNearStart,
  isResumable,
  isUnknownDuration,
  markUnwatched,
  markWatched,
  normaliseProgressRules,
  progressFraction,
  resumeOffer,
  type PlaybackProgress,
} from "./progress";

function row(overrides: Partial<PlaybackProgress> = {}): PlaybackProgress {
  return {
    mediaId: "file:1",
    position: 0,
    progress: 0,
    lastPlayedAt: 0,
    finished: false,
    ...overrides,
  };
}

describe("isUnknownDuration", () => {
  it.each([[undefined], [0], [-5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    "treats %s as unknown",
    (value) => {
      expect(isUnknownDuration(value)).toBe(true);
    },
  );

  it("accepts a positive finite duration", () => {
    expect(isUnknownDuration(1)).toBe(false);
    expect(isUnknownDuration(0.001)).toBe(false);
  });

  it("treats a zero duration as unknown rather than as instant", () => {
    // That is what a probe reports for a file it could not read and what an HLS
    // manifest reports before a segment loads.
    expect(isUnknownDuration(0)).toBe(true);
  });
});

describe("progressFraction", () => {
  it("returns 0 instead of NaN when the duration is unknown", () => {
    // `NaN > 0.95` is false, so a NaN fraction looks valid and never completes.
    expect(progressFraction(30, undefined)).toBe(0);
    expect(progressFraction(30, 0)).toBe(0);
    expect(Number.isNaN(progressFraction(30, undefined))).toBe(false);
  });

  it("clamps at 1 rather than overflowing a progress bar", () => {
    expect(progressFraction(200, 100)).toBe(1);
    expect(progressFraction(50, 100)).toBe(0.5);
  });

  it("treats a negative or non-finite position as the start", () => {
    expect(progressFraction(-5, 100)).toBe(0);
    expect(progressFraction(Number.NaN, 100)).toBe(0);
  });
});

describe("isNearStart", () => {
  it("uses the smaller of the absolute and proportional windows, so neither alone decides", () => {
    // A 20-second clip: the absolute 15s window would swallow three quarters of
    // it, so the 2% window (0.4s) is the one that applies.
    expect(isNearStart(0.4, 20)).toBe(true);
    expect(isNearStart(15, 20)).toBe(false);

    // A three-hour film: the proportional window would swallow 3.6 minutes of
    // real watching, so the absolute 15s window is the one that applies.
    expect(isNearStart(10, 10_800)).toBe(true);
    expect(isNearStart(210, 10_800)).toBe(false);
  });

  it("treats the very start, a negative position and a non-finite one as not-started", () => {
    expect(isNearStart(0, 7_200)).toBe(true);
    expect(isNearStart(-1, 7_200)).toBe(true);
    expect(isNearStart(Number.NaN, 7_200)).toBe(true);
  });

  it("uses the absolute window alone when the duration is unknown", () => {
    expect(isNearStart(10, undefined)).toBe(true);
    expect(isNearStart(20, undefined)).toBe(false);
  });

  it("follows configured rules", () => {
    const rules = { ...DEFAULT_PROGRESS_RULES, nearStartSeconds: 60 };
    expect(isNearStart(30, 7_200, rules)).toBe(true);
    expect(isNearStart(61, 7_200, rules)).toBe(false);
  });

  it("lets either configured window close the rule off, since the smaller one wins", () => {
    // `min()` means a zero on either side leaves no window at all — which is how
    // a user asks for "never treat anything as not started".
    const noWindow = { ...DEFAULT_PROGRESS_RULES, nearStartSeconds: 60, nearStartRatio: 0 };
    expect(isNearStart(30, 7_200, noWindow)).toBe(false);
    expect(isNearStart(0, 7_200, noWindow)).toBe(true);
  });
});

describe("isFinishedAt", () => {
  it("is a threshold, not an equality", () => {
    // The bug § 三十四 names: watched to the end, sitting at 99.8%, never finished.
    expect(isFinishedAt(99.8, 100)).toBe(true);
    expect(isFinishedAt(94.9, 100)).toBe(false);
    expect(isFinishedAt(95, 100)).toBe(true);
  });

  it("never finishes a live stream", () => {
    expect(isFinishedAt(3_600, undefined)).toBe(false);
    expect(isFinishedAt(3_600, 0)).toBe(false);
  });

  it("does not finish on a non-finite position", () => {
    // A decoder that reports Infinity has not told us the file ended.
    expect(isFinishedAt(Number.NaN, 100)).toBe(false);
    expect(isFinishedAt(Number.POSITIVE_INFINITY, 100)).toBe(false);
  });

  it("follows a configured threshold", () => {
    const rules = { ...DEFAULT_PROGRESS_RULES, completionThreshold: 0.8 };
    expect(isFinishedAt(85, 100, rules)).toBe(true);
    expect(isFinishedAt(85, 100)).toBe(false);
  });
});

describe("isResumable", () => {
  it("excludes a finished item, which is the brief's 'resumed then finished' rule", () => {
    expect(isResumable(row({ position: 50, duration: 100, progress: 0.5, finished: true }))).toBe(
      false,
    );
  });

  it("excludes a row whose engine reported the exact end", () => {
    // An older row, or a stream that ended before the threshold: offering to
    // resume at the last frame is the same bug in a different disguise.
    expect(isResumable(row({ position: 100, duration: 100, progress: 1 }))).toBe(false);
  });

  it("excludes a live stream and an unprobed row", () => {
    expect(isResumable(row({ position: 500 }))).toBe(false);
    expect(isResumable(row({ position: 500, duration: 0 }))).toBe(false);
  });

  it("excludes the start, on the window that fits the media's length", () => {
    // A 100-second clip gets the 2-second proportional window, so second one is
    // still the start and second three is a real position.
    expect(isResumable(row({ position: 0, duration: 100 }))).toBe(false);
    expect(isResumable(row({ position: 1, duration: 100 }))).toBe(false);
    expect(isResumable(row({ position: 3, duration: 100 }))).toBe(true);
  });

  it("includes a real position", () => {
    expect(isResumable(row({ position: 50, duration: 100, progress: 0.5 }))).toBe(true);
  });
});

describe("applyProgressUpdate", () => {
  const clock = createManualClock(1_000);

  it("stores no position for a live stream, because the timeline has moved on", () => {
    const next = applyProgressUpdate(
      undefined,
      { mediaId: "file:1", position: 724 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );

    expect(next.position).toBe(0);
    expect(next.progress).toBe(0);
    expect(next.duration).toBeUndefined();
    expect(next.finished).toBe(false);
    // What a Recently Played row needs is kept.
    expect(next.lastPlayedAt).toBe(1_000);
  });

  it("never divides by zero for a live stream", () => {
    const next = applyProgressUpdate(
      undefined,
      { mediaId: "file:1", position: 12, duration: 0 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );
    expect(next.progress).toBe(0);
    expect(next.duration).toBeUndefined();
  });

  it("clamps a position past the end", () => {
    // Decoders and manifest refreshes both report slightly past the duration on
    // the final frame; an unclamped value renders as an overflowing bar.
    const next = applyProgressUpdate(
      undefined,
      { mediaId: "file:1", position: 100.4, duration: 100 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );
    expect(next.position).toBe(100);
    expect(next.progress).toBe(1);
    expect(next.finished).toBe(true);
  });

  it("clears finished when the item is played again from the start", () => {
    const previous = row({ position: 100, duration: 100, progress: 1, finished: true });
    const next = applyProgressUpdate(
      previous,
      { mediaId: "file:1", position: 10, duration: 100 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );

    expect(next.finished).toBe(false);
    expect(next.position).toBe(10);
  });

  it("does not let a player that momentarily lost the duration erase the stored one", () => {
    // A `<video>` element reports NaN for the duration until metadata loads;
    // treating that as "live" drops the item out of Continue Watching.
    const previous = row({ position: 600, duration: 1_200, progress: 0.5 });
    const next = applyProgressUpdate(
      previous,
      { mediaId: "file:1", position: 620 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );

    expect(next.duration).toBe(1_200);
    expect(next.position).toBe(620);
  });

  it("takes the timestamp the caller passed, for a player that batches", () => {
    const next = applyProgressUpdate(
      undefined,
      { mediaId: "file:1", position: 5, duration: 100, at: 99 },
      DEFAULT_PROGRESS_RULES,
      clock.now,
    );
    expect(next.lastPlayedAt).toBe(99);
  });
});

describe("markWatched / markUnwatched", () => {
  it("leaves a live stream unfinished, because finished has no meaning for it", () => {
    const watched = markWatched(row({ position: 0 }), createManualClock(5).now);
    expect(watched.finished).toBe(false);
    expect(watched.lastPlayedAt).toBe(5);
  });

  it("moves the position to the end so the row reads consistently", () => {
    const watched = markWatched(
      row({ position: 10, duration: 100, progress: 0.1 }),
      createManualClock(5).now,
    );
    expect(watched.position).toBe(100);
    expect(watched.progress).toBe(1);
    expect(watched.finished).toBe(true);
  });

  it("clears the position when the user marks an item unwatched", () => {
    // Clearing only the flag leaves a row at 96% that is not finished, and
    // Continue Watching then offers "resume" two minutes before the end.
    const unwatched = markUnwatched(
      row({ position: 96, duration: 100, progress: 0.96, finished: true }),
      createManualClock(9).now,
    );

    expect(unwatched.finished).toBe(false);
    expect(unwatched.position).toBe(0);
    expect(unwatched.progress).toBe(0);
    expect(unwatched.duration).toBe(100);
    expect(unwatched.lastPlayedAt).toBe(9);
    expect(isResumable(unwatched)).toBe(false);
  });
});

describe("resumeOffer", () => {
  it("offers nothing when the row is not resumable", () => {
    expect(resumeOffer(undefined)).toBeUndefined();
    expect(resumeOffer(row({ position: 1, duration: 100 }))).toBeUndefined();
    expect(resumeOffer(row({ position: 100, duration: 100, finished: true }))).toBeUndefined();
    expect(resumeOffer(row({ position: 500 }))).toBeUndefined();
  });

  it("offers the stored position and the fraction the user saw", () => {
    expect(resumeOffer(row({ position: 300, duration: 1_200, progress: 0.25 }))).toEqual({
      mediaId: "file:1",
      position: 300,
      fraction: 0.25,
    });
  });
});

describe("normaliseProgressRules", () => {
  it("clamps a threshold that would finish everything or nothing", () => {
    expect(normaliseProgressRules({ completionThreshold: 0 }).completionThreshold).toBe(
      COMPLETION_THRESHOLD_MIN,
    );
    expect(normaliseProgressRules({ completionThreshold: 2 }).completionThreshold).toBe(
      COMPLETION_THRESHOLD_MAX,
    );
    expect(normaliseProgressRules({}).completionThreshold).toBe(DEFAULT_COMPLETION_THRESHOLD);
  });

  it("falls back rather than propagating a non-finite value", () => {
    // These arrive from a hand-edited settings file.
    expect(normaliseProgressRules({ completionThreshold: Number.NaN }).completionThreshold).toBe(
      DEFAULT_COMPLETION_THRESHOLD,
    );
    expect(normaliseProgressRules({ nearStartSeconds: -1 }).nearStartSeconds).toBe(
      DEFAULT_PROGRESS_RULES.nearStartSeconds,
    );
    expect(normaliseProgressRules({ nearStartRatio: 5 }).nearStartRatio).toBe(1);
  });

  it("accepts a zero near-start window, which asks for no not-started rule", () => {
    expect(
      normaliseProgressRules({ nearStartSeconds: 0, nearStartRatio: 0 }).nearStartSeconds,
    ).toBe(0);
  });
});

describe("emptyProgress", () => {
  it("is a row for something never played", () => {
    expect(emptyProgress("file:1", createManualClock(3).now)).toEqual({
      mediaId: "file:1",
      position: 0,
      progress: 0,
      lastPlayedAt: 3,
      finished: false,
    });
  });
});
