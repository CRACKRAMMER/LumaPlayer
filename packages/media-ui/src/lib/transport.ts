/**
 * What each playback state means for a transport control.
 *
 * Every question a transport bar asks — "is the play button a play or a pause",
 * "does the spinner show", "is there anything to step back to" — is a question
 * about the state machine, and the answers must come from `player-core`'s
 * predicates rather than from a second reading of `state.status` in a component.
 * A component that spelled out `state.status === "playing" || state.status ===
 * "buffering"` would be a copy of `isActive`, and the copy is what goes stale
 * when the machine grows a state.
 *
 * So this module is deliberately thin: where `player-core` already answers, the
 * answer is re-exported under a name that reads well at a call site; where it
 * does not, the rule is written once, here, and tested across all nine states.
 *
 * The one genuinely new rule is `canAdvance`, and even that does not re-derive
 * the queue's rules: it asks the queue's own `advance` whether it would produce
 * anything. Repeat modes and shuffle live there, and a button that decided for
 * itself whether it was at the end of a wrapped queue would be a second opinion
 * about the same question.
 */

import { advance, isActive, isLoaded, type PlaybackQueue, type PlaybackState } from "@luma/player-core";
import type { MediaError } from "@luma/media-core";

/**
 * Whether the play button currently means "play".
 *
 * The negated form of `isActive`, which is what the controller's own
 * `togglePlay` dispatches on. That is the whole reason this is a re-export and
 * not a local rule: if the icon and the action disagreed by one state, the
 * button would show "pause" and start playing.
 */
export function isPlayIntent(state: PlaybackState): boolean {
  return isActive(state);
}

/** Whether the play/pause button does anything at all. */
export function canTogglePlay(state: PlaybackState): boolean {
  // `idle`, `loading` and `error` are the three states the machine rejects both
  // `play` and `pause` in — there is no media to start or stop. Everything else
  // is loaded.
  return isLoaded(state);
}

/** Whether `stop` does anything: the same three states, for the same reason. */
export function canStop(state: PlaybackState): boolean {
  return isLoaded(state);
}

/**
 * Whether the player is working on something the user is waiting for.
 *
 * These three states are the ones where a spinner is honest. `seeking` is
 * included because a seek into an unbuffered region is a visible wait; the state
 * machine deliberately keeps it out of `buffering` for the same reason — the
 * timeline is showing the target and the spinner explains the gap.
 */
export function isBusy(state: PlaybackState): boolean {
  return state.status === "loading" || state.status === "buffering" || state.status === "seeking";
}

/** The failure to show, or `undefined` when playback is not in an error state. */
export function playbackError(state: PlaybackState): MediaError | undefined {
  return state.status === "error" ? state.error : undefined;
}

/** Whether retrying the failed source could plausibly help. */
export function isErrorRetryable(state: PlaybackState): boolean {
  return state.status === "error" && state.retryable;
}

/**
 * Whether `next` would go anywhere.
 *
 * Asks `advance` rather than re-deriving it, so repeat-all wrapping and an
 * empty queue are answered by the code that actually implements them.
 */
export function canAdvance(queue: PlaybackQueue): boolean {
  return advance(queue, "user").entry !== undefined;
}

/**
 * Whether `previous` would do anything.
 *
 * Always true once media is loaded, and that is the honest answer rather than a
 * lazy one: with a queue it steps back, without one it restarts what is playing,
 * and a source opened directly outside any queue still gets the restart. There
 * is exactly one state where it does nothing, and that state has nothing loaded.
 */
export function canRetreat(state: PlaybackState): boolean {
  return isLoaded(state);
}
