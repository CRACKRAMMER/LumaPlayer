/**
 * The player, assembled.
 *
 * One controller in, one region out: the picture, a control bar, the keyboard
 * shortcuts, and the auto-hiding that ties them together. Everything below this
 * component reads the player through context, so an app wires the controller
 * once — here — and never passes it down again.
 *
 * ## What this component owns, and what it deliberately does not
 *
 * Owns the container element, because two things need to be true of it: the
 * keyboard shortcuts listen on the document but the *idle* behaviour watches the
 * whole player box, since moving the pointer over the picture has to bring the
 * bar back; and the bar has to be a sibling of the picture rather than a child of
 * it, so that an overlay meant for the video does not end up underneath a row of
 * buttons.
 *
 * Does not own the media element. The engine creates it — see
 * `player-viewport.tsx` — and the app hands it in through `surface`. That is the
 * one thing this component cannot do for itself, because the engine is
 * constructed by the app: a player that built one would be a player that decided
 * which platform it runs on.
 *
 * ## The three props that replace a subtree
 *
 * `overlay` goes inside the picture's area — subtitles, a title card, a menu.
 * `controls` replaces the control bar entirely, for a layout that wants the
 * transport somewhere else. Both are slots rather than configuration, because
 * the alternative is a prop for every arrangement of a player that an app might
 * want, and the second one is always the one nobody anticipated.
 */

import { useRef, type ReactNode } from "react";

import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";
import type { PlayerController } from "@luma/player-core";

import { PlayerControllerProvider } from "../hooks/use-player-controller";
import { useFullscreen } from "../hooks/use-fullscreen";
import { useIdleVisibility } from "../hooks/use-idle-visibility";
import { usePlayerKeyboard } from "../hooks/use-player-keyboard";
import { useTransportState } from "../hooks/use-player-values";
import { PlayerControls } from "./player-controls";
import { PlayerViewport } from "./player-viewport";

export interface PlayerRootProps {
  /** The controller the app built. The whole UI talks to this and nothing else. */
  readonly controller: PlayerController;
  /**
   * The media element the engine created, moved into the picture's box.
   *
   * `null` until the app has built its engine is expected, and is why this is
   * not a required `HTMLElement`: an app that constructs the engine in an effect
   * renders one frame without one.
   */
  readonly surface?: HTMLElement | null;
  /** Chapter starts, for the timeline's ticks. */
  readonly chapters?: readonly Chapter[];
  /** Shown behind the picture until something plays. */
  readonly poster?: string;
  /** Save a captured frame; the screenshot button appears when this is given. */
  readonly onCapture?: (image: Blob) => void;
  /** Recover from a failed source. The panel's retry button appears when given. */
  readonly onRetry?: () => void;
  /** Show the volume slider. Off for a bar with no room for it. */
  readonly showVolume?: boolean;
  /**
   * Give the player the keyboard. Defaults to `true`, and the guards in
   * `src/lib/keyboard.ts` are what make that safe on a page with a text field:
   * a modifier, a text entry, or a focused control that handles its own keys all
   * make the player decline the event untouched.
   *
   * Set it to `false` for a page that already owns Space and the arrow keys, and
   * scope it with `shortcutTarget` when the player is one panel among several.
   */
  readonly shortcuts?: boolean;
  /** Where the shortcuts listen. Defaults to the document. */
  readonly shortcutTarget?: Document | HTMLElement | null;
  /** Drawn over the picture: subtitles, a title card, a menu. */
  readonly overlay?: ReactNode;
  /** Replaces the default control bar. */
  readonly controls?: ReactNode;
  /** The accessible name for the player region. */
  readonly label?: string;
  readonly className?: string;
}

export function PlayerRoot({
  controller,
  surface,
  chapters,
  poster,
  onCapture,
  onRetry,
  showVolume = true,
  shortcuts = true,
  shortcutTarget,
  overlay,
  controls,
  label = "Media player",
  className,
}: PlayerRootProps) {
  const container = useRef<HTMLDivElement>(null);
  const { busy, error } = useTransportState(controller);
  const { isFullscreen } = useFullscreen(controller);

  // A player that is loading or that has failed has something to say, and it
  // must not fade out mid-sentence. Everything else hides on stillness.
  const pinned = busy || error !== undefined;
  const { visible, reveal } = useIdleVisibility(container, { pinned });

  usePlayerKeyboard({
    controller,
    target: shortcutTarget,
    enabled: shortcuts,
    isFullscreen,
    // A key that ran a command is a user at the keyboard; whatever they were
    // looking at when they pressed it should be on screen.
    onCommand: reveal,
  });

  return (
    <PlayerControllerProvider controller={controller}>
      <div
        ref={container}
        data-slot="player-root"
        role="region"
        aria-label={label}
        className={cn(
          // `isolate` keeps the player's stacking context to itself: an app that
          // has a dialog open above it must not have the player's overlays
          // competing with it, and a player inside a dialog is a normal thing to
          // want.
          "relative isolate flex min-h-0 flex-col overflow-hidden bg-black",
          className,
        )}
      >
        {/*
          No `label` is passed down. The viewport is a landmark of its own, and
          giving it this component's name would put two identically named
          regions around each other — a screen reader's landmark list would show
          "Media player" twice with no way to tell which is which. It keeps its
          own name ("Video player" by default, or whatever a caller of the
          viewport asked for).
        */}
        <PlayerViewport surface={surface} poster={poster} onRetry={onRetry}>
          {overlay}
        </PlayerViewport>

        {controls ?? (
          <PlayerControls
            visible={visible}
            chapters={chapters}
            showVolume={showVolume}
            onCapture={onCapture}
          />
        )}
      </div>
    </PlayerControllerProvider>
  );
}
