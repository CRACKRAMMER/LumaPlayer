/**
 * The handle.
 *
 * `@luma/ui`'s `Slider`, configured for a timeline. Everything hard about it —
 * pointer capture, the drag leaving the element, the arrow keys, Home and End,
 * `role="slider"`, the four `aria-value*` attributes, the announced value — is
 * the design system's, and this component adds exactly three things:
 *
 *  1. **Its own paint is removed.** The track and the fill are made transparent
 *     so the five layers drawn by `timeline-track.tsx` show through. A slider's
 *     track is one bar; a timeline is a stack, and only one of the two can be on
 *     top.
 *  2. **The step is by duration.** `timelineStep` scales the keyboard's
 *     granularity from 0.1 s on a clip to 5 s on a feature, because one number
 *     cannot serve both.
 *  3. **A cancelled pointer is handled.** If the browser takes the pointer away
 *     mid-drag — a touch scroll, a system gesture — no commit arrives, and the
 *     handle would sit at a position nothing will ever seek to. `pointercancel`
 *     releases it back to the player.
 *
 * It is given its values rather than reading the controller, so it can be
 * rendered — and tested — against a number.
 */

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

import { Slider, cn } from "@luma/ui";

import { formatTimelineTime } from "../lib/time";
import { fractionFromPointer, timelinePosition, timelineStep } from "../lib/timeline-metrics";

export interface TimelineScrubberProps {
  /** Where the handle is drawn, in seconds. Already reconciled with any scrub. */
  readonly position: number;
  /** A finite, positive duration. Live media has no handle; see `MediaTimeline`. */
  readonly duration: number;
  readonly disabled?: boolean;
  /** The accessible name. Defaults to "Playback position". */
  readonly label?: string;
  /** The handle moved. Must not seek. */
  readonly onPreview: (position: number) => void;
  /** The interaction ended. One seek per call. */
  readonly onCommit: (position: number) => void;
  /** The interaction was cancelled. Return to the player's position. */
  readonly onCancel: () => void;
  readonly className?: string;
}

interface ActiveDrag {
  readonly pointerId: number;
  lastPosition: number;
}

