/*
 * The playhead, as the one number a component can subscribe to.
 *
 * ## Why this exists next to `usePlayerState`
 *
 * `usePlayerValues.ts` reads the player one value at a time and deliberately
 * makes `usePlayerState` the widest hook in the package: position is part of the
 * state machine's state, so that hook re-renders on every `timeupdate`, which is
 * correct for a timeline and wrong for anything else. There was no *narrow* way
 * to ask for just the playhead, and so the only way to get one was the widest
 * hook in the package.
 *
 * That mattered here because of who consumes it. `SubtitleOverlay` takes
 * `currentTime` as a plain prop so that it is a pure function of what it
 * displays; the caller that renders it over a player has to produce that prop
 * sixty times a second. If the only way to get it were `usePlayerState`, the
 * caller would subscribe to the whole snapshot — buffer ranges, track list,
 * queue, capabilities, history, A-B section — and rebuild all of it on every
 * frame, to read one float. This hook reads one float.
 *
 * ## Why state and not `useSyncExternalStore`
 *
 * `useSyncExternalStore` is the idiomatic tool for "subscribe to an external
 * store" and it was the first version of this hook. It requires a `getSnapshot`
 * that returns a *cached* value, and caching means mutating an object during
 * render — which the rules this repository lints with reject for the same reason
 * they reject reading a ref during render: React may render a component twice
 * or discard a render, and a store written during a render that never committed
 * is a store that lies. `useState` with a subscription is the same contract
 * without the cache: the value is only ever written from the event callback and
 * from the render-phase adjustment below, both of which React knows about.
 *
 * ## The contract
 *
 * Re-renders only on `time-update`, which the controller coalesces: an element
 * that fires several `timeupdate`s inside one microtask produces one render, not
 * one per event. Returns `0` when there is no controller, which is the position
 * of a player that has not loaded anything and is the right thing for a
 * `formatClock` call to receive.
 */

import { useEffect, useState } from "react";

import { playbackPosition } from "@luma/player-core";

import type { PlayerController } from "@luma/player-core";

function positionOf(controller: PlayerController | undefined): number {
  return controller ? playbackPosition(controller.getState()) : 0;
}

export function useCurrentTime(controller: PlayerController | undefined): number {
  const [time, setTime] = useState(() => positionOf(controller));

  // A controller swapped for another has to be re-read, and the documented way
  // to adjust state in response to a changed input is during render rather than
  // in an effect — an effect would paint one frame of the previous controller's
  // playhead. A ref is not usable here for the same reason this hook does not
  // use `useSyncExternalStore`; see the note above.
  const [source, setSource] = useState(controller);
  if (source !== controller) {
    setSource(controller);
    setTime(positionOf(controller));
  }

  useEffect(() => {
    if (!controller) return;

    return controller.on("time-update", (payload) => {
      // A `timeupdate` reporting the position already in hand is not a change.
      // React would bail out of the render on its own, but only after a full
      // pass through every component subscribed to this value.
      setTime((previous) => (Object.is(previous, payload.position) ? previous : payload.position));
    });
  }, [controller]);

  return time;
}
