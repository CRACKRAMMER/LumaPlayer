import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ComponentProps,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  Ref,
  UIEvent as ReactUIEvent,
} from "react";

import { cn } from "../../lib/cn";

/**
 * A windowed list for media libraries, which are the one list in this app that
 * is allowed to be long.
 *
 * ## What it renders, and what a screen reader hears
 *
 * Only the rows near the viewport are in the DOM, and that is the whole point —
 * but a list that is five rows long to a screen reader is a bug, not a
 * tradeoff. Three things make the virtualised list announce the real one:
 *
 *  1. Every rendered row carries `aria-posinset` and `aria-setsize`, so the row
 *     that is drawn is announced as "item 4 271 of 12 000" rather than as the
 *     only child of a list.
 *  2. The list is a real `role="list"` with a real label, and the positioning
 *     wrapper between them is `role="presentation"` so it is not a level in the
 *     tree that means nothing.
 *  3. Rows are reachable by keyboard: the list keeps a *roving tabindex* — one
 *     tab stop for the whole list, arrow keys moving the active row — and moving
 *     the active row past the edge of the window moves the window with it. That
 *     is what makes every row reachable even though only a few exist at a time,
 *     and it is why the active index is real state rather than a CSS hover.
 *
 * Without (3) the accessibility story would be "the rows that happen to be
 * rendered"; with it, traversal is complete in both directions.
 *
 * ## What it supports
 *
 *  - **Fixed-height rows** (`itemHeight`): exact arithmetic, no measurement, no
 *    observers. The right choice for the common case — a list of media rows is
 *    usually a list of identical media rows — and the one to reach for by
 *    default.
 *  - **Variable heights** (`estimatedItemHeight` plus measurement): the first
 *    paint of an unseen region uses the estimate, and the true height is applied
 *    when the row mounts. Content *below* a corrected row shifts down; content
 *    above never does, because the corrections are folded into the scroll offset
 *    that keeps the anchored row pinned to the top edge.
 *  - **A stable scroll position across changes.** What is kept is the row at the
 *    top edge of the viewport, by key — not the scroll offset, which is a
 *    number that means something different the moment a row is inserted above
 *    it. Prepend two rows and the same row stays under your eye; delete the
 *    anchored row and the offset is kept, clamped, because there is nothing
 *    better to pin to and jumping to the top is worse.
 *  - Rows with zero height, and lists whose items change identity entirely
 *    between renders.
 *
 * ## What it deliberately does not support
 *
 *  - **Horizontal windowing.** Rows are the unit. A horizontally scrolling row
 *    of thousands of thumbnails is a different component.
 *  - **Sticky or grouped headers.** The index space is flat, one row per item.
 *    Sections need a *second* index space over the headers, and doing that badly
 *    is worse than not doing it.
 *  - **Bottom-anchored lists** (chat-style: stay pinned to the end as items
 *    arrive). The anchor is the top edge, and pinning to the bottom is a
 *    different rule for what to keep stable, not a flag on this one.
 *  - **Measurement in a layout-less environment.** Row heights come from
 *    `getBoundingClientRect` and a `ResizeObserver`; where neither reports
 *    anything (jsdom, a hidden container) rows keep their estimated height.
 *    That is why `height` is a prop: pass it and the window is fully determined
 *    by data the component was given, and none of this needs a browser to test.
 *
 * ## The pure part
 *
 * Everything that decides *which rows are rendered and where* is a plain
 * function below, taking the layout and the scroll offset as arguments. The
 * component is the thin part that reads those numbers out of the DOM, which is
 * the arrangement that lets the arithmetic — where the bugs actually live — be
 * tested with a table of cases rather than with a browser.
 */

export interface VirtualLayout {
  readonly count: number;
  /** `offsets[i]` is the top of row `i`; `offsets[count]` is the total height. */
  readonly offsets: readonly number[];
  readonly totalHeight: number;
}

