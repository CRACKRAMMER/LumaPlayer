import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { KeyboardEvent as ReactKeyboardEvent, Ref } from "react";

import {
  VirtualList,
  anchorAt,
  buildLayout,
  heightOfIndex,
  indexAtOffset,
  offsetOfIndex,
  resolveScrollTop,
  scrollTopToReveal,
  windowForRange,
} from "./virtual-list";
import type { VirtualWindow } from "./virtual-list";

/**
 * Tests for the windowing arithmetic, and for the list that draws it.
 *
 * The arithmetic is tested directly, as a table of cases, because that is where
 * the bugs are: an off-by-one renders a blank strip for one frame, and a scroll
 * anchor that resolves half a row out moves the list under the user's eye.
 * Neither is visible in a jsdom assertion about the DOM, and both are trivial to
 * state as "offset 250 is row 4".
 *
 * The component tests use the `height` prop rather than measuring, because jsdom
 * has no layout engine: `getBoundingClientRect` is all zeros, so every measured
 * row height would be zero and the measured path is not something these tests
 * can exercise honestly. What they check instead is everything the props
 * determine — which rows exist, what they announce about themselves, and where
 * focus goes.
 *
 * Rows are identified by their text and their structure by role, because
 * `listitem` has no accessible name from its contents — the accname spec does
 * not compute one — so `getByRole("listitem", { name })` matches nothing and
 * would quietly test the wrong thing.
 */

/** Equal heights, the common case: every row 50px. */
const EVEN = buildLayout([50, 50, 50, 50, 50, 50, 50, 50, 50, 50]);

/** Ragged heights, for the searches that are only interesting when rows differ. */
const RAGGED = buildLayout([100, 30, 30, 200, 20]);

describe("buildLayout", () => {
  it("prefix-sums the heights, with a final offset for the total", () => {
    expect(RAGGED.offsets).toEqual([0, 100, 130, 160, 360, 380]);
    expect(RAGGED.count).toBe(5);
    expect(RAGGED.totalHeight).toBe(380);
  });

  it("has a layout for an empty list, so every offset is answerable", () => {
    const empty = buildLayout([]);
    expect(empty).toEqual({ count: 0, offsets: [0], totalHeight: 0 });
    expect(offsetOfIndex(empty, 0)).toBe(0);
    expect(heightOfIndex(empty, 0)).toBe(0);
  });

  it("treats a negative height as zero, keeping the offsets monotonic", () => {
    // Every search below assumes non-decreasing offsets; one bad measurement
    // should cost one row its height, not send `indexAtOffset` into a wrong
    // branch for every row after it.
    expect(buildLayout([10, -5, 10]).offsets).toEqual([0, 10, 10, 20]);
  });
});

describe("offsetOfIndex and heightOfIndex", () => {
  it("agree with the prefix sums", () => {
    expect(offsetOfIndex(RAGGED, 3)).toBe(160);
    expect(heightOfIndex(RAGGED, 3)).toBe(200);
    expect(offsetOfIndex(RAGGED, 4)).toBe(360);
    expect(heightOfIndex(RAGGED, 4)).toBe(20);
  });

  it("clamp an out-of-range index to the ends rather than returning nothing", () => {
    expect(offsetOfIndex(RAGGED, -3)).toBe(0);
    expect(offsetOfIndex(RAGGED, 99)).toBe(360);
  });
});

describe("indexAtOffset", () => {
  const cases: readonly [offset: number, expected: number][] = [
    [0, 0],
    [99, 0],
    // A boundary belongs to the row that *starts* there: offset 100 is the top
    // of row 1, not the last pixel of row 0.
    [100, 1],
    [129, 1],
    [130, 2],
    [160, 3],
    [359, 3],
    [360, 4],
    // Past the end clamps to the last row instead of going out of range; a list
    // scrolled past its own end still has to render something.
    [10_000, 4],
  ];

  it.each(cases)("offset %i is inside row %i", (offset, expected) => {
    expect(indexAtOffset(RAGGED, offset)).toBe(expected);
  });

  it("is the *greatest* row starting there, so zero-height rows are skipped", () => {
    // Two rows at offset 0: the first occupies no pixels, so offset 0 is the
    // second. "First match" would put the window one row too early forever.
    const withEmpty = buildLayout([0, 40]);
    expect(indexAtOffset(withEmpty, 0)).toBe(1);
  });

  it("has no answer for an empty list", () => {
    expect(indexAtOffset(buildLayout([]), 0)).toBe(-1);
  });
});

