/**
 * What the timeline shows while the user is scrubbing, and what it shows while
 * the seek that scrubbing produced is still in flight.
 *
 * ## The problem
 *
 * Three numbers want to be the handle's position at the same time:
 *
 *  1. Where the user just dragged to.
 *  2. Where the *engine* reports playback to be — which, for the whole duration
 *     of a seek, is still the position the seek started from.
 *  3. The seek's target.
 *
 * Drawing (2) is what makes a scrubber look broken: the user releases the handle
 * at 42:18, the engine takes a moment to get there, and the handle snaps back to
 * 3:07 until it does. That snap is the single most-reported bug in every
 * hand-rolled player, and it comes from treating the engine's report as the only
 * truth.
 *
 * ## The policy
 *
 * **A drag never seeks. A release seeks once, and the handle holds the released
 * position until the player confirms it.**
 *
 * Seeking on every pointer move is the other way to build this, and it is worse
 * than it looks: a drag generates dozens of seeks a second, each one a network
 * range request or a decoder flush, and the engine ends up processing a backlog
 * of positions the user has already dragged past. The seek that finally lands is
 * often not the one they let go on. `@luma/ui`'s `Slider` is built for exactly
 * this split — `onValueChange` during the interaction, `onValueCommit` once at
 * the end — so the policy costs one callback, not a reimplementation of the
 * control.
 *
 * The three states below are the whole of it, and they are pure: `@luma/ui`'s
 * slider owns the pointer, the controller owns the seek, and this module owns
 * the question "what number should the handle be drawn at".
 *
 * ## Why `settling` exists rather than reading the state alone
 *
 * The state machine does its half already: while a seek is in flight it holds
 * the *target*, and `packages/player-core/src/state` documents at length that
 * the pre-seek position must not be drawn during `seeking`. But there is a
 * window before that. `WebPlaybackEngine.seek` assigns `element.currentTime` and
 * waits for the element's `seeking` event, which the browser fires in a later
 * task — so for at least one frame after a release the state still says
 * "playing, at 3:07" and nothing at all has recorded that a seek was asked for.
 * Drawing the state there is the snap. Holding the released value through that
 * window is what `settling` is for.
 */

import type { PlaybackState } from "@luma/player-core";

/**
 * How close the engine's reported position must be to the position the user
 * released at for the seek to count as arrived.
 *
 * Half a second, and the number is chosen rather than tuned: a browser lands a
 * seek on a keyframe, so the reported position is routinely a fraction of a
 * second away from the request, and a tolerance of zero would mean every seek
 * "arrived somewhere else". Half a second is below the granularity a user can
 * see on a seek bar and above the drift a keyframe seek produces.
 */
export const SEEK_SETTLE_TOLERANCE_SECONDS = 0.5;

export type TimelineScrub =
  /** Nothing is being scrubbed; the player's own position is the truth. */
  | { readonly kind: "idle" }
  /** A pointer drag or a key press has moved the handle. No seek has been sent. */
  | { readonly kind: "preview"; readonly position: number }
  /**
   * A seek was sent for `position`, which was reached from `origin`.
   *
   * `origin` is what makes "the engine has not acted yet" distinguishable from
   * "the engine went somewhere else" — see `settleScrub`.
   */
  | { readonly kind: "settling"; readonly position: number; readonly origin: number };

export const NO_SCRUB: TimelineScrub = { kind: "idle" };

/**
 * The handle moved, but nothing has been asked of the player.
 *
 * `current` is the latch to preserve, and it is not an optimisation. `Slider` is
 * controlled, and Radix reports a keyboard step as a commit *and* a change, in
 * that order — the commit is called from inside the state updater that produces
 * the value, and the change follows it out of the same call. So one arrow press
 * arrives here as `commit(47)` then `preview(47)`, and a preview that overwrote
 * the latch would replace a seek that is settling with a drag that has already
 * ended: `settleScrub` only ever releases a `settling` latch, so the handle would
 * hold that number for the rest of the session and the preview bubble would sit
 * on the screen until something else touched the timeline.
 *
 * A preview of the position that was just committed is not a new drag. A real
 * one — the user taking hold of the handle again — reports the same position for
 * the frame or two before they move off it, and keeping the latch there draws
 * the identical position; the only difference is which of the two names the
 * state carries, and the next pointer move settles that.
 */
