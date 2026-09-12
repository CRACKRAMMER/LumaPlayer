import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ComponentProps,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";

/**
 * Divide a container between two panes with a divider the user can drag.
 *
 * ## Two panes, and why not N
 *
 * A three-pane split needs an array of sizes, a divider per gap, and a rule for
 * what happens when dragging one divider makes a neighbouring pane cross its
 * minimum — the sizes stop being independent and start being a constrained
 * system. That is a different component with a different API, and the two-pane
 * case is the one Luma has (video + playlist, library + details). Constraining
 * the count is what lets the minimum sizes below be exact instead of
 * best-effort.
 *
 * ## Size is a fraction
 *
 * `size` is the share of the container the first pane gets, always in `0..1`.
 * That is the point of this component as against `ResizablePanel`: a 50/50 video
 * and preview split must stay 50/50 when the window is maximised, and a fraction
 * does that with no observer and no re-measure. A pane whose extent is *content*
 * — a sidebar that stays 280px — is a size in pixels and belongs to
 * `ResizablePanel`.
 *
 * ## What the drag arithmetic needs, and what happens without it
 *
 * `minSize` and `endMinSize` are pixels, because that is what a user means by
 * "the sidebar is too narrow" — a fraction of a container the component has not
 * measured means nothing. They are converted with the container's measured size
 * on the axis, read at the moment of the interaction. Where that measurement is
 * unavailable (no layout engine, an unrendered ancestor, `display: none`), the
 * clamp falls back to `0..1` and the divider still moves: a pane can be squeezed
 * past its minimum, which is visibly better than a divider that cannot be
 * dragged at all.
 */

export type SplitDirection = "horizontal" | "vertical";

/** One arrow-key press, or one of the divider's direct commands. */
export type DividerKeyAction =
  | { readonly kind: "move"; readonly delta: number }
  | { readonly kind: "min" }
  | { readonly kind: "max" }
  | { readonly kind: "reset" };

/**
 * The separator's own orientation, which is the opposite of the layout's.
 *
 * A `horizontal` split lays the panes out in a row, so its divider is a vertical
 * line — and `aria-orientation` describes the *separator*, not the layout. Get
 * this backwards and every screen reader and every arrow key is wrong in the same
 * direction, silently.
 */
