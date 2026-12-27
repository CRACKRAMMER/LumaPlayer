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
  /**
   * Optional sub-element (typically the controls overlay container) whose
   * hover and focus hold the controls visible, while resting motionless over
   * the video surface still allows auto-hiding. Defaults to `container`.
   */
  readonly holdTarget?: RefObject<HTMLElement | null>;
  /**
   * Optional CSS selector inside `container` whose matching element holds
   * controls visible on hover/focus (e.g. `[data-slot="player-controls"]`),
   * avoiding passing refs through render props.
   */
  readonly holdSelector?: string;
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
  const {
    delay = IDLE_HIDE_DELAY_MS,
    enabled = true,
    pinned = false,
    holdTarget,
    holdSelector,
  } = options;
  const watchTarget = holdTarget ?? container;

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
  /**
   * Whether the latest focus inside the player came from a pointer click rather
   * than keyboard navigation. Pointer clicks on toolbar buttons or closing a
   * popover must NOT permanently trap the floating HUD open, while Tab / arrow
   * keyboard focus still holds controls visible for accessibility.
   */
  const focusFromPointer = useRef(false);
  /** Timestamp of explicit manual `conceal()` to absorb tiny mouse release jitter. */
  const concealedAt = useRef(0);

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
      if (!focusFromPointer.current && hasFocusWithin(watchTarget, holdSelector)) return;
      if (hasActiveDragWithin(container)) return;
      setHidden(true);
    }, delay);
  }, [clear, container, watchTarget, holdSelector, delay, held]);

  /** Show the controls and restart the countdown. Stable, so it can be a prop. */
  const reveal = useCallback(() => {
    concealedAt.current = 0;
    setHidden(false);
    arm();
  }, [arm]);

  const conceal = useCallback(() => {
    clear();
    concealedAt.current = Date.now();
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
    const matchedHoldNodes =
      holdSelector !== undefined
        ? Array.from(node.querySelectorAll<HTMLElement>(holdSelector))
        : [];
    const holdNodes =
      matchedHoldNodes.length > 0 ? matchedHoldNodes : [watchTarget.current ?? node];

    const onPointerMove = (event: PointerEvent): void => {
      // Touch taps are handled explicitly so dragging/tapping does not fight toggle.
      if (event.pointerType === "touch") return;
      if (concealedAt.current > 0 && Date.now() - concealedAt.current < 250) return;
      if (holdSelector !== undefined) {
        pointerInside.current =
          event.target instanceof Element && event.target.closest(holdSelector) !== null;
      }
      reveal();
    };
    const onPointerOver = (event: PointerEvent): void => {
      if (event.pointerType === "touch" || holdSelector === undefined) return;
      if (concealedAt.current > 0 && Date.now() - concealedAt.current < 250) return;
      if (event.target instanceof Element && event.target.closest(holdSelector) !== null) {
        pointerInside.current = true;
        reveal();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      focusFromPointer.current = true;
      if (event.pointerType === "touch") return;
      if (holdSelector !== undefined) {
        pointerInside.current =
          event.target instanceof Element && event.target.closest(holdSelector) !== null;
      }
      reveal();
    };
    const onKeyDown = (): void => {
      focusFromPointer.current = false;
    };
    const onPointerEnter = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      if (concealedAt.current > 0 && Date.now() - concealedAt.current < 250) return;
      pointerInside.current = true;
      reveal();
    };
    const onPointerLeave = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      pointerInside.current = false;
      arm();
    };
    const onContainerLeave = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      pointerInside.current = false;
      if (
        !held &&
        !hasActiveDragWithin(container) &&
        (focusFromPointer.current || !hasFocusWithin(watchTarget, holdSelector))
      ) {
        clear();
        setHidden(true);
        return;
      }
      arm();
    };
    const onFocusIn = (): void => {
      if (!focusFromPointer.current) {
        reveal();
      } else {
        arm();
      }
    };
    const onFocusOut = (): void => {
      if (!focusFromPointer.current) {
        reveal();
      } else {
        arm();
      }
    };

    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("pointerover", onPointerOver);
    node.addEventListener("pointerdown", onPointerDown, true);
    node.addEventListener("keydown", onKeyDown, true);
    node.addEventListener("pointerleave", onContainerLeave);
    for (const holdNode of holdNodes) {
      holdNode.addEventListener("pointerenter", onPointerEnter);
      holdNode.addEventListener("pointerleave", onPointerLeave);
    }
    node.addEventListener("focusin", onFocusIn);
    node.addEventListener("focusout", onFocusOut);
    return () => {
      pointerInside.current = false;
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerover", onPointerOver);
      node.removeEventListener("pointerdown", onPointerDown, true);
      node.removeEventListener("keydown", onKeyDown, true);
      node.removeEventListener("pointerleave", onContainerLeave);
      for (const holdNode of holdNodes) {
        holdNode.removeEventListener("pointerenter", onPointerEnter);
        holdNode.removeEventListener("pointerleave", onPointerLeave);
      }
      node.removeEventListener("focusin", onFocusIn);
      node.removeEventListener("focusout", onFocusOut);
    };
  }, [arm, clear, container, watchTarget, holdSelector, enabled, held, reveal]);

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
function hasFocusWithin(
  container: RefObject<HTMLElement | null>,
  holdSelector?: string,
): boolean {
  const element = container.current;
  if (element === null || typeof document === "undefined") return false;
  const focused = document.activeElement;
  if (focused === null) return false;
  if (holdSelector !== undefined) {
    const holds = Array.from(element.querySelectorAll<HTMLElement>(holdSelector));
    return holds.some((hold) => hold.contains(focused));
  }
  return element.contains(focused);
}

/**
 * Whether an interactive timeline scrub or drag gesture is active inside the
 * player root. Keeps floating controls from auto-hiding (and becoming `inert`)
 * if the pointer drifts outside the bottom bar while scrubbing for >3 seconds.
 */
function hasActiveDragWithin(container: RefObject<HTMLElement | null>): boolean {
  const element = container.current;
  if (element === null) return false;
  return element.querySelector('[data-scrub="preview"],[data-dragging="true"]') !== null;
}
