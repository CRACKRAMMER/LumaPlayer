import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { Button, cn } from "@luma/ui";

import { usePlayerController } from "../hooks/use-player-controller";
import { usePlayerStatus, useTransportState } from "../hooks/use-player-values";
import { PlayIcon } from "../lib/icons";
import { invoke } from "../lib/invoke";
import { Spinner } from "./buttons";

type ContainerWithMoveBefore = HTMLElement & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

function attachSurface(host: HTMLElement, surface: HTMLElement): void {
  if (surface.parentNode === host) return;
  const target = host as ContainerWithMoveBefore;
  if (
    typeof target.moveBefore === "function" &&
    host.isConnected &&
    surface.isConnected &&
    surface.ownerDocument === host.ownerDocument
  ) {
    try {
      target.moveBefore(surface, null);
      return;
    } catch {
      // Fall through to appendChild when atomic reparenting is unavailable.
    }
  }
  host.appendChild(surface);
}

export interface PlayerViewportLabels {
  readonly loading?: string;
  readonly retry?: string;
  readonly replay?: string;
}

export interface PlayerViewportProps {
  readonly surface?: HTMLElement | null;
  /** Overlays: subtitles, a title card, a menu. */
  readonly children?: ReactNode;
  /** Shown behind the picture until something is playing. */
  readonly poster?: string;
  /** Recover from a failed source. */
  readonly onRetry?: () => void;
  /** Extra actionable button rendered inside the error banner (e.g. Grant folder access). */
  readonly errorAction?: ReactNode;
  /** Suppress the default bottom error banner when the host renders a richer in-stage recovery card. */
  readonly hideDefaultErrorBanner?: boolean;
  /** Offer a restart action when an engine releases the frame at end of media. */
  readonly showReplay?: boolean;
  /** Enable mis-tap-safe desktop click/dblclick and mobile tap/double-tap seek gestures. */
  readonly gestures?: boolean;
  /** Enable scroll-wheel volume adjustment on the video stage (5% per notch). */
  readonly wheelVolume?: boolean;
  /** Optional formatter for scroll-wheel volume OSD text. */
  readonly formatVolumeOsd?: (percent: number) => string;
  /** Invoked on mobile single-tap to toggle controls overlay visibility. */
  readonly onToggleControls?: () => void;
  /** Invoked on desktop double-click to toggle fullscreen. */
  readonly onToggleFullscreen?: () => void;
  /** Optional override for desktop single-click on the viewport (e.g. toggle HUD in image mode). */
  readonly onSurfaceClick?: () => void;
  /** Optional override for double-click / double-tap on the viewport (e.g. toggle image zoom). */
  readonly onSurfaceDoubleClick?: () => void;
  /** Optional external centered OSD message (e.g. speed/volume/subtitle feedback). */
  readonly osd?: string | null;
  /** Whether to expose `role="region"` on the viewport. Defaults to true for standalone usage. */
  readonly landmark?: boolean;
  /** Localized strings for loading/retry announcements. */
  readonly labels?: PlayerViewportLabels;
  /** The accessible name for the player region. */
  readonly label?: string;
  readonly className?: string;
}

const DOUBLE_TAP_WINDOW_MS = 350;
const CLICK_DISAMBIGUATION_MS = 200;
const DOUBLE_TAP_SEEK_SECONDS = 10;
const MAX_TAP_MOVEMENT_PX = 8;
const OSD_DURATION_MS = 800;

const INTERACTIVE_OVERLAY_SELECTOR =
  "button, a, input, select, [role='slider'], [role='dialog'], [role='menu'], [data-slot='popover-content'], [data-slot='dropdown-menu-content'], [data-slot='player-controls'], [data-slot='player-top-overlay'], [data-slot='player-error'], [data-slot='playback-recovery']";

function isInteractiveOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_OVERLAY_SELECTOR) !== null;
}

interface PointerOrigin {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly pointerType: string;
}