describe("windowForRange", () => {
  const viewportHeight = 200;

  it.each([
    // scrollTop, viewportHeight, expected [start, end)
    [0, 200, [0, 4]],
    [50, 200, [1, 5]],
    [100, 200, [2, 6]],
    [250, 200, [5, 9]],
    // A 500px list in a 200px viewport stops at 300, so the last four rows are
    // 6..9 — row 9's top edge (450) is strictly above 500, which is what makes
    // a row *at* the boundary excluded rather than included.
    [300, 200, [6, 10]],
    // Past the end: clamped to the end, not to the top. A list whose scroll
    // offset is stale must render its tail, not jump its head.
    [9999, 200, [6, 10]],
  ] as const)("scrollTop %i in a %i viewport renders rows %j", (scrollTop, height, expected) => {
    expect(windowForRange(EVEN, { scrollTop, viewportHeight: height })).toEqual({
      start: expected[0],
      end: expected[1],
    });
  });

  it("widens the window by the overscan on both sides", () => {
    // Rows 3..6 are visible at offset 150; two rows of overscan each side makes
    // the window 1..8.
    expect(windowForRange(EVEN, { scrollTop: 150, viewportHeight: 200, overscan: 2 })).toEqual({
      start: 1,
      end: 9,
    });
  });

  it("never runs past the ends of the list when the overscan would", () => {
    expect(windowForRange(EVEN, { scrollTop: 0, viewportHeight: 200, overscan: 100 })).toEqual({
      start: 0,
      end: 10,
    });
  });

  it("renders one row for a viewport that has not been measured yet", () => {
    // Height 0 is the state before the first measurement, and the permanent
    // state in a layout-less environment. An empty window there would be a list
    // that is empty until an observer fires, which on a server render is never.
    expect(windowForRange(EVEN, { scrollTop: 0, viewportHeight: 0 })).toEqual({ start: 0, end: 1 });
  });

  it("has nothing to render for an empty list", () => {
    expect(windowForRange(buildLayout([]), { scrollTop: 0, viewportHeight: 200 })).toEqual({
      start: 0,
      end: 0,
    });
  });

  it("clamps a stale scrollTop to the end of a list that shrank", () => {
    // 400 was a valid offset when there were more rows. The window must describe
    // rows that exist, not an offset nobody can scroll to any more.
    expect(windowForRange(EVEN, { scrollTop: 400, viewportHeight: 200 })).toEqual({
      start: 6,
      end: 10,
    });
  });
});

describe("scrollTopToReveal", () => {
  const viewportHeight = 200;

  it.each([
    // A row already fully visible leaves the scroll alone.
    [1, 0, 0],
    [2, 100, 100],
    // Above the viewport: its top edge becomes the top edge.
    [0, 100, 0],
    // Below the viewport: bottom-aligned — one row of movement, not one screen.
    [4, 100, 180],
    // Taller than the viewport (row 3 is 200px in a 200px viewport, so it can
    // never be fully visible): its top wins, because showing its end would hide
    // the beginning of the row the user just asked to see.
    [3, 0, 160],
  ] as const)("row %i from scrollTop %i needs offset %i", (index, scrollTop, expected) => {
    expect(scrollTopToReveal(RAGGED, index, scrollTop, viewportHeight)).toBe(expected);
  });

  it("leaves the scroll alone for an index that is not a row", () => {
    expect(scrollTopToReveal(RAGGED, -1, 120, viewportHeight)).toBe(120);
    expect(scrollTopToReveal(RAGGED, 99, 120, viewportHeight)).toBe(120);
  });
});

