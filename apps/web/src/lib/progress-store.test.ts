/**
 * The seam between the player's resume rule and the library's.
 *
 * The two packages disagree on purpose, and the disagreement is not a bug to be
 * papered over — it is written down in `progress-store.ts`'s header. What is
 * tested here is that the adapter resolves it in the direction it claims, and
 * that the resolution is *observable* rather than incidental: the row that comes
 * out of `get` has no duration, and the second assertion in each case is what
 * `decideResume` does with that row.
 *
 * That second half matters more than the first. Asserting "duration is
 * undefined" would pass against an adapter that returned nothing at all, or
 * against one whose omission happened to make the player refuse. The test that
 * counts is the one that plays a 100-second clip stopped at 80 seconds and shows
 * that the card and the player agree about it.
 *
 * The library here is the real one over the real in-memory repository, not a
 * mock. A double would answer whatever the test told it to, which is exactly the
 * thing under examination.
 */

import { createManualClock } from "@luma/library-core";
import { LibraryService, MemoryLibraryRepository } from "@luma/library-core";
import type { PlaybackProgress } from "@luma/library-core";
import { resume } from "@luma/player-core";
import { describe, expect, it } from "vitest";

import { createLibraryProgressStore } from "./progress-store";

/** A row, as the repository stores it. */
function row(overrides: Partial<PlaybackProgress> & { mediaId: string }): PlaybackProgress {
  return { position: 0, progress: 0, lastPlayedAt: 0, finished: false, ...overrides };
}

function build(progress: readonly PlaybackProgress[] = []): {
  readonly library: LibraryService;
  readonly store: resume.ProgressStore;
} {
  // `.now` and not the clock itself: `Clock` is a bare `() => number`, and the
  // manual clock is an object carrying one alongside `advance` and `set`. `now`
  // is a closure rather than a method, so it survives being detached — which is
  // exactly the sort of thing that would otherwise be discovered as a runtime
  // `this is undefined` the first time a test advanced time.
  const library = new LibraryService(new MemoryLibraryRepository({ progress }), {
    clock: createManualClock(1_000).now,
  });
  return { library, store: createLibraryProgressStore(library, () => 5_000) };
}

describe("createLibraryProgressStore", () => {
  describe("get", () => {
    it("offers back a position the library considers resumable", async () => {
      const { store } = build([row({ mediaId: "file:1", position: 600, duration: 3600 })]);

      expect(await store.get("file:1")).toEqual({
        sourceId: "file:1",
        position: 600,
        updatedAt: 5_000,
        completed: false,
      });
    });

    it("offers nothing for a source with no progress at all", async () => {
      const { store } = build();

      expect(await store.get("file:1")).toBeUndefined();
    });

    it("offers nothing while the item is still in the near-start window", async () => {
      // 10 seconds into a film is below the library's 15-second window. The
      // player's own threshold is 10, so this row is one the *player* would
      // accept — the library is the stricter of the two here, and the adapter
      // must not overrule it: the grid never showed a resume card for this row,
      // so the player must not silently resume it either.
      const { store } = build([row({ mediaId: "file:1", position: 10, duration: 3600 })]);

      expect(await store.get("file:1")).toBeUndefined();
    });

    it("offers nothing for a finished item", async () => {
      const { store } = build([
        row({ mediaId: "file:1", position: 3590, duration: 3600, progress: 0.997, finished: true }),
      ]);

      expect(await store.get("file:1")).toBeUndefined();
    });

    it("does not send a duration, and that is what makes a short item resume", async () => {
      // The case the two rules disagree about. 91 seconds of a 100-second clip
      // is 91% — below the library's 95% completion threshold, so the library
      // offers resume — while 9 seconds remaining is inside player-core's 10%
      // proportional tail window (10s). Omitting duration on read keeps the
      // library card and the player controller in agreement.
      const { store } = build([row({ mediaId: "file:1", position: 91, duration: 100 })]);

      const progress = await store.get("file:1");
      expect(progress?.position).toBe(91);
      expect(progress).not.toHaveProperty("duration");

      // What makes the omission load-bearing rather than cosmetic: the same
      // position *with* the length it was measured against is refused.
      expect(resume.decideResume(progress, 100)).toEqual({
        kind: "start-over",
        reason: "near-end",
      });
      expect(resume.decideResume(progress, progress?.duration)).toEqual({
        kind: "resume",
        position: 91,
      });
    });

    it("keeps the two rules agreeing about a long item", async () => {
      // The other direction: the player would accept this on its own terms too,
      // so the omission costs nothing here. A fix that only worked for short
      // items would be a different bug.
      const { store } = build([row({ mediaId: "file:1", position: 1200, duration: 3600 })]);

      const progress = await store.get("file:1");
      expect(resume.decideResume(progress, progress?.duration)).toEqual({
        kind: "resume",
        position: 1200,
      });
    });
  });

  describe("set", () => {
    it("passes the duration through, because a fraction needs a length", async () => {
      const { library, store } = build();

      await store.set({
        sourceId: "file:1",
        position: 1800,
        duration: 3600,
        updatedAt: 5_000,
        completed: false,
      });

      const stored = await library.resumeOffer("file:1");
      expect(stored).toEqual({ mediaId: "file:1", position: 1800, fraction: 0.5 });
    });

    it("writes a position with no duration without ever making it resumable", async () => {
      // A source whose length is unknown — a stream, a file that was never
      // probed. The library's answer is stronger than "unfinishable": a row with
      // no duration is not resumable at all, because `position / duration` has
      // no answer and a resume prompt needs one. So the position is not kept
      // either. What survives is the row itself, which is what a Recently Played
      // list reads.
      //
      // This is the adapter's job to get right rather than the library's: it is
      // the one deciding that a `WatchProgress` with no duration is a legal
      // thing to send, and the one that has to accept the answer.
      const { library, store } = build();

      await store.set({
        sourceId: "live:1",
        position: 43,
        updatedAt: 6_000,
        completed: false,
      });

      const written = await library.reportProgress({ mediaId: "live:1", position: 43, at: 6_000 });
      expect(written.finished).toBe(false);
      expect(await library.resumeOffer("live:1")).toBeUndefined();
      expect(await store.get("live:1")).toBeUndefined();
    });

    it("lets a position near the end finish the item", async () => {
      // The library's rule, applied by the library: the adapter does not
      // second-guess it on the write path either. `completed` on the incoming
      // `WatchProgress` is ignored on purpose — see the header.
      const { library, store } = build();

      await store.set({
        sourceId: "file:1",
        position: 3_590,
        duration: 3_600,
        updatedAt: 5_000,
        completed: false,
      });

      expect(await library.resumeOffer("file:1")).toBeUndefined();
    });
  });
});
