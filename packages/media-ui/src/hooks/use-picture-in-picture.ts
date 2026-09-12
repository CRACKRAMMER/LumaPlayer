/**
 * Whether the picture is in a picture window, and how to flip it.
 *
 * The same shape as `use-fullscreen`, and for the same reason: the browser owns
 * the fact, the engine owns the command, and the UI has to know which way to
 * flip. The details differ in two ways that matter:
 *
 *  - The events are `enterpictureinpicture` and `leavepictureinpicture`, and
 *    they are dispatched *at the media element*, which the UI never sees. They
 *    are therefore listened for in the capture phase on the document, where an
 *    event aimed at a descendant still passes through.
 *  - A picture-in-picture window can be closed by the user, by the platform, or
 *    by the page it was opened from — so the state has to be read from
 *    `document.pictureInPictureElement` rather than remembered from whatever was
 *    asked for. Same lesson as fullscreen, same conclusion.
 */

import { useCallback, useEffect, useState } from "react";

import type { PlayerController } from "@luma/player-core";

import { invoke } from "../lib/invoke";

export interface PictureInPictureController {
  readonly isPictureInPicture: boolean;
  toggle(): void;
}

/**
 * Whether a picture-in-picture window is open.
 *
 * The `undefined` case is the one that matters: a document without the
 * Picture-in-Picture API has no `pictureInPictureElement` property, so it reads
 * `undefined`, and `undefined !== null` is `true` — which would have this hook
 * report a window that does not exist, draw the exit icon, and ask the engine to
 * leave a picture-in-picture that was never entered. See `use-fullscreen`.
 */
function readIsPictureInPicture(): boolean {
  if (typeof document === "undefined") return false;
  const element: Element | null | undefined = document.pictureInPictureElement;
  return element !== null && element !== undefined;
}

/**
 * Track the browser's picture-in-picture state for a controller.
 *
 * `toggle` asks the controller rather than checking the current state first:
 * the engine's `enterPictureInPicture` reports its own refusal, and a UI that
 * pre-empted it would be a second opinion about what the platform supports.
 * Leaving is the only branch that needs to know where it is going *from*, and
 * that is read from the DOM at the moment of the call.
 */
export function usePictureInPicture(controller: PlayerController): PictureInPictureController {
  const [isPictureInPicture, setIsPictureInPicture] = useState(readIsPictureInPicture);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onChange = (): void => setIsPictureInPicture(readIsPictureInPicture());
    // Capture phase: the events are dispatched at the media element, and the
    // element is not an ancestor of the document.
    document.addEventListener("enterpictureinpicture", onChange, true);
    document.addEventListener("leavepictureinpicture", onChange, true);
    return () => {
      document.removeEventListener("enterpictureinpicture", onChange, true);
      document.removeEventListener("leavepictureinpicture", onChange, true);
    };
  }, []);

  const toggle = useCallback(() => {
    if (readIsPictureInPicture()) {
      invoke(() => controller.exitPictureInPicture(), "exit-picture-in-picture");
      return;
    }
    invoke(() => controller.enterPictureInPicture(), "enter-picture-in-picture");
  }, [controller]);

  return { isPictureInPicture, toggle };
}