export function TimelineScrubber({
  position,
  duration,
  disabled = false,
  label = "Playback position",
  onPreview,
  onCommit,
  onCancel,
  className,
}: TimelineScrubberProps) {
  const sliderRef = useRef<HTMLSpanElement>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const latestRef = useRef({ duration, disabled, onPreview, onCommit, onCancel });
  const detachWindowRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    latestRef.current = { duration, disabled, onPreview, onCommit, onCancel };
  });

  const detachWindowListeners = useCallback(() => {
    detachWindowRef.current?.();
    detachWindowRef.current = null;
  }, []);

  const releaseCapture = useCallback((pointerId: number) => {
    const node = sliderRef.current;
    if (node === null) return;
    try {
      if (node.hasPointerCapture(pointerId)) {
        node.releasePointerCapture(pointerId);
      }
    } catch {
      // Synthetic pointer events or detached nodes may throw here.
    }
  }, []);

  const positionFromClientX = useCallback((clientX: number): number | undefined => {
    const node = sliderRef.current;
    if (node === null) return undefined;
    const rect = node.getBoundingClientRect();
    const fraction = fractionFromPointer(clientX, rect);
    if (fraction === undefined) return undefined;
    return timelinePosition(fraction, latestRef.current.duration);
  }, []);

  const finishDrag = useCallback(
    (pointerId: number, clientX: number | undefined, cancelled: boolean) => {
      const active = dragRef.current;
      if (active === null || active.pointerId !== pointerId) return;
      dragRef.current = null;
      detachWindowListeners();
      releaseCapture(pointerId);

      if (cancelled || latestRef.current.disabled) {
        latestRef.current.onCancel();
        return;
      }

      const finalPosition =
        clientX !== undefined
          ? (positionFromClientX(clientX) ?? active.lastPosition)
          : active.lastPosition;
      latestRef.current.onCommit(finalPosition);
    },
    [detachWindowListeners, positionFromClientX, releaseCapture],
  );

  // Cancel any in-flight drag if the scrubber becomes disabled or unmounts.
  useEffect(() => {
    if (!disabled) return;
    const active = dragRef.current;
    if (active !== null) {
      finishDrag(active.pointerId, undefined, true);
    }
  }, [disabled, finishDrag]);

  useEffect(() => {
    return () => {
      const active = dragRef.current;
      dragRef.current = null;
      detachWindowListeners();
      if (active !== null) {
        releaseCapture(active.pointerId);
      }
    };
  }, [detachWindowListeners, releaseCapture]);

  const handlePointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>) => {
      if (latestRef.current.disabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;

      const next = positionFromClientX(event.clientX);
      // In layout-less test environments (jsdom 0x0 rect), let Radix handle it.
      if (next === undefined) return;

      // Own pointer scrubbing directly so continuous drags never snap to coarse
      // keyboard steps, fast clicks always commit before React re-renders, and
      // dragging back to the starting point or losing capture never freezes the
      // timeline in preview mode.
      event.preventDefault();
      event.stopPropagation();

      if (dragRef.current !== null) {
        detachWindowListeners();
        releaseCapture(dragRef.current.pointerId);
      }

      const pointerId = event.pointerId;
      dragRef.current = { pointerId, lastPosition: next };

      const node = sliderRef.current;
      if (node !== null) {
        try {
          node.setPointerCapture(pointerId);
        } catch {
          // Window listeners below remain active even when pointer capture is unavailable.
        }
      }

      if (typeof window !== "undefined") {
        const onWindowMove = (moveEvent: PointerEvent): void => {
          const active = dragRef.current;
          if (active === null || moveEvent.pointerId !== active.pointerId) return;
          const moved = positionFromClientX(moveEvent.clientX);
          if (moved === undefined) return;
          active.lastPosition = moved;
          latestRef.current.onPreview(moved);
        };
        const onWindowUp = (upEvent: PointerEvent): void => {
          finishDrag(upEvent.pointerId, upEvent.clientX, false);
        };
        const onWindowCancel = (cancelEvent: PointerEvent): void => {
          finishDrag(cancelEvent.pointerId, undefined, true);
        };
        const onWindowBlur = (): void => {
          const active = dragRef.current;
          if (active !== null) {
            finishDrag(active.pointerId, undefined, true);
          }
        };

        window.addEventListener("pointermove", onWindowMove);
        window.addEventListener("pointerup", onWindowUp);
        window.addEventListener("pointercancel", onWindowCancel);
        window.addEventListener("blur", onWindowBlur);
        detachWindowRef.current = () => {
          window.removeEventListener("pointermove", onWindowMove);
          window.removeEventListener("pointerup", onWindowUp);
          window.removeEventListener("pointercancel", onWindowCancel);
          window.removeEventListener("blur", onWindowBlur);
        };
      }

      latestRef.current.onPreview(next);
    },
    [detachWindowListeners, finishDrag, positionFromClientX, releaseCapture],
  );

  // `duration` is guaranteed by the caller, and the clamp is what keeps a
  // released-beyond-the-end value — which the scrub latch can briefly hold —
  // from being handed to Radix as a value outside its own range.
  const value = Math.min(Math.max(position, 0), duration);

  return (
    <Slider
      ref={sliderRef}
      className={cn(
        "relative h-6 cursor-pointer data-[disabled]:cursor-default",
        // The design system's own paint, removed rather than recoloured: the
        // layers underneath are the timeline, and a track painted over them
        // would hide the buffered spans and the chapter ticks entirely.
        "[&_[data-slot=slider-track]]:bg-transparent",
        "[&_[data-slot=slider-range]]:bg-transparent",
        // A pause on hover, because a 1px-tall target is not one a hand can
        // find. The transition is added here — the design system's thumb has
        // none — so it is given the design system's timing explicitly:
        // `--motion-fast` is 100ms and collapses to 1ms under
        // `prefers-reduced-motion`, where Tailwind's own default of 150ms would
        // have been the one animation in the package that ignored the request.
        "[&_[data-slot=slider-thumb]]:transition-transform",
        "[&_[data-slot=slider-thumb]]:duration-(--motion-fast)",
        "hover:[&_[data-slot=slider-thumb]]:scale-125",
        "data-[disabled]:opacity-100",
        className,
      )}
      min={0}
      max={duration}
      step={timelineStep(duration)}
      value={value}
      disabled={disabled}
      aria-label={label}
      getValueLabel={(seconds) => formatTimelineTime(seconds, duration)}
      onValueChange={onPreview}
      onValueCommit={onCommit}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerCancel={() => {
        const active = dragRef.current;
        if (active !== null) {
          finishDrag(active.pointerId, undefined, true);
        } else {
          onCancel();
        }
      }}
    />
  );
}
