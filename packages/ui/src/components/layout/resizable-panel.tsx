import { useCallback, useEffect, useRef } from "react";
import type { ComponentProps, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";
import {
  dividerKeyAction,
  separatorOrientation,
  useDividerDrag,
  type SplitDirection,
} from "./split-pane";

/**
 * One panel whose extent the user sets, in pixels, next to content that takes
 * the rest.
 *
 * ## The difference from `SplitPane`, which is not just a default
 *
 * They share the whole of the mechanism — `useDividerDrag`, `dividerKeyAction`,
 * the separator's ARIA — and differ in what the number *means*, in three ways
 * that a user notices:
 *
 *  - **Pixels, not a share.** A playlist sidebar is 320px because that is how
 *    wide the rows are, and it must still be 320px after the window is
 *    maximised. A 50/50 video and preview split must stay 50/50, and would be
 *    wrong at a fixed pixel width. Neither is a special case of the other: a
 *    pixel panel in a share layout needs the container measured, a share in a
 *    pixel layout has no meaning.
 *  - **It collapses.** A panel is something the user puts away, and a collapse
 *    that goes through every intermediate width is a collapse that fights the
 *    pointer. The snap below is the behaviour, not a preference.
 *  - **It reports a value worth persisting.** `onResize(px)` is what goes into
 *    storage, and a panel whose size does not survive a reload is a panel the
 *    user has to resize every launch.
 *
 * So this is not `SplitPane size="start"`: it is the px model, the collapse
 * semantics and the `inert` handling below, on top of the same drag. Keeping the
 * drag in one place is deliberate — a second implementation would be a second
 * set of pointer bugs.
 *
 * The component never touches storage itself. Where a preference lives is the
 * application's business, and a design system that wrote to `localStorage` would
 * not be liftable into an unrelated project — which is the one thing `@luma/ui`
 * promises.
 */

export interface ResizablePanelProps extends Omit<ComponentProps<"div">, "children" | "onChange"> {
  /** The resizable region. Its width (or height) is what `size` describes. */
  panel: ReactNode;
  /** Everything else. Takes whatever space the panel does not. */
  children: ReactNode;
  /** Which side of the container the panel sits on. */
  panelSide?: "start" | "end";
  /** `horizontal` puts the panel beside the content; `vertical` stacks them. */
  direction?: SplitDirection;
  /** The panel's size in pixels. Controlled. */
  size?: number;
  defaultValue?: number;
  onResize?: (size: number) => void;
  /** See `SplitPane`: fires once per pointer drag, for the value worth storing. */
  onResizeEnd?: (size: number) => void;
  /** The panel's minimum size in pixels — what its own content needs. */
  minSize?: number;
  /** The maximum size in pixels, before the container's own limit. */
  maxSize?: number;
  /** Space in pixels the content beside the panel must keep. */
  contentMinSize?: number;
  /**
   * Let the panel collapse to `collapsedSize` when dragged below `minSize`.
   *
   * Without it, `minSize` is a hard floor: the divider stops there and the panel
   * can never be put away. With it, dragging past the floor snaps the panel shut
   * rather than letting it creep down through the widths where it is unusable
   * but still in the way.
   */
  collapsible?: boolean;
  /** The size a collapsed panel takes. Zero for a panel that disappears. */
  collapsedSize?: number;
  /** One arrow-key press, in pixels. Pixels, because the size is in pixels. */
  step?: number;
  /** Accessible name of the divider. */
  dividerLabel?: string;
  panelClassName?: string;
  dividerClassName?: string;
}

export function ResizablePanel({
  panel,
  children,
  panelSide = "start",
  direction = "horizontal",
  size,
  defaultValue = 280,
  onResize,
  onResizeEnd,
  minSize = 0,
  maxSize = Number.POSITIVE_INFINITY,
  contentMinSize = 0,
  collapsible = false,
  collapsedSize = 0,
  step = 16,
  dividerLabel = "Resize panel",
  className,
  panelClassName,
  dividerClassName,
  style,
  ...props
}: ResizablePanelProps) {
  const root = useRef<HTMLDivElement | null>(null);

  const [extent, setExtent] = useControllableState<number>({
    value: size,
    defaultValue,
    onChange: onResize,
  });

  const getContainerSize = useCallback(() => {
    const node = root.current;
    if (node === null) return 0;
    return direction === "horizontal" ? node.clientWidth : node.clientHeight;
  }, [direction]);

  /** The range the panel may occupy, given the container's measured size. */
  const bounds = useCallback(() => {
    const container = getContainerSize();
    // Without a measurement there is no container to exceed, so the panel's own
    // limits are the whole range — including `Infinity` when the caller set
    // neither, which resolves the arithmetic to "the panel may be any size".
    const ceiling = container > 0 ? Math.min(maxSize, container - contentMinSize) : maxSize;
    return { lower: minSize, upper: Math.max(minSize, ceiling) };
  }, [contentMinSize, getContainerSize, maxSize, minSize]);

  const latest = useRef(extent);
  useEffect(() => {
    latest.current = extent;
  });

  const collapsed = collapsible && extent <= collapsedSize + 0.5;

  const applyExtent = (next: number) => {
    latest.current = next;
    setExtent(next);
  };

  /**
   * A requested size, after the snapping that makes the collapse feel like a
   * collapse.
   *
   * The snap has hysteresis for free: below `minSize` the panel is fully
   * collapsed, so dragging back out has to pass `minSize` again before the panel
   * reappears. That is what stops the panel flickering in and out at the
   * threshold, and it is why this is one comparison and not a threshold
   * constant.
   */
  const resolveExtent = useCallback(
    (requested: number) => {
      const { lower, upper } = bounds();
      if (collapsible && requested < lower) return collapsedSize;
      return Math.min(Math.max(requested, lower), upper);
    },
    [bounds, collapsedSize, collapsible],
  );

  const dragStart = useRef<{ extent: number; coordinate: number } | null>(null);
  const { dragging, handleProps } = useDividerDrag({
    axis: direction === "horizontal" ? "x" : "y",
    getContainerSize,
    onDragStart: (coordinate) => {
      dragStart.current = { extent: latest.current, coordinate };
    },
    // The container's size is deliberately unused: a pixel delta stays a pixel
    // delta whether or not the container could be measured. The container only
    // ever subtracts the content's minimum from the ceiling, so an unmeasured
    // container narrows nothing and the drag works with no layout engine at all.
    onDrag: (coordinate) => {
      const start = dragStart.current;
      if (start === null) return;
      // `growSign`: the pointer moving right/down only grows the panel when the
      // panel is on the leading side. With `panelSide="end"` the divider is on
      // the panel's other edge, so every pointer direction reverses.
      const growSign = panelSide === "start" ? 1 : -1;
      applyExtent(resolveExtent(start.extent + (coordinate - start.coordinate) * growSign));
    },
    onDragEnd: () => {
      dragStart.current = null;
      onResizeEnd?.(latest.current);
    },
  });

  const orientation = separatorOrientation(direction);
  const growSign = panelSide === "start" ? 1 : -1;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = dividerKeyAction(event.key, { step, orientation, growSign });
    if (action === null) return;
    event.preventDefault();

    const { lower, upper } = bounds();
    switch (action.kind) {
      case "move":
        applyExtent(resolveExtent(latest.current + action.delta));
        break;
      case "min":
        // Home means "as small as this panel goes", and for a collapsible panel
        // that is shut. A floor the keyboard cannot reach is a floor half the
        // users cannot reach.
        applyExtent(collapsible ? collapsedSize : resolveExtent(lower));
        break;
      case "max":
        applyExtent(resolveExtent(upper));
        break;
      case "reset":
        applyExtent(resolveExtent(defaultValue));
        break;
    }
  };

  // `flexBasis` and not `width`: the panel is a flex item on whichever axis it
  // occupies, and the same three declarations describe it in both directions.
  const panelStyle = { flexBasis: `${extent}px`, flexGrow: 0, flexShrink: 0 };

  const contentElement = (
    <div
      key="content"
      data-slot="resizable-panel-content"
      className="min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      {children}
    </div>
  );

  const panelElement = (
    <div
      key="panel"
      data-slot="resizable-panel-panel"
      data-state={collapsed ? "collapsed" : "expanded"}
      // A collapsed panel still contains its focusable children; at zero width
      // they are invisible but a Tab away. `inert` takes the subtree out of both
      // the tab order and the accessibility tree, which is the only correct
      // thing to do with content that is not on screen.
      inert={collapsed ? true : undefined}
      className={cn(
        "min-h-0 min-w-0 overflow-hidden",
        direction === "horizontal" ? "h-full" : "w-full",
        panelClassName,
      )}
      style={panelStyle}
    >
      {panel}
    </div>
  );

  const dividerElement = (
    <div
      key="divider"
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={dividerLabel}
      // Pixels here, and pixels in `aria-valuenow` — the same unit the caller
      // passes in and persists. A percentage of a container whose far edge the
      // user cannot see would be a number that means nothing to them.
      aria-valuenow={Math.round(extent)}
      aria-valuemin={Math.round(minSize)}
      aria-valuemax={Number.isFinite(maxSize) ? Math.round(maxSize) : undefined}
      data-slot="resizable-panel-divider"
      data-dragging={dragging ? "" : undefined}
      {...handleProps}
      onKeyDown={onKeyDown}
      onDoubleClick={() => applyExtent(resolveExtent(defaultValue))}
      className={cn(
        "group relative flex shrink-0 touch-none items-center justify-center",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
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
  );

  return (
    <div
      ref={root}
      data-slot="resizable-panel"
      data-direction={direction}
      data-panel-side={panelSide}
      data-dragging={dragging ? "" : undefined}
      className={cn(
        "flex min-h-0 min-w-0",
        direction === "horizontal" ? "flex-row" : "flex-col",
        dragging && "select-none",
        className,
      )}
      style={style}
      {...props}
    >
      {/* DOM order follows the visual order rather than the other way round.
          There is no `order` CSS here on purpose: an element placed by `order`
          sits in the wrong place in the tab sequence and in the reading order,
          and "the sidebar moved" is exactly when that is noticed. */}
      {panelSide === "start"
        ? [panelElement, dividerElement, contentElement]
        : [contentElement, dividerElement, panelElement]}
    </div>
  );
}