export function previewPosition(
  position: number,
  current: TimelineScrub = NO_SCRUB,
): TimelineScrub {
  if (!Number.isFinite(position)) return NO_SCRUB;
  if (current.kind === "settling" && current.position === position) return current;
  return { kind: "preview", position };
}

/** A seek has been issued from `origin` to `position`. */
export function commitPosition(position: number, origin: number): TimelineScrub {
  if (!Number.isFinite(position)) return NO_SCRUB;
  return { kind: "settling", position, origin: Number.isFinite(origin) ? origin : position };
}

export function isScrubbing(scrub: TimelineScrub): boolean {
  return scrub.kind === "preview";
}

export function isSettling(scrub: TimelineScrub): boolean {
  return scrub.kind === "settling";
}

/** Whether a drag is in progress or a committed seek is still being confirmed. */
export function isActive(scrub: TimelineScrub): boolean {
  return scrub.kind !== "idle";
}

/**
 * Advance the scrub state after the player reported a new state.
 *
 * Called on every `state-changed`. The four answers, in the order they are
 * decided:
 *
 *  1. **Not settling** — nothing to settle. A preview survives state changes on
 *     purpose: the user is dragging, the player is still playing, and the handle
 *     must stay under their finger while `time-update` fires underneath it.
 *  2. **The state has no position** (idle, loading, error) — the source was
 *     replaced or failed. There is nothing left to hold a position against.
 *  3. **The state is seeking** — in flight. Hold: `displayedPosition` renders
 *     the seek's target, so there is nothing to fall back to yet.
 *  4. **The report is within tolerance of the release point** — arrived. Drop the
 *     latch and let the player's own position drive the handle from here.
 *  5. **The report is still where the seek started from** — the engine has not
 *     acted yet (see the note at the top of this file). Hold.
 *  6. **Anything else** — the engine went somewhere other than where it was
 *     asked to, or played on regardless. Its report is the truth, and holding
 *     the user's number would be the handle arguing with the player.
 *
 * Case 6 is also what recovers from a *refused* seek: a paused player whose seek
 * was rejected keeps reporting its old position, and the first time the position
 * moves more than the tolerance away from it, the latch releases. On a playing
 * player that takes a fraction of a second, which is why it is acceptable for
 * this to be a little loose rather than tracked exactly.
 */
export function settleScrub(scrub: TimelineScrub, state: PlaybackState): TimelineScrub {
  if (scrub.kind !== "settling") return scrub;
  if (!("position" in state)) return NO_SCRUB;
  if (state.status === "seeking") return scrub;
  if (Math.abs(state.position - scrub.position) <= SEEK_SETTLE_TOLERANCE_SECONDS) return NO_SCRUB;
  if (Math.abs(state.position - scrub.origin) <= SEEK_SETTLE_TOLERANCE_SECONDS) return scrub;
  return NO_SCRUB;
}

/**
 * The position to draw the handle at, in seconds.
 *
 * The precedence is the point: an in-progress drag outranks everything, then a
 * committed seek, and only then the player's own report — which during a seek is
 * the position being sought *from*, and which `player-core` deliberately keeps
 * off the target so that the engine's `time-update` stream cannot drag a settled
 * position backwards.
 *
 * A state with no position (idle, error, loading) has no position to draw, so
 * the scrub value is used if there is one and zero otherwise. Rendering `0` for
 * "nothing loaded" is right: the caller draws a disabled bar for those states
 * anyway, and a component that returned `undefined` would push the same
 * fallback into every consumer.
 */
export function displayedPosition(state: PlaybackState, scrub: TimelineScrub): number {
  if (scrub.kind === "preview") return scrub.position;
  if (state.status === "seeking") return state.target;
  if (scrub.kind === "settling") return scrub.position;
  return "position" in state ? state.position : 0;
}