export interface VirtualWindow {
  /** First rendered row, inclusive. */
  readonly start: number;
  /** Last rendered row, exclusive. */
  readonly end: number;
}

/**
 * The offset of every row, from the heights.
 *
 * A prefix sum, rebuilt whenever the heights change. Rebuilding is O(n) where
 * scrolling is O(log n), and that is the right trade: heights change when a row
 * mounts, which is a handful of times while scrolling through a region, and
 * binary-searching a live prefix tree instead would be more machinery than the
 * difference is worth at the sizes this app scrolls through.
 */
export function buildLayout(heights: readonly number[]): VirtualLayout {
  const offsets: number[] = new Array<number>(heights.length + 1);
  let total = 0;

  for (let index = 0; index < heights.length; index += 1) {
    offsets[index] = total;
    // A negative height is a caller's arithmetic error somewhere; treating it as
    // zero keeps the offsets monotonic, which every search below assumes.
    total += Math.max(0, heights[index] ?? 0);
  }
  offsets[heights.length] = total;

  return { count: heights.length, offsets, totalHeight: total };
}

export function offsetOfIndex(layout: VirtualLayout, index: number): number {
  if (layout.count === 0) return 0;
  const clamped = Math.min(Math.max(index, 0), layout.count - 1);
  return layout.offsets[clamped] ?? 0;
}

export function heightOfIndex(layout: VirtualLayout, index: number): number {
  if (layout.count === 0) return 0;
  const clamped = Math.min(Math.max(index, 0), layout.count - 1);
  return (layout.offsets[clamped + 1] ?? 0) - (layout.offsets[clamped] ?? 0);
}

/**
 * The row a given offset falls inside: the greatest index whose top is at or
 * above it.
 *
 * "Greatest", not "first", and the difference is zero-height rows — with two
 * rows starting at 0, the offset 0 is inside the *second* one, because the first
 * occupies no pixels. Offsets before the start and past the end return the first
 * and last rows rather than nothing: every caller wants a row, and clamping is
 * the answer that keeps a scrolled-past-the-end list rendering its tail.
 */
export function indexAtOffset(layout: VirtualLayout, offset: number): number {
  if (layout.count === 0) return -1;

  let low = 0;
  let high = layout.count - 1;
  let found = 0;

  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((layout.offsets[middle] ?? 0) <= offset) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found;
}

/** The greatest index whose top is strictly above `bound`, or `-1`. */
function lastIndexBelow(layout: VirtualLayout, bound: number): number {
  let low = 0;
  let high = layout.count - 1;
  let found = -1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((layout.offsets[middle] ?? 0) < bound) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found;
}

/**
 * Which rows to render for a viewport at `scrollTop`, including `overscan` rows
 * on each side.
 *
 * The overscan is not an optimisation. A row that is one pixel below the fold is
 * a row the user reaches by moving the wheel once, and mounting it during the
 * scroll that reveals it is a frame of white. Rendering it slightly early costs
 * a few invisible rows of DOM.
 *
 * `scrollTop` past the end is clamped to the end rather than trusted: a list that
 * shrank under a scroll offset that was valid a moment ago must not compute a
 * window past its own last row.
 */
export function windowForRange(
  layout: VirtualLayout,
  options: { scrollTop: number; viewportHeight: number; overscan?: number },
): VirtualWindow {
  if (layout.count === 0) return { start: 0, end: 0 };

  const { viewportHeight, overscan = 0 } = options;
  const maxScrollTop = Math.max(0, layout.totalHeight - viewportHeight);
  const top = Math.min(Math.max(options.scrollTop, 0), maxScrollTop);
  const bottom = top + Math.max(viewportHeight, 0);

  const first = indexAtOffset(layout, top);
  // At least the row under the top edge: a viewport of zero height (measuring
  // has not happened yet) still has to render something, or the list is empty
  // until an observer fires.
  const last = Math.max(first, lastIndexBelow(layout, bottom));

  return {
    start: Math.max(0, first - overscan),
    end: Math.min(layout.count, last + 1 + overscan),
  };
}