export function PlayerViewport({
  surface,
  children,
  poster,
  onRetry,
  errorAction,
  hideDefaultErrorBanner = false,
  showReplay = false,
  gestures = false,
  wheelVolume = false,
  formatVolumeOsd,
  onToggleControls,
  onToggleFullscreen,
  onSurfaceClick,
  onSurfaceDoubleClick,
  osd,
  landmark = true,
  labels,
  label = "Video player",
  className,
}: PlayerViewportProps) {
  const controller = usePlayerController();
  const status = usePlayerStatus(controller);
  const { busy, error, retryable } = useTransportState(controller);
  const viewportRef = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const formatVolumeOsdRef = useRef(formatVolumeOsd);
  useEffect(() => {
    formatVolumeOsdRef.current = formatVolumeOsd;
  });

  const [gestureOsd, setGestureOsd] = useState<string | null>(null);
  const osdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const singleTapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastTouchTap = useRef<{ time: number; zone: "left" | "center" | "right" } | null>(null);
  const lastMouseClick = useRef<number>(0);
  const pointerDown = useRef<PointerOrigin | null>(null);

  useLayoutEffect(() => {
    const node = host.current;
    if (node === null || surface === undefined || surface === null) return;
    attachSurface(node, surface);
    return () => {
      if (surface.parentNode === node) node.removeChild(surface);
    };
  }, [surface]);

  useEffect(() => {
    const cancelPendingTap = (): void => {
      if (singleTapTimer.current !== undefined) {
        clearTimeout(singleTapTimer.current);
        singleTapTimer.current = undefined;
      }
      lastMouseClick.current = 0;
    };
    const offPlay = controller.on("play", cancelPendingTap);
    const offPause = controller.on("pause", cancelPendingTap);
    return () => {
      offPlay();
      offPause();
      cancelPendingTap();
      if (osdTimer.current !== undefined) clearTimeout(osdTimer.current);
    };
  }, [controller]);

  const flashOsd = (text: string): void => {
    setGestureOsd(text);
    if (osdTimer.current !== undefined) clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => {
      osdTimer.current = undefined;
      setGestureOsd(null);
    }, OSD_DURATION_MS);
  };

  useEffect(() => {
    if (!wheelVolume) return;
    const node = viewportRef.current;
    if (node === null) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      if (isInteractiveOverlayTarget(event.target)) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? 0.05 : -0.05;
      const base = controller.isMuted() && step > 0 ? 0 : controller.getVolume();
      const next = Math.max(0, Math.min(1, Math.round((base + step) * 20) / 20));
      if (controller.isMuted() && next > 0) {
        invoke(() => controller.setMuted(false), "unmute");
      }
      invoke(() => controller.setVolume(next), "set-volume");
      const pct = Math.round(next * 100);
      flashOsd(formatVolumeOsdRef.current ? formatVolumeOsdRef.current(pct) : `${pct}%`);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [controller, wheelVolume]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (!gestures || error !== undefined) {
      pointerDown.current = null;
      return;
    }
    if (event.button !== 0 && event.pointerType === "mouse") {
      pointerDown.current = null;
      return;
    }
    if (isInteractiveOverlayTarget(event.target)) {
      pointerDown.current = null;
      return;
    }
    // Cancel any queued single-click pause as soon as the second click of a
    // double-click begins so double-clicking fullscreen never flickers pause.
    if (event.pointerType !== "touch" && event.detail >= 2 && singleTapTimer.current !== undefined) {
      clearTimeout(singleTapTimer.current);
      singleTapTimer.current = undefined;
    }
    pointerDown.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      pointerType: event.pointerType,
    };
  };

  const handlePointerCancel = (): void => {
    pointerDown.current = null;
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const origin = pointerDown.current;
    pointerDown.current = null;

    if (!gestures || error !== undefined) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (isInteractiveOverlayTarget(event.target)) return;
    // Ignore pointer releases that started outside the viewport (e.g. dragging
    // the timeline scrubber, volume slider, or split handle and releasing over
    // the video) or moved significantly like a drag selection.
    if (origin === null || origin.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > MAX_TAP_MOVEMENT_PX) {
      return;
    }

    const now = Date.now();
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const zone: "left" | "center" | "right" =
      relX < 0.42 ? "left" : relX > 0.58 ? "right" : "center";

    if (event.pointerType === "touch") {
      const prev = lastTouchTap.current;
      if (prev !== null && now - prev.time <= DOUBLE_TAP_WINDOW_MS && prev.zone === zone) {
        if (singleTapTimer.current !== undefined) {
          clearTimeout(singleTapTimer.current);
          singleTapTimer.current = undefined;
        }
        lastTouchTap.current = null;
        if (onSurfaceDoubleClick !== undefined) {
          onSurfaceDoubleClick();
          return;
        }
        if (zone === "left") {
          invoke(() => controller.seekBy(-DOUBLE_TAP_SEEK_SECONDS), "seek-by");
          flashOsd(`« ${DOUBLE_TAP_SEEK_SECONDS}s`);
        } else if (zone === "right") {
          invoke(() => controller.seekBy(DOUBLE_TAP_SEEK_SECONDS), "seek-by");
          flashOsd(`${DOUBLE_TAP_SEEK_SECONDS}s »`);
        } else {
          invoke(() => controller.togglePlay(), "toggle-play");
        }
        return;
      }

      lastTouchTap.current = { time: now, zone };
      if (singleTapTimer.current !== undefined) clearTimeout(singleTapTimer.current);
      singleTapTimer.current = setTimeout(() => {
        singleTapTimer.current = undefined;
        lastTouchTap.current = null;
        onToggleControls?.();
      }, DOUBLE_TAP_WINDOW_MS);
      return;
    }

    // Desktop mouse: single click toggles play/pause (or custom surface action);
    // double-click toggles fullscreen (or custom double-click action).
    if (now - lastMouseClick.current <= CLICK_DISAMBIGUATION_MS) {
      if (singleTapTimer.current !== undefined) {
        clearTimeout(singleTapTimer.current);
        singleTapTimer.current = undefined;
      }
      lastMouseClick.current = 0;
      if (onSurfaceDoubleClick !== undefined) onSurfaceDoubleClick();
      else onToggleFullscreen?.();
      return;
    }

    lastMouseClick.current = now;
    if (singleTapTimer.current !== undefined) clearTimeout(singleTapTimer.current);
    singleTapTimer.current = setTimeout(() => {
      singleTapTimer.current = undefined;
      lastMouseClick.current = 0;
      if (onSurfaceClick !== undefined) onSurfaceClick();
      else invoke(() => controller.togglePlay(), "toggle-play");
    }, CLICK_DISAMBIGUATION_MS);
  };

  const activeOsd = gestureOsd ?? osd ?? null;

  return (
    <div
      ref={viewportRef}
      data-slot="player-viewport"
      data-status={status}
      role={landmark ? "region" : undefined}
      aria-label={landmark ? label : undefined}
      aria-busy={busy || undefined}
      onPointerDown={gestures ? handlePointerDown : undefined}
      onPointerUp={gestures ? handlePointerUp : undefined}
      onPointerCancel={gestures ? handlePointerCancel : undefined}
      className={cn(
        "relative isolate flex min-h-0 flex-1 touch-pan-y items-center justify-center overflow-hidden [color-scheme:dark]",
        "bg-black text-(--player-control-foreground)",
        className,
      )}
      style={
        poster !== undefined && status === "idle"
          ? {
              backgroundImage: `url(${poster})`,
              backgroundSize: "contain",
              backgroundPosition: "center",
              backgroundRepeat: "no-repeat",
            }
          : undefined
      }
    >
      <div
        ref={host}
        data-slot="player-surface"
        className="flex size-full items-center justify-center [&>audio]:w-full [&>img]:max-h-full [&>img]:max-w-full [&>img]:select-none [&>img]:object-contain [&>video]:size-full [&>video]:object-contain"
      />

      {children === undefined ? null : (
        <div data-slot="player-overlay" className="pointer-events-none absolute inset-0">
          {children}
        </div>
      )}

      {showReplay && status === "ended" && error === undefined ? (
        <div
          data-slot="player-replay"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/35"
        >
          <Button
            type="button"
            variant="primary"
            className="pointer-events-auto rounded-full px-5 shadow-lg"
            onClick={() => invoke(() => controller.play(), "replay")}
          >
            <PlayIcon />
            {labels?.replay ?? "Play again"}
          </Button>
        </div>
      ) : null}

      {activeOsd !== null ? (
        <div
          data-slot="player-osd"
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
        >
          <span className="rounded-pill bg-black/75 px-4 py-1.5 text-sm font-semibold tabular-nums text-white backdrop-blur-sm">
            {activeOsd}
          </span>
        </div>
      ) : null}

      {busy ? (
        <div
          data-slot="player-busy"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <Spinner className="size-10 border-(--player-control-foreground)" />
          <span role="status" className="sr-only">
            {labels?.loading ?? "Loading"}
          </span>
        </div>
      ) : null}

      {error === undefined || hideDefaultErrorBanner ? null : (
        <div
          data-slot="player-error"
          role="alert"
          className="absolute inset-x-0 bottom-0 z-20 flex flex-wrap items-center gap-3 bg-(--player-control-background) px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1">{error.message}</span>
          {errorAction}
          {onRetry !== undefined && retryable ? (
            <Button type="button" size="sm" onClick={onRetry}>
              {labels?.retry ?? "Try again"}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