describe("anchorAt and resolveScrollTop", () => {
  const keys = ["a", "b", "c", "d", "e"];

  it("records the row under the top edge and the offset within it", () => {
    expect(anchorAt(RAGGED, keys, 40)).toEqual({ key: "a", offsetWithinRow: 40, scrollTop: 40 });
    expect(anchorAt(RAGGED, keys, 170)).toEqual({ key: "d", offsetWithinRow: 10, scrollTop: 170 });
  });

  it("has no anchor for an empty list", () => {
    expect(anchorAt(buildLayout([]), [], 0)).toBeNull();
  });

  it("puts the anchored row back where it was after rows are prepended", () => {
    // Two rows inserted above: "d" is two rows further down, and the user must
    // not see the list move. This is the case the whole anchor exists for —
    // keeping the offset instead moved the viewport 130px, which is what a
    // player's queue looks like when it loses the user's place on every add.
    const anchor = { key: "d", offsetWithinRow: 10, scrollTop: 170 };
    const grown = buildLayout([100, 30, 100, 30, 30, 200, 20]);
    expect(resolveScrollTop(anchor, grown, 5, 500)).toBe(300);
  });

  it("keeps the offset when the anchored row is gone", () => {
    // Deleting the row you are looking at leaves nothing to pin to. Keeping the
    // offset, clamped, is the least-surprising answer; jumping to the top is the
    // worst one, and it is what a naive "index of the anchored key" produces.
    const anchor = { key: "c", offsetWithinRow: 10, scrollTop: 170 };
    const shrunk = buildLayout([100, 30, 30]);
    expect(resolveScrollTop(anchor, shrunk, -1, 500)).toBe(170);
  });

  it("clamps an offset past the end of a list that got shorter", () => {
    const anchor = { key: "d", offsetWithinRow: 10, scrollTop: 400 };
    expect(resolveScrollTop(anchor, buildLayout([50, 50]), -1, 0)).toBe(0);
  });

  it("clamps the offset within a row that shrank, instead of scrolling past it", () => {
    // "d" was 200px tall and the anchor sat 190px into it. Re-measured at 20px,
    // an un-clamped offset resolves to 350 — the row *after* "d" at the top
    // edge, a jump of a whole screen caused by a measurement the user never
    // asked for. Clamped, the worst case is "d" back at the top edge.
    const anchor = { key: "d", offsetWithinRow: 190, scrollTop: 350 };
    const shrunken = buildLayout([100, 30, 30, 20, 20]);
    expect(resolveScrollTop(anchor, shrunken, 3, 380)).toBe(180);
  });
});