/**
 * The scroll offset that brings a row into view, or the current one.
 *
 * Two rules, and the second is the one worth stating:
 *
 *  - A row above the viewport is revealed by its top edge.
 *  - A row below it is revealed by its *bottom* edge, which is the smallest
 *    movement that shows the row — arrowing down from row 4 to row 5 moves the
 *    viewport by one row, not by a whole screen. Aligning instead to the top
 *    edge is a legal answer (the row does end up visible) and the wrong one: at
 *    the bottom of a list it is the difference between scrolling and paging.
 *
 * `Math.min` is what makes a row taller than the viewport behave: its top edge
 * is the smaller of the two candidates, so the beginning of the long row — the
 * part the user just asked to see — wins over its end. No row can be fully
 * visible in that case, and showing its end is the answer that hides the most.
 */
export function scrollTopToReveal(
  layout: VirtualLayout,
  index: number,
  scrollTop: number,
  viewportHeight: number,
): number {
  if (index < 0 || index >= layout.count) return scrollTop;

  const top = offsetOfIndex(layout, index);
  const bottom = top + heightOfIndex(layout, index);

  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewportHeight) {
    return Math.max(0, Math.min(top, bottom - viewportHeight));
  }
  return scrollTop;
}

/**
 * The row at the top edge of the viewport.
 *
 * A key and an offset *within* that key's row, rather than an index: an index
 * survives an items change meaning something different, and the whole point of
 * this structure is that the row the user is looking at does not.
 *
 * `scrollTop` is carried along only so that there is an answer when the row is
 * gone.
 */
export interface ScrollAnchor {
  readonly key: string;
  readonly offsetWithinRow: number;
  readonly scrollTop: number;
}

export function anchorAt(
  layout: VirtualLayout,
  keys: readonly string[],
  scrollTop: number,
): ScrollAnchor | null {
  const offset = Math.max(scrollTop, 0);
  const index = indexAtOffset(layout, offset);
  if (index === -1) return null;

  const key = keys[index];
  if (key === undefined) return null;

  return { key, offsetWithinRow: offset - offsetOfIndex(layout, index), scrollTop: offset };
}

/**
 * The scroll offset that puts the anchored row back where it was.
 *
 * This is the function that makes the list feel like a list instead of a
 * spreadsheet: called after the items or the heights changed, it answers "same
 * row, same place" — which is what a prepend, a filter that removed rows above
 * the viewport, or a measured correction of a row above the viewport all need.
 *
 * Three degenerate cases, all answered by keeping the old offset rather than
 * guessing: the anchored row is gone, the offset lands past the end of a list
 * that shrank, or the row shrank out from under the offset within it.
 */
export function resolveScrollTop(
  anchor: ScrollAnchor,
  layout: VirtualLayout,
  newIndex: number,
  maxScrollTop: number,
): number {
  const limit = Math.max(maxScrollTop, 0);
  const fallback = Math.min(Math.max(anchor.scrollTop, 0), limit);

  if (newIndex < 0 || newIndex >= layout.count) return fallback;

  // `offsetWithinRow` is clamped to the row's *new* height: a row that got
  // shorter must not scroll its own successor into the top edge, which is what
  // an un-clamped offset would do.
  const within = Math.min(Math.max(anchor.offsetWithinRow, 0), heightOfIndex(layout, newIndex));
  return Math.min(Math.max(offsetOfIndex(layout, newIndex) + within, 0), limit);
}

/** Both refs, on one node. */
function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref !== null && ref !== undefined) ref.current = value;
}

function sameAnchor(a: ScrollAnchor | null, b: ScrollAnchor | null): boolean {
  if (a === null || b === null) return a === b;
  return a.key === b.key && Math.abs(a.offsetWithinRow - b.offsetWithinRow) < 0.5;
}

