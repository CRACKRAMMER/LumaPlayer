/**
 * The keyboard, attached.
 *
 * `src/lib/keyboard.ts` holds the shortcut table as a pure function; this is the
 * part that cannot be pure — reading the DOM to find out whether the key was
 * aimed at the player or at a text field, and running the answer against a
 * controller.
 *
 * ## Where the listener goes, and why
 *
 * On `document`, by default. A player that only listened on its own root would
 * require the user to click the picture before Space worked, which is not how
 * any player behaves; and the root is often not focusable at all once the video
 * element has been given the focus by a click on it — the key events then go to
 * the element, and an element-level listener that is not an ancestor of it never
 * hears them.
 *
 * The cost of listening on `document` is that the player has opinions about keys
 * pressed anywhere on the page, and that is exactly what the guards in
 * `resolvePlayerCommand` are for: a modifier, a text field, or a focused control
 * that handles its own keys all make the resolver return `undefined`, and an
 * `undefined` command means the event is not touched at all. Nothing is
 * swallowed, nothing is prevented, and the page keeps its own Space.
 *
 * The `target` option exists for the callers that cannot accept that — an app
 * that embeds a player in a page with its own shortcut layer can scope the
 * listener to the player's element, at the cost of requiring focus.
 */

import { useEffect } from "react";

import { clampVolume, type PlayerController } from "@luma/player-core";

import { invoke } from "../lib/invoke";
import {
  allowsKeyRepeat,
  isTextEntry,
  ownsKeyHandling,
  resolvePlayerCommand,
  type PlayerCommand,
} from "../lib/keyboard";

export interface PlayerKeyboardOptions {
  readonly controller: PlayerController;
  /**
   * Where to listen. Defaults to `document`, and `undefined` in a document-less
   * environment — where the hook does nothing rather than throwing, so a
   * server-rendered tree that includes a player still renders.
   */
  readonly target?: Document | HTMLElement | null;
  /** Whether the shortcuts are live. Defaults to `true`. */
  readonly enabled?: boolean;
  /**
   * Whether the player is currently fullscreen, so that F knows which way to
   * flip. Fullscreen is a fact about the browser's viewport that the controller
   * deliberately does not track — see `use-fullscreen`.
   */
  readonly isFullscreen?: boolean;
  /**
   * Optional custom fullscreen toggle handler so hosts can fullscreen a
   * wrapper container (preserving subtitle overlays and controls) instead of
   * only the raw media element.
   */
  readonly onToggleFullscreen?: () => void;
  /** Optional page-fullscreen toggle handler (triggered by `W`). */
  readonly onTogglePageFullscreen?: () => void;
  /**
   * Called after a key ran a command.
   */
  readonly onCommand?: (command: PlayerCommand) => void;
}

/**
 * Listen for the player's shortcuts and run them against the controller.
 *
 * Returns nothing: every command is a request, and the player's answer arrives
 * through the state machine like any other.
 */
export function usePlayerKeyboard(options: PlayerKeyboardOptions): void {
  const {
    controller,
    target,
    enabled = true,
    isFullscreen = false,
    onToggleFullscreen,
    onTogglePageFullscreen,
    onCommand,
  } = options;

  useEffect(() => {
    if (!enabled) return;
    const node = target ?? (typeof document === "undefined" ? null : document);
    if (node === null) return;

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"],[role="menu"]',
        )
      )
        return;
      const focused = typeof document === "undefined" ? null : document.activeElement;
      const command = resolvePlayerCommand({
        key: event.key,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        textEntry: isTextEntry(event.target instanceof Element ? event.target : null),
        // Key-aware check: buttons still own Space/Enter, but clicking a
        // toolbar button no longer disables K/M/F/Arrow shortcuts.
        ownsKeys: ownsKeyHandling(focused, event.key),
      });
      if (command === undefined) return;
      if (command.kind === "toggle-page-fullscreen" && onTogglePageFullscreen === undefined) return;

      // Holding a key is a legitimate gesture for seeking and for volume, and a
      // malfunction for everything else — see `allowsKeyRepeat`.
      if (event.repeat && !allowsKeyRepeat(command)) return;

      // From here the key belongs to the player, so the page's own use of it —
      // Space scrolling, the arrows scrolling — is suppressed. This happens
      // before the command runs rather than after, because a command that
      // rejects must still not have scrolled the page on its way out.
      event.preventDefault();
      runCommand(command, controller, isFullscreen, onToggleFullscreen, onTogglePageFullscreen);
      onCommand?.(command);
    };

    node.addEventListener("keydown", onKeyDown as EventListener);
    return () => node.removeEventListener("keydown", onKeyDown as EventListener);
  }, [
    controller,
    target,
    enabled,
    isFullscreen,
    onToggleFullscreen,
    onTogglePageFullscreen,
    onCommand,
  ]);
}

/**
 * Run one resolved command.
 *
 * Every branch goes through `invoke`, so a refusal is reported rather than
 * becoming an unhandled rejection in a keyboard handler, where there is nowhere
 * to return it to.
 */
function runCommand(
  command: PlayerCommand,
  controller: PlayerController,
  isFullscreen: boolean,
  onToggleFullscreen?: () => void,
  onTogglePageFullscreen?: () => void,
): void {
  switch (command.kind) {
    case "toggle-play":
      invoke(() => controller.togglePlay(), "toggle-play");
      return;

    case "seek-by":
      invoke(() => controller.seekBy(command.seconds), "seek-by");
      return;

    case "volume-by": {
      const { volume, muted } = controller.getSnapshot();
      // Pressing volume-up on a muted player is a request to hear something, in
      // every player that has ever existed. The controller remembers the volume
      // from before the mute, so unmuting restores it and then the step applies.
      if (muted) invoke(() => controller.setMuted(false), "unmute");
      invoke(() => controller.setVolume(clampVolume(volume + command.delta)), "volume-by");
      return;
    }

    case "toggle-mute":
      invoke(() => controller.toggleMute(), "toggle-mute");
      return;

    case "toggle-page-fullscreen":
      onTogglePageFullscreen?.();
      return;

    case "toggle-fullscreen":
      if (onToggleFullscreen !== undefined) {
        onToggleFullscreen();
        return;
      }
      invoke(() => controller.toggleFullscreen(isFullscreen), "toggle-fullscreen");
      return;

    case "step-frames": {
      // Asked before it is attempted, unlike the other commands. A refusal here
      // is not an error the user needs to see — it is a key that means nothing
      // for this media, on a control that the UI does not offer either — and
      // `stepFrames` reports it by throwing, which would fill the log with a
      // warning every time someone typed a full stop.
      if (!controller.canStepFrames()) return;
      invoke(() => controller.stepFrames(command.frames), "step-frames");
      return;
    }
  }
}
