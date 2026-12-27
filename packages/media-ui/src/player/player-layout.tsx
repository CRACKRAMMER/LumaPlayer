import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { cn } from "@luma/ui";

export const PLAYER_SPLIT_MIN = 50;
export const PLAYER_SPLIT_MAX = 85;
export const PLAYER_SPLIT_DEFAULT = 72;
export const PLAYER_SPLIT_COLLAPSE_THRESHOLD = 89;
const KEYBOARD_SPLIT_STEP = 2;

function clampSplit(value: number): number {
  if (!Number.isFinite(value)) return PLAYER_SPLIT_DEFAULT;
  return Math.round(Math.min(PLAYER_SPLIT_MAX, Math.max(PLAYER_SPLIT_MIN, value)));
}

export interface PlayerLayoutProps {
  readonly media: ReactNode;
  readonly metadata?: ReactNode;
  readonly secondary?: ReactNode;
  /** Marks audio-only playback so mobile portrait can use a balanced square stage while video keeps 16:9. */
  readonly audioOnly?: boolean;
  /** Percentage of available width used by the media stage when the side panel is visible (50..85, default 72). */
  readonly mediaWidth?: number;
  /** Live callback during pointer drag or keyboard adjustment. */
  readonly onMediaWidthChange?: (width: number) => void;
  /** Commit callback when pointer drag ends, keyboard adjusts, or double-click resets. */
  readonly onMediaWidthCommit?: (width: number) => void;
  /** Invoked when the user drags the split handle past the collapse threshold (>89%). */
  readonly onCollapseSecondary?: () => void;
  /** True when the player fills the entire application viewport (Page Fullscreen). */
  readonly pageFullscreen?: boolean;
  /** Accessible name for the vertical drag separator. */
  readonly resizeLabel?: string;
  /** Tooltip hint for the vertical drag separator. */
  readonly resizeHint?: string;
  readonly className?: string;
}

export function PlayerLayout({
  media,
  metadata,
  secondary,
  audioOnly = false,
  mediaWidth = PLAYER_SPLIT_DEFAULT,
  onMediaWidthChange,
  onMediaWidthCommit,
  onCollapseSecondary,
  pageFullscreen = false,
  resizeLabel = "Resize player and side panel",
  resizeHint = "Drag to resize, double-click to reset",
  className,
}: PlayerLayoutProps) {
  const layoutRef = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const [collapseReady, setCollapseReady] = useState(false);
  const lastWidthRef = useRef<number>(clampSplit(mediaWidth));
  const collapseReadyRef = useRef(false);

  const width = clampSplit(mediaWidth);
  const hasSecondary = secondary !== undefined;

  const commitWidth = (next: number): void => {
    const clamped = clampSplit(next);
    lastWidthRef.current = clamped;
    onMediaWidthChange?.(clamped);
    onMediaWidthCommit?.(clamped);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    lastWidthRef.current = width;
    collapseReadyRef.current = false;
    setCollapseReady(false);
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events in jsdom may not support pointer capture.
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!dragging) return;
    const container = layoutRef.current;
    if (container === null) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;

    const rawPercent = ((event.clientX - rect.left) / rect.width) * 100;
    const shouldCollapse =
      onCollapseSecondary !== undefined && rawPercent >= PLAYER_SPLIT_COLLAPSE_THRESHOLD;
    collapseReadyRef.current = shouldCollapse;
    setCollapseReady(shouldCollapse);

    const clamped = clampSplit(rawPercent);
    lastWidthRef.current = clamped;
    onMediaWidthChange?.(clamped);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    if (!dragging) return;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore capture release errors on detached or synthetic targets.
    }
    const shouldCollapse = !cancelled && collapseReadyRef.current;
    collapseReadyRef.current = false;
    setCollapseReady(false);
    setDragging(false);

    if (shouldCollapse && onCollapseSecondary !== undefined) {
      onCollapseSecondary();
      return;
    }
    if (!cancelled) {
      onMediaWidthCommit?.(lastWidthRef.current);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        commitWidth(width - KEYBOARD_SPLIT_STEP);
        return;
      case "ArrowRight":
        event.preventDefault();
        commitWidth(width + KEYBOARD_SPLIT_STEP);
        return;
      case "Home":
        event.preventDefault();
        commitWidth(PLAYER_SPLIT_MIN);
        return;
      case "End":
        event.preventDefault();
        commitWidth(PLAYER_SPLIT_MAX);
        return;
      case "Enter":
      case "0":
        event.preventDefault();
        commitWidth(PLAYER_SPLIT_DEFAULT);
        return;
      default:
        return;
    }
  };

  return (
    <section
      ref={layoutRef}
      data-slot="player-layout"
      data-audio-only={audioOnly ? "true" : "false"}
      data-secondary={hasSecondary ? "true" : "false"}
      data-page-fullscreen={pageFullscreen ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      className={cn("luma-player-layout", className)}
      style={{ "--luma-media-width": `${width}%` } as CSSProperties}
    >
      <div data-slot="player-layout-media" className="luma-player-layout__media">
        {media}
      </div>

      {metadata === undefined ? null : (
        <div data-slot="player-layout-metadata" className="luma-player-layout__metadata">
          {metadata}
        </div>
      )}

      {hasSecondary ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={resizeLabel}
          aria-valuenow={width}
          aria-valuemin={PLAYER_SPLIT_MIN}
          aria-valuemax={PLAYER_SPLIT_MAX}
          aria-valuetext={`${width}%`}
          title={resizeHint}
          data-slot="player-split-handle"
          data-dragging={dragging ? "true" : "false"}
          data-collapse-ready={collapseReady ? "true" : "false"}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event, false)}
          onPointerCancel={(event) => finishDrag(event, true)}
          onDoubleClick={() => commitWidth(PLAYER_SPLIT_DEFAULT)}
          onKeyDown={handleKeyDown}
          className="luma-player-layout__handle group focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-10 w-1 rounded-full transition-colors",
              collapseReady
                ? "bg-warning"
                : dragging
                  ? "bg-accent"
                  : "bg-border group-hover:bg-accent group-focus-visible:bg-accent",
            )}
          />
        </div>
      ) : null}

      {hasSecondary ? (
        <div data-slot="player-layout-secondary" className="luma-player-layout__secondary">
          {secondary}
        </div>
      ) : null}
    </section>
  );
}