describe("VirtualList", () => {
  const items = Array.from({ length: 1000 }, (_, index) => `Track ${index + 1}`);
  const getKey = (item: string) => item;

  /** What each test is allowed to vary: the props the assertions are about. */
  interface ListProps {
    listItems?: readonly string[];
    onRangeChange?: (window: VirtualWindow) => void;
    onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
    viewportRef?: Ref<HTMLDivElement>;
  }

  /** The list at a fixed row height, which is what makes the numbers exact. */
  const List = ({ listItems = items, ...props }: ListProps) => (
    <VirtualList
      items={listItems}
      getKey={getKey}
      itemHeight={50}
      height={200}
      overscan={0}
      label="Tracks"
      {...props}
    >
      {(item) => item}
    </VirtualList>
  );

  /** The list's scroll container, which is also its `role="list"`. */
  const listRole = () => screen.getByRole("list", { name: "Tracks" });

  /** The text of every rendered row, in order. */
  const rows = () => screen.getAllByRole("listitem").map((row) => row.textContent);

  /**
   * Scrolls the list by writing the offset the way a browser does and letting
   * the element's own `scroll` event carry it in.
   *
   * jsdom has no layout, but it does store `scrollTop`, and the window
   * arithmetic reads nothing else — so the offset a browser would report is
   * exactly the input this reproduces.
   */
  const scrollTo = (list: HTMLElement, offset: number) => {
    act(() => {
      list.scrollTop = offset;
      list.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
  };

  it("renders a window of rows, not the whole list", () => {
    render(<List />);

    // Four 50px rows fill a 200px viewport, and nothing else: a fifth row starts
    // exactly at the fold, which is one pixel past visible.
    expect(rows()).toEqual(["Track 1", "Track 2", "Track 3", "Track 4"]);
  });

  it("announces the real list, not the window", () => {
    render(<List />);

    // The bug this guards against: a reader announcing "list, four items" for a
    // thousand-item library, which is exactly what a virtualised list that
    // omitted `aria-setsize` would say.
    expect(listRole().getAttribute("data-count")).toBe("1000");

    const first = screen.getAllByRole("listitem")[0];
    expect(first?.getAttribute("aria-posinset")).toBe("1");
    expect(first?.getAttribute("aria-setsize")).toBe("1000");
  });

  it("updates `aria-posinset` for the window it is showing", () => {
    // Position, not just size: the fifth *rendered* row of a scrolled list is
    // the 13th *item*, and a reader told otherwise reads the wrong index.
    render(<List />);
    scrollTo(listRole(), 400);

    const first = screen.getAllByRole("listitem")[0];
    expect(first?.getAttribute("aria-posinset")).toBe("9");
    expect(first?.getAttribute("aria-setsize")).toBe("1000");
  });

  it("moves the window as the list is scrolled", () => {
    render(<List />);
    const list = listRole();
    scrollTo(list, 500);

    expect(rows()).toEqual(["Track 11", "Track 12", "Track 13", "Track 14"]);
    expect(list.getAttribute("data-range")).toBe("10:14");
  });

  it("keeps the same row under the top edge when rows are prepended", () => {
    const { rerender } = render(<List />);
    const list = listRole();
    scrollTo(list, 500);
    expect(rows()[0]).toBe("Track 11");

    // Two rows arrive above the viewport. "Track 11" was at the top edge and is
    // still at the top edge: the list absorbed the shift instead of the user.
    rerender(<List listItems={["New A", "New B", ...items]} />);

    expect(rows()[0]).toBe("Track 11");
    expect(list.scrollTop).toBe(600);
  });

  it("is one tab stop, with arrow keys moving through every row", async () => {
    const user = userEvent.setup();
    render(<List />);

    await user.tab();
    expect(document.activeElement?.textContent).toBe("Track 1");

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Track 3");

    // Only the active row is a tab stop; the rest are reachable by the roving
    // tabindex and not by Tab, which is what keeps a 1000-row list one stop.
    expect(screen.getAllByRole("listitem").filter((row) => row.tabIndex === 0)).toHaveLength(1);
  });

  it("scrolls the window to follow focus past its edge", async () => {
    const user = userEvent.setup();
    render(<List />);
    const list = listRole();

    await user.tab();
    await user.keyboard("{PageDown}");

    // Four rows to a page, so the active row is the fifth — below the fold, so
    // the window had to move for it to exist at all. One row of movement, not
    // one screen: the new row lands at the bottom edge.
    expect(document.activeElement?.textContent).toBe("Track 5");
    expect(rows()).toEqual(["Track 2", "Track 3", "Track 4", "Track 5"]);
    expect(list.scrollTop).toBe(50);
  });

  it("jumps to the ends with Home and End", async () => {
    const user = userEvent.setup();
    render(<List />);
    const list = listRole();

    await user.tab();
    await user.keyboard("{End}");

    expect(document.activeElement?.textContent).toBe("Track 1000");
    // The last page of a 1000-row list in a 200px viewport: 1000 * 50 - 200.
    expect(list.scrollTop).toBe(49_800);

    await user.keyboard("{Home}");
    expect(document.activeElement?.textContent).toBe("Track 1");
    expect(list.scrollTop).toBe(0);
  });

  it("reports the rendered window, once per change", () => {
    const onRangeChange = vi.fn();
    const { rerender } = render(<List onRangeChange={onRangeChange} />);

    expect(onRangeChange).toHaveBeenCalledTimes(1);
    expect(onRangeChange).toHaveBeenLastCalledWith({ start: 0, end: 4 });

    // A re-render that does not move the window must not report one: a caller
    // prefetching from this would otherwise fetch the same page on every frame.
    rerender(<List onRangeChange={onRangeChange} />);
    expect(onRangeChange).toHaveBeenCalledTimes(1);
  });

  it("measures nothing in fixed-height mode", () => {
    // The observer is the stub from `scripts/test-setup.ts`, so this asserts the
    // absence of the subscription rather than its effect: a fixed-height list
    // knows its heights before the first paint, and an observer per row would
    // buy nothing.
    const observe = vi.spyOn(globalThis.ResizeObserver.prototype, "observe");
    render(<List />);

    expect(observe).not.toHaveBeenCalled();
    observe.mockRestore();
  });

  it("hands the scrolling element to the caller's ref", () => {
    let node: HTMLDivElement | null = null;
    render(
      <List
        viewportRef={(element) => {
          node = element;
        }}
      />,
    );

    expect(node).toBe(listRole());
  });

  it("lets a caller's key handler claim a key first", async () => {
    const user = userEvent.setup();
    const onKeyDown = vi.fn((event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowDown") event.preventDefault();
    });

    render(<List onKeyDown={onKeyDown} />);

    await user.tab();
    await user.keyboard("{ArrowDown}");

    expect(onKeyDown).toHaveBeenCalled();
    // The row that prevented the default keeps focus: a row with its own
    // keyboard behaviour must not also have the list move under it.
    expect(document.activeElement?.textContent).toBe("Track 1");
  });

  it("renders an empty list without inventing a row", () => {
    render(<List listItems={[]} />);

    expect(listRole().getAttribute("data-count")).toBe("0");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });
});
