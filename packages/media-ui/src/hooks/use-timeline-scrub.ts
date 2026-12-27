/**
 * The timeline's half of the scrubbing contract.
 *
 * `src/lib/scrub.ts` decides *what position to draw*; this hook owns the two
 * things a pure module cannot — when a seek is actually issued, and where the
 * latch that holds the handle is kept across renders.
 *
 * The division of labour with `@luma/ui`'s `Slider` is the whole design:
 *
 *  - `onValueChange` fires on every pointer move during a drag. It moves the
 *    handle and nothing else. No seek, ever.
 *  - `onValueCommit` fires once when the interaction ends — on pointer release,
 *    and once per key press for the keyboard. It issues exactly one seek.
 *
 * A drag that seeks on every move is the thing this exists to prevent: dozens of
 * seeks a second, each a range request or a decoder flush, and the one that
 * lands is usually not the one the user let go on. The `Slider`'s own
 * documentation says the same thing from the other side, which is why the split
 * costs one callback rather than a reimplementation of the control.
 */

import { useCallback, useEffect, useState } from "react";

import { canSeek, playbackPosition, type PlaybackState, type PlayerController } from "@luma/player-core";

import { invoke } from "../lib/invoke";
import {
  NO_SCRUB,
  commitPosition,
  displayedPosition,
  isActive,
  isScrubbing,
  isSettling,
  previewPosition,
  settleScrub,
  type TimelineScrub,
} from "../lib/scrub";
import { usePlayerState } from "./use-player-values";

/**
 * Fallback bound for a committed seek that never enters `seeking` and never
 * emits `seeked` (for instance a browser that silently clamps or ignores an
 * identical timestamp while paused). Prevents the settling latch and preview
 * bubble from ever remaining stuck indefinitely.
 */
const SETTLE_FALLBACK_MS = 2000;

export interface TimelineScrubController {
  /** The playback state the timeline renders from. */
  readonly state: PlaybackState;
  /** The latch, after reconciliation against the latest state. */
  readonly scrub: TimelineScrub;
  /** Where to draw the handle, in seconds. */
  readonly position: number;
  /** A drag is in progress and no seek has been sent yet. */
  readonly scrubbing: boolean;
  /** A seek has been sent and the player has not confirmed it yet. */
  readonly settling: boolean;
  /** Whether the handle is being held — by a drag, or by an unconfirmed seek. */
  readonly active: boolean;
  /** The handle moved. Nothing is asked of the player. */
  preview(position: number): void;
  /** The interaction ended. One seek is issued, and the handle stays put. */
  commit(position: number): void;
  /** The interaction was abandoned — a cancelled pointer. Returns to the player. */
  cancel(): void;
}

/**
 * Wire a timeline's scrubbing to a controller.
 *
 * The latch is React state, and it is reconciled with the player's own state
 * *during render* rather than in an effect. That is deliberate and is the part
 * worth reading twice: an effect would commit and paint the frame in which the
 * player has already reported a new position while the latch has not yet been
 * released, and the handle would sit one frame behind at exactly the moment the
 * user is watching it. Reconciling during render means the frame that draws the
 * new position is the frame that decides the latch is no longer needed.
 */
export function useTimelineScrub(controller: PlayerController): TimelineScrubController {
  const state = usePlayerState(controller);
  const [scrub, setScrub] = useState<TimelineScrub>(NO_SCRUB);

  const settled = settleScrub(scrub, state);
  if (settled !== scrub) setScrub(settled);

  // Release any settling latch immediately when the engine confirms `seeked`
  // (even when keyframe alignment lands >0.5s away or <0.5s from origin while
  // paused), and clear any active scrub on source replacement or playback error.
  useEffect(() => {
    const offSeeked = controller.on("seeked", () => {
      setScrub((current) => (current.kind === "settling" ? NO_SCRUB : current));
    });
    const offSource = controller.on("source-changed", () => {
      setScrub(NO_SCRUB);
    });
    const offError = controller.on("error", () => {
      setScrub(NO_SCRUB);
    });
    return () => {
      offSeeked();
      offSource();
      offError();
    };
  }, [controller]);

  // Safety timeout when a committed seek never moves into `seeking` and never
  // produces `seeked` (e.g. paused seek to current position or rejected seek).
  useEffect(() => {
    if (settled.kind !== "settling" || state.status === "seeking") return;
    const timer = setTimeout(() => {
      setScrub((current) => (current.kind === "settling" ? NO_SCRUB : current));
    }, SETTLE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [settled, state.status]);

  const preview = useCallback((position: number) => {
    // Updated rather than replaced, because a preview must not overwrite a latch
    // for the same position: Radix reports a keyboard step as a commit followed
    // by a change, and the second of the two would otherwise undo the first. See
    // `previewPosition`.
    setScrub((current) => previewPosition(position, current));
  }, []);

  const commit = useCallback(
    (position: number) => {
      const current = controller.getState();
      // A live stream refuses seeks, and asking anyway would put a rejection in
      // the log for a control the user should never have been offered. The
      // timeline does not render a handle for live media; this is the second
      // line of defence, for a caller that drives the hook directly.
      if (!canSeek(current)) {
        setScrub(NO_SCRUB);
        return;
      }

      // The origin is read from the controller rather than taken from the last
      // render's state: it is what the player reports *at the moment the seek is
      // asked for*, which is exactly the value the engine will keep reporting
      // until it acts, and that is what makes the latch's hold-vs-release
      // decision correct rather than approximate.
      setScrub(commitPosition(position, playbackPosition(current)));
      invoke(() => controller.seek(position), "seek");
    },
    [controller],
  );

  const cancel = useCallback(() => {
    setScrub(NO_SCRUB);
  }, []);

  return {
    state,
    scrub: settled,
    position: displayedPosition(state, settled),
    scrubbing: isScrubbing(settled),
    settling: isSettling(settled),
    active: isActive(settled),
    preview,
    commit,
    cancel,
  };
}
