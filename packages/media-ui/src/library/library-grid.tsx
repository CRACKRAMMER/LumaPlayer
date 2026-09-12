/*
 * The scrollable body of a library: a virtualised grid or list of items.
 *
 * ## Why the chunking happens here and not in CSS
 *
 * `@luma/ui`'s `VirtualList` virtualises *rows*. It measures a row, caches that
 * height under the row's key and renders only the rows inside the viewport plus
 * an overscan. It knows nothing about columns, and it must not: a grid that
 * handed it flat items and drew them with `grid-template-columns` would tell the
 * list that every item is one row, and the list would then position row 40 at
 * forty item-heights while the browser had laid it out at eight. The scroll
 * position and the content would disagree by a factor of the column count.
 *
 * So the flat list is grouped into rows first, by `rowsOf` in
 * `src/lib/library-model.ts`, and the list virtualises those. The grouping is a
 * pure function and is tested as one, which is the only way it can be tested at
 * all: jsdom has no layout engine, so "which items are on row 7" is a question
 * no amount of rendering here can answer.
 *
 * ## Why the row height is a parameter
 *
 * A grid row's height depends on the column width, which depends on the
 * container, which is measured by the browser. This component cannot know it, so
 * it takes `rowHeight` and passes it on as `estimatedItemHeight` — a guess that
 * `VirtualList` corrects as rows mount. The list presentation has no such
 * problem: its rows are a fixed height, so it takes the exact `itemHeight` path
 * where nothing is ever measured and the scroll position is fixed from the first
 * paint.
 */

import { Fragment } from "react";

import { VirtualList, cn } from "@luma/ui";

import { LIBRARY_ROW_HEIGHT } from "./list-row";
import { DEFAULT_GRID_COLUMNS, rowsOf } from "../lib/library-model";

import type { ComponentProps, ReactNode } from "react";
import type { LibraryPresentation } from "../lib/library-model";

/**
 * The height assumed for a grid row before the browser has measured one.
 *
 * A poster at a fifth of a 1280px window is 256px wide and, at a 2:3 ratio,
 * 384px tall, plus a caption — but the window may be 700px or 2560px wide, so
 * any single number here is wrong for somebody. It only has to be close: this
 * value decides how far the list scrolls on the first frame and how many rows
 * the overscan renders, and it is corrected the moment a real row measures
 * itself. A value that is far too small is the one bad case — the list
 * under-renders rows and flashes empty space — so it errs towards too tall.
 */
export const DEFAULT_GRID_ROW_HEIGHT = 360;

export interface LibraryGridProps<Item> extends Omit<ComponentProps<"div">, "children"> {
  readonly items: readonly Item[];
  readonly getKey: (item: Item, index: number) => string;
  /** Renders one item. Receives its index in the flat list, not in its row. */
  readonly children: (item: Item, index: number) => ReactNode;
  readonly presentation?: LibraryPresentation;
  /** Covers per row in the grid presentation. Ignored by the list. */
  readonly columns?: number;
  /** Assumed grid row height, before measurement. */
  readonly rowHeight?: number;
  /**
   * The viewport height in pixels.
   *
   * Omitted, `VirtualList` measures its own container with a `ResizeObserver`.
   * A caller that already knows the height should pass it: it avoids a frame at
   * zero height, and it is the only way the window arithmetic can run where
   * there is no layout engine to measure.
   */
  readonly height?: number;
  /** Accessible name for the scrolling region. */
  readonly label?: string;
}

export function LibraryGrid<Item>({
  items,
  getKey,
  children,
  presentation = "grid",
  columns = DEFAULT_GRID_COLUMNS,
  rowHeight = DEFAULT_GRID_ROW_HEIGHT,
  height,
  label,
  className,
  ...props
}: LibraryGridProps<Item>) {
  const isList = presentation === "list";
  const perRow = isList ? 1 : columns;

  const rows = rowsOf(items, perRow, getKey);

  return (
    <div
      {...props}
      data-slot="library-grid"
      data-presentation={presentation}
      // `w-full`, and not decoration.
      //
      // A virtualised view has no content until it knows how wide it is: the
      // window is a function of the box, and until the box has a width there is
      // nothing to decide how many covers fit in a row. As a *block* that is
      // free — a block child fills its parent. As a flex item it is not: a flex
      // item is sized to its content along the main axis, and this one's content
      // is row divs inside an absolutely-positioned list, which measures zero.
      // So a grid placed in any flex row collapses to nothing, invisibly,
      // because there is no content to be missing.
      //
      // The height is still the caller's — a component that guessed its own
      // height would be a component with an opinion about the layout it is in.
      // The width is not a guess: it is the box it was given.
      className={cn("w-full", className)}
    >
      <VirtualList
        items={rows}
        getKey={(row) => row.key}
        // On the list path the height is exact, so the fast path is taken and
        // no row is ever measured. On the grid path it is a guess.
        {...(isList
          ? { itemHeight: LIBRARY_ROW_HEIGHT }
          : { estimatedItemHeight: rowHeight })}
        {...(height === undefined ? {} : { height })}
        {...(label === undefined ? {} : { label })}
        className={cn("h-full w-full")}
      >
        {(row) => (
          <div
            // The template is built from a number, not from data: `rowsOf` has
            // already floored it to at least 1, so the worst a bad `columns`
            // value can do is render one cover per row. Nothing a media file
            // contains reaches this string.
            style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
            className={isList ? "flex flex-col" : "grid gap-3 p-1"}
          >
            {row.items.map((item, offset) => (
              <Fragment key={getKey(item, row.start + offset)}>
                {children(item, row.start + offset)}
              </Fragment>
            ))}
          </div>
        )}
      </VirtualList>
    </div>
  );
}
