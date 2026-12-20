/**
 * The player's resume store, over the library's progress rows.
 *
 * `PlayerController` takes a `ProgressStore` — `{ get(sourceId), set(progress) }`
 * — and `LibraryService` keeps resume rows keyed by `mediaId`. Those key spaces
 * are the same string: `MediaSource.id`, `LibraryItem.id` and
 * `PlaybackProgress.mediaId` are one value produced once, so nothing has to be
 * translated and nothing can drift. What does need translating is the *shape*
 * and, more interestingly, the *rule*.
 *
 * ## Why `get` asks for an offer rather than for the row
 *
 * Two packages hold a threshold for "is this worth resuming", and they do not
 * agree:
 *
 *  - `library-core`'s `resumeOffer` refuses below `NEAR_START_SECONDS` (15) and
 *    at or past the completion threshold (95% by default). This is the rule the
 *    library grid's "Resume from 4:12" affordance is built from.
 *  - `player-core`'s `decideResume` refuses below `MIN_RESUME_SECONDS` (10) and
 *    within `COMPLETION_TAIL_SECONDS` (30) of the *end*. This is the rule the
 *    player seeks by.
 *
 * Asking the library for its offer and handing that to the player would still
 * leave the tail: a 100-second clip stopped at 80 seconds is 80% — an offer, by
 * the library — and 20 seconds from the end — a refusal, by the player. The card
 * would say "resume" and the player would start over.
 *
 * So this adapter does exactly one thing about it: it does not send a duration.
 * `decideResume` checks the tail only when the row carries a length it can
 * measure, and its own comment says why the position is trusted without one —
 * "refusing to resume because the length is unknown would break exactly the long
 * files where resuming matters most". Absent a duration the player defers
 * entirely to the library's judgement, which is the judgement the user was shown
 * when they clicked. One rule, applied once, by the package that owns the
 * library.
 *
 * `duration` is still *written*: `set` passes it through, because the row's
 * length is what `reportProgress` needs to compute a fraction, and a fraction is
 * what makes an item finished.
 *
 * ## Why `completed` is always false
 *
 * `resumeOffer` returns `undefined` for a finished row, and `undefined` becomes
 * a `start-over` decision a moment later. Reporting `completed: true` here would
 * be a second way to say the same thing, and the second way is the one that goes
 * stale.
 */

import type { LibraryService } from "@luma/library-core";
import type { resume } from "@luma/player-core";

/**
 * A `ProgressStore` over a `LibraryService`.
 *
 * `now` is injected for `updatedAt`, which the interface requires and nothing on
 * this path reads: it is stamped when `player-core` builds a row to store, and
 * this adapter is the one storing it, so it never sees the value the controller
 * wrote. The timestamp the UI sorts by is the library's own `lastPlayedAt`, set
 * by `reportProgress`.
 */
export function createLibraryProgressStore(
  library: LibraryService,
  now: () => number = () => Date.now(),
): resume.ProgressStore {
  return {
    usesResumeOffers: true,
    async get(sourceId: string): Promise<resume.WatchProgress | undefined> {
      const offer = await library.resumeOffer(sourceId);
      if (offer === undefined) return undefined;

      return {
        sourceId: offer.mediaId,
        position: offer.position,
        // See the header: leaving this off is what keeps the two packages from
        // disagreeing about a short item stopped near its end.
        updatedAt: now(),
        completed: false,
      };
    },

    async set(progress: resume.WatchProgress): Promise<void> {
      await library.reportProgress({
        mediaId: progress.sourceId,
        position: progress.position,
        ...(progress.duration === undefined ? {} : { duration: progress.duration }),
        at: progress.updatedAt,
      });
    },
  };
}