export function separatorOrientation(direction: SplitDirection): "vertical" | "horizontal" {
  return direction === "horizontal" ? "vertical" : "horizontal";
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

/**
 * Which key does what to a divider.
 *
 * ARIA's window-splitter pattern maps the arrows to the separator's own axis and
 * not the layout's: a vertical divider takes Left and Right, a horizontal one
 * takes Up and Down. That is the opposite of what feels natural to write, and it
 * is what a screen-reader user has been told to expect.
 *
 * `growSign` converts pointer direction into value direction, and it is the only
 * thing `ResizablePanel` needs to change to have its panel on the other side:
 * `-1` means the pointer moving right/down makes the value *smaller*.
 */
export function dividerKeyAction(
  key: string,
  options: { step: number; orientation: "vertical" | "horizontal"; growSign: 1 | -1 },
): DividerKeyAction | null {
  const { step, orientation, growSign } = options;

  if (key === "Home") return { kind: "min" };
  if (key === "End") return { kind: "max" };
  if (key === "Enter" || key === " ") return { kind: "reset" };

  const forward = orientation === "vertical" ? "ArrowRight" : "ArrowDown";
  const backward = orientation === "vertical" ? "ArrowLeft" : "ArrowUp";

  if (key === forward) return { kind: "move", delta: step * growSign };
  if (key === backward) return { kind: "move", delta: -step * growSign };
  return null;
}

/**
 * The first pane's share, clamped to the range its two minimum sizes allow.
 *
 * `containerSize` of `0` means "not measurable" — see the note on the component.
 */
export function clampSplitFraction(
  fraction: number,
  containerSize: number,
  minSize: number,
  endMinSize: number,
): number {
  if (containerSize <= 0) return clamp01(fraction);

  const lower = minSize / containerSize;
  const upper = 1 - endMinSize / containerSize;

  // Unsatisfiable: two minimums that do not fit in the container. Pinning the
  // divider in the middle of a container too small for either pane is worse than
  // letting it move and letting the content overflow, which at least shows the
  // user that the window is too small.
  if (lower > upper) return clamp01(fraction);

  return Math.min(Math.max(fraction, lower), upper);
}

/** The first pane's share after a pointer drag of `pointerDelta` pixels. */
export function splitFractionFromDrag(input: {
  startFraction: number;
  pointerDelta: number;
  containerSize: number;
  minSize: number;
  endMinSize: number;
}): number {
  const { startFraction, pointerDelta, containerSize, minSize, endMinSize } = input;
  // With no measurement the pointer delta has no meaning in fractions, so the
  // divider holds still rather than moving by a number that is wrong.
  const moved = containerSize > 0 ? startFraction + pointerDelta / containerSize : startFraction;
  return clampSplitFraction(moved, containerSize, minSize, endMinSize);
}

export interface DividerDragOptions {
  /** The pointer axis that resizes: `x` for panes side by side, `y` for stacked. */
  axis: "x" | "y";
  /**
   * The container's size along that axis, in pixels. Read on every pointer move
   * rather than observed: a drag is a transient, and a `ResizeObserver` for a
   * value that is only needed while a finger is down would be a subscription
   * that outlives its usefulness — and one that cannot be exercised in jsdom,
   * where the observer is a stub.
   */
  getContainerSize: () => number;
  onDragStart?: (coordinate: number) => void;
  onDrag: (coordinate: number, containerSize: number) => void;
  onDragEnd?: () => void;
}

export interface DividerDragResult {
  dragging: boolean;
  handleProps: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

/**
 * The drag itself, shared by `SplitPane` and `ResizablePanel`.
 *
 * It is the same mechanism in both — capture the pointer, report the coordinate,
 * stop — and the difference between the two components is entirely in what the
 * caller does with that coordinate (a fraction of the container, or a pixel
 * size). Duplicating it would mean two places to fix the next pointer bug:
 * pointer capture, `pointercancel`, the second pointer of a two-finger touch.
 *
 * The coordinate is reported raw, not as a delta, so the caller can decide what
 * the drag started from and stay correct when the value changes underneath it
 * mid-drag.
 */
export function useDividerDrag({
  axis,
  getContainerSize,
  onDragStart,
  onDrag,
  onDragEnd,
}: DividerDragOptions): DividerDragResult {
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<{ id: number; coordinate: number } | null>(null);

  const coordinateOf = (event: ReactPointerEvent<HTMLElement>) =>
    axis === "x" ? event.clientX : event.clientY;

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    // Primary button only. A right-click opens a menu and a middle-click pastes;
    // neither should start a resize that then has no way to end.
    if (event.button !== 0) return;
    if (pointer.current !== null) return;

    // Stops the drag from doubling as a text selection across both panes.
    event.preventDefault();
    pointer.current = { id: event.pointerId, coordinate: coordinateOf(event) };
    // Capture, so the pointer may leave the few pixels of the divider — over the
    // video, over an iframe, out of the window — without ending the drag. The
    // alternative, a listener on the document, is the same thing with more
    // places to leak.
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    onDragStart?.(pointer.current.coordinate);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = pointer.current;
    // `pointerId` and not just "is a drag active": a second finger on a touch
    // screen produces moves that must not steer a drag it did not start.
    if (start === null || start.id !== event.pointerId) return;
    onDrag(coordinateOf(event), getContainerSize());
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (pointer.current === null) return;
    pointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    onDragEnd?.();
  };

  return {
    dragging,
    handleProps: {
      onPointerDown,
      onPointerMove,
      // `pointerup` and `lostpointercapture` both end the drag: the first is the
      // normal path, the second is what fires when the capture is taken away —
      // by a `pointercancel` on touch, or by another element capturing the
      // pointer. Handling only the first leaves the divider stuck in its
      // dragging state.
      onPointerUp: endDrag,
      onLostPointerCapture: endDrag,
    },
  };
}

export interface SplitPaneProps extends Omit<ComponentProps<"div">, "children" | "onChange"> {
  /** Exactly two, in visual order. */
  children: [ReactNode, ReactNode];
  /** `horizontal` puts the panes side by side; `vertical` stacks them. */
  direction?: SplitDirection;
  /** The first pane's share of the container, in `0..1`. Controlled. */
  size?: number;
  defaultValue?: number;
  /** Called with the first pane's share as it changes, including during a drag. */
  onResize?: (size: number) => void;
  /**
   * Called once when a pointer drag ends, with the final share.
   *
   * Separate from `onResize` because persisting a layout means writing to
   * storage, and doing that on every pointer move is a hundred writes per
   * second. A caller that only remembers the layout uses this and ignores
   * `onResize`; one that lays out its panes around the value uses both.
   */
  onResizeEnd?: (size: number) => void;
  /** Minimum size of the first pane, in pixels. */
  minSize?: number;
  /** Minimum size of the second pane, in pixels. */
  endMinSize?: number;
  /** One arrow-key press, as a share of the container. */
  step?: number;
  /** Accessible name of the divider. */
  dividerLabel?: string;
  paneClassName?: string;
  dividerClassName?: string;
}

export function SplitPane({
  children,
  direction = "horizontal",
  size,
  defaultValue = 0.5,
  onResize,
  onResizeEnd,
  minSize = 0,
  endMinSize = 0,
  step = 0.02,
  dividerLabel = "Resize panels",
  className,
  paneClassName,
  dividerClassName,
  style,
  ...props
}: SplitPaneProps) {
  const [first, second] = children;
  const root = useRef<HTMLDivElement | null>(null);

  const [share, setShare] = useControllableState<number>({
    value: size,
    defaultValue,
    onChange: onResize,
  });

  // Read at the start of a drag and on every key press, never during render.
  const getContainerSize = useCallback(() => {
    const node = root.current;
    if (node === null) return 0;
    return direction === "horizontal" ? node.clientWidth : node.clientHeight;
  }, [direction]);

  // The value as of the last thing that moved it. It exists because a pointer
  // can be released before React has committed the render from the last move,
  // so `share` at that moment is one move behind — and that is exactly the value
  // a caller persisting the layout would store.
  const latest = useRef(share);
  useEffect(() => {
    latest.current = share;
  });

  const applyShare = (next: number) => {
    latest.current = next;
    setShare(next);
  };

  const dragStart = useRef<{ share: number; coordinate: number } | null>(null);
  const { dragging, handleProps } = useDividerDrag({
    axis: direction === "horizontal" ? "x" : "y",
    getContainerSize,
    onDragStart: (coordinate) => {
      dragStart.current = { share: latest.current, coordinate };
    },
    onDrag: (coordinate, containerSize) => {
      const start = dragStart.current;
      if (start === null) return;
      applyShare(
        splitFractionFromDrag({
          startFraction: start.share,
          pointerDelta: coordinate - start.coordinate,
          containerSize,
          minSize,
          endMinSize,
        }),
      );
    },
    onDragEnd: () => {
      dragStart.current = null;
      onResizeEnd?.(latest.current);
    },
  });

  const containerSize = () => getContainerSize();
  const orientation = separatorOrientation(direction);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = dividerKeyAction(event.key, { step, orientation, growSign: 1 });
    if (action === null) return;
    // The divider owns these keys: without this the page scrolls under it on
    // every arrow press.
    event.preventDefault();

    switch (action.kind) {
      case "move":
        applyShare(
          clampSplitFraction(latest.current + action.delta, containerSize(), minSize, endMinSize),
        );
        break;
      case "min":
        applyShare(clampSplitFraction(0, containerSize(), minSize, endMinSize));
        break;
      case "max":
        applyShare(clampSplitFraction(1, containerSize(), minSize, endMinSize));
        break;
      case "reset":
        applyShare(clampSplitFraction(defaultValue, containerSize(), minSize, endMinSize));
        break;
    }
  };

  // Defensive: a controlled caller can pass a share outside `0..1`, and a
  // pane at 140% of its container is an overflow scrollbar nobody asked for.
  const clamped = clamp01(share) * 100;

  return (
    <div
      ref={root}
      data-slot="split-pane"
      data-direction={direction}
      data-dragging={dragging ? "" : undefined}
      className={cn(
        "flex min-h-0 min-w-0",
        direction === "horizontal" ? "flex-row" : "flex-col",
        // While dragging, a stray text selection across both panes is the most
        // visible thing on the screen.
        dragging && "select-none",
        className,
      )}
      style={style}
      {...props}
    >
      <div
        data-slot="split-pane-pane"
        data-pane="first"
        className={cn("min-h-0 min-w-0 shrink-0 overflow-hidden", paneClassName)}
        style={{ flexBasis: `${clamped}%` }}
      >
        {first}
      </div>

      <div
        role="separator"
        tabIndex={0}
        aria-orientation={orientation}
        aria-label={dividerLabel}
        // A percentage, not the raw fraction: `aria-valuenow` is read aloud by
        // some screen readers, and "0.5" is not a size anyone can picture.
        // Rounded so the number does not jitter in the third decimal during a
        // drag — it is a position the user is aiming at, not a measurement.
        aria-valuenow={Math.round(clamped)}
        // 0..100, not the *reachable* range: the value is a share of the
        // container, and the minimum sizes are a constraint applied when the
        // value changes rather than a bound on what it can be. The reachable
        // range would have to be measured, and the container's size is not
        // knowable during render — which is also why `minSize` is enforced in
        // the drag and key handlers and not here.
        aria-valuemin={0}
        aria-valuemax={100}
        data-slot="split-pane-divider"
        data-dragging={dragging ? "" : undefined}
        {...handleProps}
        onKeyDown={onKeyDown}
        onDoubleClick={() =>
          applyShare(clampSplitFraction(defaultValue, containerSize(), minSize, endMinSize))
        }
        className={cn(
          "group relative flex shrink-0 touch-none items-center justify-center",
          "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
          // 1px is the visual weight; it is not a hit target. The element itself
          // is wider than the line drawn inside it, because a 1px grab strip is
          // a divider nobody can catch with a finger or a trackpad.
          direction === "horizontal" ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize",
          dividerClassName,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "rounded-pill bg-border transition-colors duration-(--motion-fast)",
            "group-hover:bg-accent group-focus-visible:bg-accent group-data-[dragging]:bg-accent",
            direction === "horizontal" ? "h-full w-px" : "h-px w-full",
          )}
        />
      </div>

      <div
        data-slot="split-pane-pane"
        data-pane="second"
        className={cn("min-h-0 min-w-0 flex-1 overflow-hidden", paneClassName)}
      >
        {second}
      </div>
    </div>
  );
}