/** Half a pixel: less than that is float noise from a fractional row height. */
const EPSILON = 0.5;

export interface VirtualListProps<Item> extends Omit<
  ComponentProps<"div">,
  "children" | "onChange" | "ref"
> {
  items: readonly Item[];
  /**
   * A stable, unique identity per item. It is what survives a reorder — the
   * scroll anchor, the React key, and the height cache are all keyed by it — so
   * an index or a random value here puts the wrong row's height on the wrong
   * row. React will also warn about duplicates; the height cache will not.
   */
  getKey: (item: Item, index: number) => string;
  /** Renders one row's contents, inside the element the list positions. */
  children: (item: Item, index: number) => ReactNode;
  /**
   * Every row is this tall, so nothing has to be measured. The fast path, and
   * the exact one: heights are known before the first paint, and the window
   * never shifts as rows mount.
   */
  itemHeight?: number;
  /**
   * The height to assume for a row that has not been measured — a guess that is
   * corrected on mount, not a constraint. 48px is a row with a thumbnail and a
   * line of text under it, which is most of what this app lists.
   */
  estimatedItemHeight?: number;
  /**
   * The viewport height in pixels. When omitted the component measures its own
   * container with a `ResizeObserver`.
   *
   * It is a prop for two reasons: the measured path cannot run on a server or in
   * jsdom, and the window arithmetic can then be exercised without a layout
   * engine at all.
   */
  height?: number;
  /** Rows rendered beyond the viewport on each side. */
  overscan?: number;
  /** Accessible name of the list. */
  label?: string;
  /** Called when the rendered window changes — for analytics, or for prefetching. */
  onRangeChange?: (window: VirtualWindow) => void;
  /**
   * Set when each rendered row already contains its own interactive controls
   * (such as `<button>`s in a play queue). Omits `tabIndex` on the outer
   * `listitem` wrapper and moves arrow-key focus directly to the row's first
   * enabled button, avoiding nested tab stops.
   */
  interactiveRows?: boolean;
  /** The scrolling element. */
  viewportRef?: Ref<HTMLDivElement>;
}

