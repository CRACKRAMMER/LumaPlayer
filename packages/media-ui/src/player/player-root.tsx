import { useCallback, useEffect, useRef, type ReactNode } from "react";

import { cn } from "@luma/ui";

import type { Chapter } from "@luma/media-core";
import type { PlayerController } from "@luma/player-core";

import { PlayerControllerProvider } from "../hooks/use-player-controller";
import { useFullscreen } from "../hooks/use-fullscreen";
import { useIdleVisibility } from "../hooks/use-idle-visibility";
import { usePlayerKeyboard } from "../hooks/use-player-keyboard";
import { useTransportState } from "../hooks/use-player-values";
import { PlayerControls, type PlayerControlLabels } from "./player-controls";
import { PlayerViewport, type PlayerViewportLabels } from "./player-viewport";

export interface PlayerControlsRenderContext {
  readonly visible: boolean;
  readonly isFullscreen: boolean;
  readonly pageFullscreen: boolean;
  readonly reveal: () => void;
  readonly conceal: () => void;
  readonly toggle: () => void;
}

export interface PlayerRootProps {
  readonly controller: PlayerController;
  readonly surface?: HTMLElement | null;
  readonly chapters?: readonly Chapter[];
  readonly poster?: string;
  readonly onCapture?: (image: Blob) => void;
  readonly onRetry?: () => void;
  readonly errorAction?: ReactNode;
  /** Suppress the default bottom error banner when the host renders an in-stage recovery overlay. */
  readonly hideDefaultErrorBanner?: boolean;
  /** Show a replay button at the end of a video whose final frame can be lost. */
  readonly showReplay?: boolean;
  readonly showVolume?: boolean;
  readonly shortcuts?: boolean;
  /** Whether playback-specific shortcuts (Space/K/M/arrows) are enabled. Defaults to `shortcuts`. */
  readonly mediaShortcuts?: boolean;
  readonly shortcutTarget?: Document | HTMLElement | null;
  /** Optional custom fullscreen target (e.g. `[data-slot="player-layout"]` to keep subtitles in fullscreen). */
  readonly fullscreenTarget?: () => HTMLElement | null;
  /** Optional externally managed fullscreen active state (used by native `libmpv` window fullscreen). */
  readonly fullscreenActive?: boolean;
  /** Optional override for toggling system fullscreen (used by native `libmpv` window fullscreen). */
  readonly onToggleFullscreen?: () => void;
  /** Whether Page Fullscreen is active (fills the Luma application window). */
  readonly pageFullscreen?: boolean;
  /** Toggle Page Fullscreen (triggered by button, `W` shortcut, or `Escape` when active). */
  readonly onTogglePageFullscreen?: () => void;
  /** Render controls as an auto-hiding floating gradient overlay on the video surface. */
  readonly overlayControls?: boolean;
  /** Enable lightweight click/dblclick & touch tap/double-tap gestures on the video viewport. */
  readonly gestures?: boolean;
  /** Enable scroll-wheel volume adjustment over the stage (5% per notch). */
  readonly wheelVolume?: boolean;
  /** Optional formatter for scroll-wheel volume OSD message. */
  readonly formatVolumeOsd?: (percent: number) => string;
  /** Optional override for desktop single-click on the media surface. */
  readonly onSurfaceClick?: (ctx: PlayerControlsRenderContext) => void;
  /** Optional override for double-click / double-tap on the media surface. */
  readonly onSurfaceDoubleClick?: (ctx: PlayerControlsRenderContext) => void;
  /** Optional callback receiving imperative HUD visibility controls (`reveal`, `conceal`, `toggle`). */
  readonly onHudControlsReady?: (
    controls: Pick<PlayerControlsRenderContext, "reveal" | "conceal" | "toggle">,
  ) => void;
  /** Keep floating controls pinned open (e.g. while a HUD popover or menu is open). */
  readonly holdOpen?: boolean;
  /** External centered OSD message shown briefly over the viewport. */
  readonly osd?: string | null;
  /** Localized labels for viewport status and retry button. */
  readonly viewportLabels?: PlayerViewportLabels;
  /** Localized labels for default PlayerControls. */
  readonly controlLabels?: PlayerControlLabels;
  /** Drawn over the picture: subtitles, a title card, recovery card, a menu. */
  readonly overlay?: ReactNode;
  /** Optional auto-hiding top HUD rendered over the stage (e.g. Page Fullscreen exit bar). */
  readonly topOverlay?: ReactNode | ((ctx: PlayerControlsRenderContext) => ReactNode);
  /** Replaces the default control bar. Accepts either a ReactNode or a render prop receiving visibility state. */
  readonly controls?: ReactNode | ((ctx: PlayerControlsRenderContext) => ReactNode);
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
  errorAction,
  hideDefaultErrorBanner = false,
  showReplay = false,
  showVolume = true,
  shortcuts = true,
  mediaShortcuts,
  shortcutTarget,
  fullscreenTarget,
  fullscreenActive,
  onToggleFullscreen,
  pageFullscreen = false,
  onTogglePageFullscreen,
  overlayControls = false,
  gestures = false,
  wheelVolume = false,
  formatVolumeOsd,
  onSurfaceClick,
  onSurfaceDoubleClick,
  onHudControlsReady,
  holdOpen = false,
  osd,
  viewportLabels,
  controlLabels,
  overlay,
  topOverlay,
  controls,
  label = "Media player",
  className,
}: PlayerRootProps) {
  const container = useRef<HTMLDivElement>(null);
  const { busy, error, playing } = useTransportState(controller);
  const { isFullscreen: domFullscreen, toggle: toggleFullscreen } = useFullscreen(
    controller,
    fullscreenTarget,
  );
  const isFullscreen = fullscreenActive ?? domFullscreen;

  // Pin controls only while loading, on error, or while an interactive HUD popover/menu is open.
  // Paused videos and still images still auto-hide after idle stillness or mouse leave.
  const pinned = holdOpen || busy || error !== undefined;
  const { visible, reveal, conceal, toggle } = useIdleVisibility(container, {
    pinned,
    holdSelector:
      '[data-slot="player-controls"],[data-slot="player-top-overlay"],[data-slot="popover-content"],[data-slot="dropdown-menu-content"],[data-slot="context-menu-content"]',
  });

  useEffect(() => {
    onHudControlsReady?.({ reveal, conceal, toggle });
  }, [onHudControlsReady, reveal, conceal, toggle]);

  // A portrait toolbar lives outside the stage. Entering fullscreen from it
  // can replace the only visible controls with an already-idle overlay.
  // Restart the ordinary idle timer on each playback or fullscreen transition.
  const previous = useRef({ playing, isFullscreen, pageFullscreen });
  useEffect(() => {
    const prev = previous.current;
    previous.current = { playing, isFullscreen, pageFullscreen };
    if (
      prev.playing !== playing ||
      prev.isFullscreen !== isFullscreen ||
      prev.pageFullscreen !== pageFullscreen
    ) {
      reveal();
    }
  }, [playing, isFullscreen, pageFullscreen, reveal]);

  // Global `H` shortcut manually toggles floating HUD visibility (show/hide anytime).
  useEffect(() => {
    if (!overlayControls || !shortcuts || typeof document === "undefined") return;
    const targetNode = shortcutTarget ?? document;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (event.key.toLowerCase() !== "h") return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input,textarea,select,[role="textbox"],[role="slider"],[contenteditable="true"]',
        )
      ) {
        return;
      }
      if (
        document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"],[role="menu"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      toggle();
    };
    targetNode.addEventListener("keydown", onKeyDown as EventListener);
    return () => targetNode.removeEventListener("keydown", onKeyDown as EventListener);
  }, [overlayControls, shortcuts, shortcutTarget, toggle]);

  const handleToggleFullscreen = useCallback(() => {
    if (onToggleFullscreen !== undefined) onToggleFullscreen();
    else toggleFullscreen();
    reveal();
  }, [onToggleFullscreen, toggleFullscreen, reveal]);

  const handleTogglePageFullscreen = useCallback(() => {
    onTogglePageFullscreen?.();
    reveal();
  }, [onTogglePageFullscreen, reveal]);

  // Press Escape to exit native fullscreen or Page Fullscreen when no modal dialog is active.
  useEffect(() => {
    if ((!pageFullscreen && !fullscreenActive) || typeof document === "undefined") {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key !== "Escape") return;
      if (document.fullscreenElement) return;
      if (
        document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"],[role="menu"]',
        )
      ) {
        return;
      }
      if (fullscreenActive && onToggleFullscreen !== undefined) {
        event.preventDefault();
        onToggleFullscreen();
        reveal();
        return;
      }
      if (pageFullscreen && onTogglePageFullscreen !== undefined) {
        event.preventDefault();
        onTogglePageFullscreen();
        reveal();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [fullscreenActive, onToggleFullscreen, pageFullscreen, onTogglePageFullscreen, reveal]);

  usePlayerKeyboard({
    controller,
    target: shortcutTarget,
    enabled: shortcuts && (mediaShortcuts ?? shortcuts),
    isFullscreen,
    onToggleFullscreen:
      onToggleFullscreen !== undefined || fullscreenTarget !== undefined
        ? handleToggleFullscreen
        : undefined,
    onTogglePageFullscreen:
      onTogglePageFullscreen !== undefined ? handleTogglePageFullscreen : undefined,
    onCommand: reveal,
  });

  const renderContext: PlayerControlsRenderContext = {
    visible,
    isFullscreen,
    pageFullscreen,
    reveal,
    conceal,
    toggle,
  };

  const renderedTopOverlay =
    typeof topOverlay === "function" ? topOverlay(renderContext) : topOverlay;

  const renderedControls =
    typeof controls === "function"
      ? controls(renderContext)
      : (controls ?? (
          <PlayerControls
            visible={visible}
            overlay={overlayControls || isFullscreen || pageFullscreen}
            chapters={chapters}
            showVolume={showVolume}
            pageFullscreen={pageFullscreen}
            onTogglePageFullscreen={
              onTogglePageFullscreen !== undefined ? handleTogglePageFullscreen : undefined
            }
            onCapture={onCapture}
            fullscreenTarget={fullscreenTarget}
            labels={controlLabels}
          />
        ));

  return (
    <PlayerControllerProvider controller={controller}>
      <div
        ref={container}
        data-slot="player-root"
        data-fullscreen={isFullscreen ? "true" : "false"}
        data-page-fullscreen={pageFullscreen ? "true" : "false"}
        data-idle={!visible && !pinned ? "true" : "false"}
        role="region"
        aria-label={label}
        className={cn("relative isolate flex min-h-0 flex-col overflow-hidden bg-black", className)}
      >
        {renderedTopOverlay}

        <PlayerViewport
          surface={surface}
          poster={poster}
          onRetry={onRetry}
          errorAction={errorAction}
          hideDefaultErrorBanner={hideDefaultErrorBanner}
          showReplay={showReplay}
          gestures={gestures}
          wheelVolume={wheelVolume}
          {...(formatVolumeOsd === undefined ? {} : { formatVolumeOsd })}
          onToggleControls={toggle}
          onToggleFullscreen={handleToggleFullscreen}
          {...(onSurfaceClick === undefined
            ? {}
            : { onSurfaceClick: () => onSurfaceClick(renderContext) })}
          {...(onSurfaceDoubleClick === undefined
            ? {}
            : { onSurfaceDoubleClick: () => onSurfaceDoubleClick(renderContext) })}
          osd={osd}
          landmark={false}
          labels={viewportLabels}
        >
          {overlay}
        </PlayerViewport>

        {renderedControls}
      </div>
    </PlayerControllerProvider>
  );
}
