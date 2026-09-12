/**
 * Whether the controls should be on screen right now.
 *
 * Every full-screen player hides its chrome after a few seconds of stillness,
 * and every hand-rolled version of that rule gets the same four cases wrong:
 *
 *  1. **Hiding while the pointer is over the bar.** The user is reaching for a
 *     button; the button leaves. The pointer's presence is tracked here, and it
 *     holds the controls up on its own.
 *  2. **Hiding while something inside has focus.** A keyboard user tabs to the
 *     mute button, the timer expires, and the control they are about to press
 *     disappears — taking the focus ring with it. Focus inside the container
 *     holds them up too, which is why this listens to `focusin` rather than
 *     `focus`: focus does not bubble, and the thing that gets focused is a
 *     button three levels down.
 *  3. **Hiding an error.** A player that failed has something to say, and it must
 *     not fade out mid-sentence. `pinned` is the caller's answer to that.
 *  4. **Hiding and leaving the keyboard able to tab into what is not there.** The
 *     component that renders the bar marks it `inert` while hidden, so nothing
 *     invisible is reachable — the hook's job is only to say *when*.
 *
 * ## Reduced motion
 *
 * Nothing here animates: the answer is a boolean, and the fade is a CSS
 * transition on the bar, suppressed under `prefers-reduced-motion` by the
 * stylesheet. Auto-hiding is not motion — it is the difference between a player
 * that can be watched and one with a permanent strip of buttons across it — so
 * it is not disabled here.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/**
 * How long the player must be still before the controls hide.
 *
 * Three seconds, which is the interval every video player has converged on: long
 * enough to read the bar and decide, short enough that a still frame is not
 * covered by chrome for long. Not exported as a tunable per-call default beyond
 * the option below — a player with a different number is a player whose controls
 * feel wrong for reasons nobody can articulate.
 */
export const IDLE_HIDE_DELAY_MS = 3000;

export interface IdleVisibilityOptions {
  /** Milliseconds of stillness before hiding. */
  readonly delay?: number;
  /** Whether hiding happens at all. `false` keeps the controls up. */
  readonly enabled?: boolean;
  /**
   * Whether something requires the controls to stay visible regardless — an
   * error message, a loading indicator, an open menu.
   */
  readonly pinned?: boolean;
}

export interface IdleVisibility {
  readonly visible: boolean;
  /**
   * Show the controls and restart the countdown.
   *
   * Stable across renders, so it can be handed to the keyboard hook or to an
   * app's own chrome without causing a resubscription.
   */
  readonly reveal: () => void;
  /** Hide them immediately, as a click on the picture does. */
  readonly conceal: () => void;
  /** Flip, for a click that toggles the chrome. */
  readonly toggle: () => void;
}

/**
 * Track whether a player's chrome should be visible.
 *
 * `container` is the element that receives the interactions — the player's own
 * box, not the bar, so that moving the pointer over the picture keeps the
 * controls up. It must be attached on the first render: the listeners are bound
 * once, in an effect, and a ref that fills in later would never be listened to.
 */