export function VirtualList<Item>({
  items,
  getKey,
  children,
  itemHeight,
  estimatedItemHeight = 48,
  height,
  overscan = 4,
  label,
  onRangeChange,
  interactiveRows = false,
  className,
  style,
  viewportRef,
  // Not spread through: the list's own scroll and key handling is what keeps the
  // anchor, the window and focus agreeing with each other, so a caller's handler
  // is called *as well* rather than instead.
  onScroll: onScrollProp,
  onKeyDown: onKeyDownProp,
  ...props
}: VirtualListProps<Item>) {
  const scroll = useRef<HTMLDivElement | null>(null);
  const [measuredViewport, setMeasuredViewport] = useState(0);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [anchor, setAnchor] = useState<ScrollAnchor | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  /** Set by the keyboard, consumed by the effect below that moves focus. */
  const pendingFocus = useRef<number | null>(null);

  const keys = useMemo(() => items.map((item, index) => getKey(item, index)), [items, getKey]);
  const indexByKey = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);

  const heightsForItems = useMemo(
    () =>
      itemHeight === undefined ? keys.map((key) => heights.get(key) ?? estimatedItemHeight) : null,
    [estimatedItemHeight, heights, itemHeight, keys],
  );

  const layout = useMemo(
    () => buildLayout(heightsForItems ?? keys.map(() => itemHeight ?? 0)),
    [heightsForItems, itemHeight, keys],
  );

  const viewportHeight = height ?? measuredViewport;
  const maxScrollTop = Math.max(0, layout.totalHeight - viewportHeight);

  /**
   * The scroll offset is *derived*, not stored.
   *
   * The stored thing is the anchor — which row is under the top edge and how far
   * into it — and the offset is recomputed from it against the current layout
   * every render. That is what makes the three hard cases the same case: a row
   * inserted above, a row below that measured taller than its estimate, and a
   * row above that measured taller than its estimate all change the layout under
   * a fixed anchor, and all three resolve to "put that row back where it was".
   *
   * A `scrollTop` field updated by an effect would have to do this arithmetic
   * anyway, one render later, and would paint the wrong rows in between.
   */
  const scrollTop =
    anchor === null
      ? 0
      : resolveScrollTop(anchor, layout, indexByKey.get(anchor.key) ?? -1, maxScrollTop);

  const range = windowForRange(layout, { scrollTop, viewportHeight, overscan });

  const activeRow = layout.count === 0 ? -1 : Math.min(Math.max(activeIndex, 0), layout.count - 1);

  /**
   * Measure a row on mount, and again whenever the browser says it resized.
   *
   * Both happen outside React's render: a ref callback runs in the commit phase,
   * and a `ResizeObserver` callback is its own task. Neither is an effect that
   * sets state, so neither costs a second render for every row that appears.
   *
   * The zero guard is not defensive noise: with no layout engine every row
   * measures 0, and taking that as a real height collapses the entire list to
   * nothing.
   */
  const measureRow = useCallback((node: HTMLDivElement | null) => {
    if (node === null) return;
    const key = node.dataset.key;
    if (key === undefined) return;

    const apply = () => {
      const measured = node.getBoundingClientRect().height;
      if (measured <= 0) return;
      setHeights((previous) => {
        if (Math.abs((previous.get(key) ?? 0) - measured) < EPSILON) return previous;
        const next = new Map(previous);
        next.set(key, measured);
        return next;
      });
    };

    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const setScrollNode = useCallback(
    (node: HTMLDivElement | null) => {
      scroll.current = node;
      assignRef(viewportRef, node);
      if (node === null || typeof ResizeObserver === "undefined") return;

      // Only when the caller has not told us the height: a caller that passes
      // `height` has decided, and measuring anyway would be a subscription that
      // contradicts a prop.
      if (height !== undefined) return;

      const measure = () => setMeasuredViewport(node.clientHeight);
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    },
    [height, viewportRef],
  );

  const applyScroll = (value: number) => {
    const target = Math.min(Math.max(value, 0), maxScrollTop);
    const node = scroll.current;
    if (node !== null) node.scrollTop = target;
    // The anchor is updated in the same breath as the DOM, so the two never
    // disagree about where the list is — which is the state the effect below
    // checks before it corrects anything.
    setAnchor(anchorAt(layout, keys, target));
  };

  const onScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    onScrollProp?.(event);
    const node = event.currentTarget;
    // Our own programmatic scroll echoing back: the anchor already describes
    // this position, and re-deriving it would be a render per frame for nothing.
    if (Math.abs(node.scrollTop - scrollTop) < EPSILON) return;
    const next = anchorAt(layout, keys, node.scrollTop);
    setAnchor((previous) => (sameAnchor(previous, next) ? previous : next));
  };

  /**
   * The one place the DOM's scroll offset is written on React's behalf.
   *
   * It refuses to write when the DOM has moved on without us — the user scrolled
   * and the event has not been delivered yet — because that is precisely the
   * case where correcting would yank the list back under their finger. The
   * anchor's recorded offset is how that is detected: it is the position the DOM
   * was at when we last agreed with it.
   */
  useEffect(() => {
    const node = scroll.current;
    if (node === null) return;
    const agreed = anchor?.scrollTop ?? 0;
    if (Math.abs(node.scrollTop - agreed) > EPSILON) return;
    if (Math.abs(node.scrollTop - scrollTop) <= EPSILON) return;
    node.scrollTop = scrollTop;
  });

  /** The window was recomputed; a caller listening gets told once per change. */
  const reportedRange = useRef("");
  useEffect(() => {
    const signature = `${range.start}:${range.end}`;
    if (reportedRange.current === signature) return;
    reportedRange.current = signature;
    onRangeChange?.(range);
  });

  /**
   * Focus after the render that mounted the row.
   *
   * `preventScroll` is load-bearing: the browser's own scroll-into-view knows
   * nothing about this component's offsets and would fight it, so the window is
   * moved by `applyScroll` in the same key press and the browser is told to stay
   * out of it.
   */
  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const row = scroll.current?.querySelector<HTMLElement>(
      `[data-slot="virtual-list-row"][data-index="${index}"]`,
    );
    if (!row) return;
    if (interactiveRows) {
      const target =
        row.querySelector<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']") ?? row;
      target.focus({ preventScroll: true });
    } else {
      row.focus({ preventScroll: true });
    }
  });

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    onKeyDownProp?.(event);
    // A caller that has already claimed the key wins: a row with its own
    // keyboard behaviour (a checkbox, a nested list) is the common case here, and
    // "the list moved too" is how that gets broken.
    if (event.defaultPrevented) return;
    if (layout.count === 0 || activeRow === -1) return;

    const rowsPerPage = Math.max(
      1,
      Math.floor(viewportHeight / Math.max(1, heightOfIndex(layout, activeRow))),
    );

    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = Math.min(layout.count - 1, activeRow + 1);
        break;
      case "ArrowUp":
        next = Math.max(0, activeRow - 1);
        break;
      case "PageDown":
        next = Math.min(layout.count - 1, activeRow + rowsPerPage);
        break;
      case "PageUp":
        next = Math.max(0, activeRow - rowsPerPage);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = layout.count - 1;
        break;
      default:
        return;
    }

    // The list owns these keys while a row has focus; without this the page
    // scrolls under the row on every arrow press.
    event.preventDefault();
    if (next === activeRow) return;

    const reveal = scrollTopToReveal(layout, next, scrollTop, viewportHeight);
    if (Math.abs(reveal - scrollTop) > EPSILON) applyScroll(reveal);

    setActiveIndex(next);
    pendingFocus.current = next;
  };

  const rows: ReactNode[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    const item = items[index];
    const key = keys[index];
    if (item === undefined || key === undefined) continue;

    rows.push(
      <div
        key={key}
        // Measurement is off in fixed-height mode: the height is already known,
        // and an observer per row would be a subscription buying nothing.
        ref={itemHeight === undefined ? measureRow : undefined}
        role="listitem"
        data-slot="virtual-list-row"
        data-index={index}
        data-key={key}
        // The two attributes that make a windowed list announce the whole list.
        aria-posinset={index + 1}
        aria-setsize={layout.count}
        // Roving tabindex: the active row is the list's tab stop, and the arrow
        // keys move it. When `interactiveRows` is true, rows carry their own
        // focusable buttons so the wrapper avoids creating a redundant tab stop.
        tabIndex={interactiveRows ? undefined : index === activeRow ? 0 : -1}
        onFocus={() => setActiveIndex(index)}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          // A transform, not `top`: the compositor moves it without a layout
          // pass, and this is the property that changes on every scroll frame.
          transform: `translateY(${offsetOfIndex(layout, index)}px)`,
        }}
      >
        {children(item, index)}
      </div>,
    );
  }

  return (
    <div
      ref={setScrollNode}
      role="list"
      aria-label={label}
      data-slot="virtual-list"
      data-count={layout.count}
      data-range={`${range.start}:${range.end}`}
      className={cn("relative overflow-y-auto overscroll-contain", className)}
      style={height === undefined ? style : { ...style, height }}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      {...props}
    >
      <div
        // `presentation`, so the positioning wrapper is not a level between the
        // list and its items in the accessibility tree — a list whose items are
        // owned by an unlabelled generic div is a list a screen reader may not
        // announce as one.
        role="presentation"
        data-slot="virtual-list-canvas"
        style={{ position: "relative", height: layout.totalHeight }}
      >
        {rows}
      </div>
    </div>
  );
}
