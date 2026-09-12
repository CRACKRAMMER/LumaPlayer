/**
 * The picture, and whatever is drawn on top of it.
 *
 * ## Why this component takes an element instead of rendering one
 *
 * The engine creates the media element — `WebPlaybackEngine` either builds one
 * or is handed one — because the engine is the only thing that can attach the
 * listeners and the streaming library to it, and because an engine over a
 * WebView's own player has no `<video>` at all. The app therefore holds the
 * element and has to mount it somewhere; `surface` is where it hands it over.
 *
 * The alternative, a viewport that rendered `<video>` itself and let the engine
 * find it, would make the component the owner of something the engine owns, and
 * would break the moment the engine was not an element at all.
 *
 * Nothing here mutates the element. It is appended to a host and the *host*
 * styles it, through a descendant selector, so a caller's element keeps the
 * classes it arrived with and the player's layout does not depend on having been
 * allowed to edit someone else's DOM node.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { Button, cn } from "@luma/ui";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerStatus, useTransportState } from "../hooks/use-player-values";
import { Spinner } from "./buttons";

export interface PlayerViewportProps {
  /**
   * The media element the app built, moved into the player's box.
   *
   * `null` while it does not exist yet is a legitimate value — an app that
   * builds its engine in an effect has one on the second render — so this is
   * not an error case, and the viewport renders its overlays either way.
   */
  readonly surface?: HTMLElement | null;
  /** Overlays: subtitles, a title card, a chapter name, a menu. */
  readonly children?: ReactNode;
  /** Shown behind the picture until something is playing. */
  readonly poster?: string;
  /**
   * Retry the failed source.
   *
   * The controller has no `retry`: recovering from a failure means loading the
   * source again, and only the app knows which source that was — a stored
   * preference, a queue entry, a file the user picked. So the button is drawn
   * here and the decision is the caller's, and with no `onRetry` the panel shows
   * the message alone rather than a button that cannot work.
   */
  readonly onRetry?: () => void;
  /** The accessible name for the player region. */
  readonly label?: string;
  readonly className?: string;
}

export function PlayerViewport({
  surface,
  children,
  poster,
  onRetry,
  label = "Video player",
  className,
}: PlayerViewportProps) {
  const controller = usePlayerController();
  const status = usePlayerStatus(controller);
  const { busy, error, retryable } = useTransportState(controller);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = host.current;
    if (node === null || surface === undefined || surface === null) return;
    node.appendChild(surface);
    // Only undone if it is still ours: an app that moved the element elsewhere
    // between renders must not have it yanked out from under it by this
    // component's cleanup.
    return () => {
      if (surface.parentNode === node) node.removeChild(surface);
    };
  }, [surface]);

  return (
    <div
      data-slot="player-viewport"
      data-status={status}
      role="region"
      aria-label={label}
      aria-busy={busy || undefined}
      className={cn(
        "relative isolate flex min-h-0 flex-1 items-center justify-center overflow-hidden",
        "bg-black text-(--player-control-foreground)",
        className,
      )}
      style={
        poster !== undefined && status === "idle"
          ? { backgroundImage: `url(${poster})`, backgroundSize: "contain", backgroundPosition: "center", backgroundRepeat: "no-repeat" }
          : undefined
      }
    >
      {/*
        The host the element is moved into, and the only thing that styles it.
        `size-full` plus `object-contain` is what a media element needs to fill a
        box without distorting: a 4:3 file inside a 16:9 player letterboxes, as
        it must, and neither the component nor the caller has to know the file's
        aspect ratio to make that happen.
      */}
      <div
        ref={host}
        data-slot="player-surface"
        className="size-full [&>audio]:w-full [&>video]:size-full [&>video]:object-contain"
      />

      {children === undefined ? null : (
        <div data-slot="player-overlay" className="absolute inset-0">
          {children}
        </div>
      )}

      {busy ? (
        <div
          data-slot="player-busy"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <Spinner className="size-10 border-(--player-control-foreground)" />
          {/*
            Announced, not just drawn. A spinner is invisible to a screen reader,
            and "loading" is the one piece of information the picture cannot
            convey while it is blank.
          */}
          <span role="status" className="sr-only">
            Loading
          </span>
        </div>
      ) : null}

      {error === undefined ? null : (
        <div
          data-slot="player-error"
          role="alert"
          className="absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-3 bg-(--player-control-background) px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1">{error.message}</span>
          {onRetry !== undefined && retryable ? (
            <Button type="button" size="sm" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