export function useIdleVisibility(
  container: RefObject<HTMLElement | null>,
  options: IdleVisibilityOptions = {},
): IdleVisibility {
  const { delay = IDLE_HIDE_DELAY_MS, enabled = true, pinned = false } = options;

  /**
   * The timer's opinion, and nothing else's.
   *
   * `pinned` and `enabled` are deliberately not copied in here. They are answers
   * for the render that already has them, so an error appearing over a hidden bar
   * brings the bar back with no effect to run and nothing to keep in step. A
   * `visible` boolean that both the timer and the caller's conditions write to is
   * a boolean that has to be reconciled with them, which is how this hook's four
   * cases become special cases again.
   */
  const [hidden, setHidden] = useState(false);
  /** Whether the caller has said the chrome cannot hide: an error, a busy player. */
  const held = pinned || !enabled;
  const visible = held || !hidden;

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerInside = useRef(false);

  // The one transition the timer cannot see for itself. `hidden` may still be set
  // from before the pin — the bar was hidden, the error appeared — and a countdown
  // that started before the error is not a countdown for after it: without this,
  // releasing the player would hide the bar in the same tick it came back, which
  // is the failure the effect below exists to prevent. `held === true` needs
  // nothing here; the line above already draws it.
  //
  // Adjusting state while rendering is React's documented way to do this. The
  // extra pass happens before the commit, so nothing is painted twice and nothing
  // hidden is ever painted at all.
  const [wasHeld, setWasHeld] = useState(held);
  if (held !== wasHeld) {
    setWasHeld(held);
    if (!held) setHidden(false);
  }

  const clear = useCallback(() => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);

  /**
   * Start the countdown, and only the countdown.
   *
   * Split out for the effect below, which re-arms the timer when the conditions
   * change and must not touch state on the way past: the conditions have already
   * decided what is on screen, and the timer only decides when it goes away.
   */
  const arm = useCallback(() => {
    clear();
    if (held) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (pointerInside.current) return;
      if (hasFocusWithin(container)) return;
      setHidden(true);
    }, delay);
  }, [clear, container, delay, held]);

  /** Show the controls and restart the countdown. Stable, so it can be a prop. */
  const reveal = useCallback(() => {
    setHidden(false);
    arm();
  }, [arm]);

  const conceal = useCallback(() => {
    clear();
    setHidden(true);
  }, [clear]);

  // Re-armed when the conditions change: releasing the player restarts the
  // countdown from now rather than from whenever the last pointer move happened,
  // so a menu closed after a long read does not hide the controls in the same
  // tick.
  useEffect(() => {
    arm();
    return clear;
  }, [arm, clear]);

  useEffect(() => {
    const node = container.current;
    if (node === null || !enabled) return;

    const onPointerMove = (): void => reveal();
    const onPointerDown = (): void => reveal();
    const onPointerEnter = (): void => {
      pointerInside.current = true;
      reveal();
    };
    const onPointerLeave = (): void => {
      pointerInside.current = false;
      // Restarted rather than left running: the countdown may have already
      // expired while the pointer was inside and been skipped by the guard
      // above, and without this the controls would stay up until the next
      // unrelated interaction.
      reveal();
    };
    const onFocusIn = (): void => reveal();
    // Focus leaving is not an interaction to hold the controls for, but it does
    // take away the guard's reason to skip hiding, so the clock is restarted
    // and the next tick decides honestly.
    const onFocusOut = (): void => reveal();

    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointerenter", onPointerEnter);
    node.addEventListener("pointerleave", onPointerLeave);
    node.addEventListener("focusin", onFocusIn);
    node.addEventListener("focusout", onFocusOut);
    return () => {
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointerenter", onPointerEnter);
      node.removeEventListener("pointerleave", onPointerLeave);
      node.removeEventListener("focusin", onFocusIn);
      node.removeEventListener("focusout", onFocusOut);
    };
  }, [container, enabled, reveal]);

  const toggle = useCallback(() => {
    if (visible) conceal();
    else reveal();
  }, [visible, conceal, reveal]);

  return { visible, reveal, conceal, toggle };
}

/**
 * Whether focus is inside the container the caller handed in.
 *
 * `contains` against `document.activeElement`, rather than the `:focus-within`
 * selector: this runs inside a timer, where a layout read is cheap and a selector
 * match on a detached element is not possible at all. Reading it at the moment
 * the timer fires is also what makes the guard honest — a flag maintained by
 * `focusin`/`focusout` would be one more piece of state to keep in step, and the
 * document already knows the answer.
 *
 * The ref is taken whole rather than as `container.current`, which is not
 * stylistic: a memoized callback that dereferences a ref it was handed as an
 * argument has a dependency the dependency array cannot express, and React's
 * compiler refuses to preserve the memoization rather than guess.
 */
function hasFocusWithin(container: RefObject<HTMLElement | null>): boolean {
  const element = container.current;
  if (element === null || typeof document === "undefined") return false;
  const focused = document.activeElement;
  return focused !== null && element.contains(focused);
}
