/**
 * Whether the player is fullscreen, and how to flip it.
 *
 * The controller has `enterFullscreen`, `exitFullscreen` and
 * `toggleFullscreen(isFullscreen)`, and the last one is the interesting one: it
 * takes the *current* state and flips it, so the caller has to know the current
 * state to call it at all. That is not an oversight in the controller — it is
 * the controller being honest about where the fact lives.
 *
 * Fullscreen is a property of the browser's viewport, not of playback. The user
 * can leave it with Escape, the OS can take the window out of it, and a
 * fullscreen request can be silently denied for reasons ranging from a
 * cross-origin iframe to a permission. An engine that tracked it would be
 * tracking something it does not own and would be wrong within seconds. So the
 * single source of truth is `document.fullscreenElement`, and this hook is where
 * that is read and subscribed to.
 *
 * The engine's fullscreen target is the element the *engine* created — it calls
 * `element.requestFullscreen()` on its own media element — so asking the
 * document rather than the DOM node is not just convenient, it is the only
 * check that works when the UI never sees the element at all.
 */

import { useCallback, useEffect, useState } from "react";

import type { PlayerController } from "@luma/player-core";

import { invoke } from "../lib/invoke";

export interface FullscreenController {
  /** Whether anything is fullscreen right now, as the browser reports it. */
  readonly isFullscreen: boolean;
  /**
   * Flip it.
   *
   * Reads the DOM at the moment of the call rather than trusting the state this
   * hook renders from: a click and a render are different moments, and a stale
   * value here is a button that exits fullscreen when it was meant to enter it.
   */
  toggle(): void;
}

/**
 * Whether the document currently has something fullscreen.
 *
 * Both the `null` and the `undefined` are checked, and the second is not
 * defensive padding: a document that does not implement the Fullscreen API has
 * no `fullscreenElement` property at all, so the property reads `undefined` —
 * and `undefined !== null` is `true`. A hook that asked only the `null` question
 * would report a player that has never been fullscreen as being in it, draw the
 * exit icon, and send the next press to `exitFullscreen`. jsdom is such a
 * document, which is how this was found.
 */
function readIsFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  const element: Element | null | undefined = document.fullscreenElement;
  return element !== null && element !== undefined;
}

/**
 * Track the browser's fullscreen state for a controller.
 *
 * The initial value is read during the first render, so a player mounted into an
 * already-fullscreen document draws the correct icon on its first frame rather
 * than flickering from "enter" to "exit".
 */
export function useFullscreen(
  controller: PlayerController,
  getTarget?: () => HTMLElement | null,
): FullscreenController {
  const [isFullscreen, setIsFullscreen] = useState(readIsFullscreen);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onChange = (): void => setIsFullscreen(readIsFullscreen());
    document.addEventListener("fullscreenchange", onChange);
    // `fullscreenchange` is fired on the document for both entering and leaving,
    // including the leaves this component never asked for — Escape, a system
    // gesture, another element on the page taking over.
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggle = useCallback(() => {
    const active = readIsFullscreen();
    if (getTarget !== undefined) {
      if (active) {
        if (typeof document !== "undefined" && typeof document.exitFullscreen === "function") {
          invoke(() => document.exitFullscreen(), "toggle-fullscreen");
          return;
        }
      } else {
        const target = getTarget();
        if (target !== null && typeof target.requestFullscreen === "function") {
          invoke(() => target.requestFullscreen(), "toggle-fullscreen");
          return;
        }
      }
    }
    invoke(() => controller.toggleFullscreen(active), "toggle-fullscreen");
  }, [controller, getTarget]);

  return { isFullscreen, toggle };
}
