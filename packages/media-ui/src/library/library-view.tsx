/*
 * The library screen: one of four states, and the switch that picks one.
 *
 * ## Why the state is a union and not four booleans
 *
 * A library screen has four things it can be showing — a first load, nothing at
 * all, a failure, or items — and any two of them are mutually exclusive. Spelled
 * as `loading`/`error`/`items`/`isEmpty` flags, the impossible combinations are
 * representable (`loading && error`, `items.length > 0 && isEmpty`) and every
 * consumer has to guess which flag wins. Spelled as a discriminated union, the
 * compiler refuses to let a consumer read `items` without first proving it is in
 * the `ready` case, and this component's `switch` cannot silently fall through to
 * a blank screen when a state is added.
 *
 * The union is built by `libraryState`, which also owns the precedence between
 * the flags a data layer actually hands back — including the case that matters
 * most, a refresh running over items that are already on screen. See the note
 * there.
 *
 * ## What each state is made of
 *
 * Every one of them comes from `@luma/ui`: `Skeleton` for the load, `EmptyState`
 * for both nothing and failure, `Button` for the retry. This file makes no
 * loading spinner, no empty illustration and no button of its own — a package
 * with a second empty state has two empty states that will disagree within a
 * release.
 *
 * The skeleton is `aria-hidden` by design, so the announcement for a loading
 * region is made here, on the region: `aria-busy` plus a status line. That
 * division is `Skeleton`'s own documented contract — the component standing in
 * for the list cannot name the list.
 */

import { Button, EmptyState, Skeleton, cn } from "@luma/ui";

import { DEFAULT_GRID_ROW_HEIGHT, LibraryGrid } from "./library-grid";
import { LibraryListRow, LIBRARY_ROW_HEIGHT } from "./list-row";
import { PosterCard } from "./poster-card";
import {
  DEFAULT_GRID_COLUMNS,
  type LibraryItemView,
  type LibraryLoadState,
  type LibraryPresentation,
} from "../lib/library-model";

import type { ComponentProps, ReactNode } from "react";

/**
 * How many placeholder cards a first load draws.
 *
 * Eight fills a wide window's first two rows at the default column count and
 * leaves a narrow one scrolling, which is enough to read as "content is coming"
 * without promising a quantity. A count derived from the column count would be
 * a promise about the result set, made by a component that has not seen it.
 */
const SKELETON_CARD_COUNT = 8;

/** The copy an empty library shows when the caller supplies none. */
const DEFAULT_EMPTY_TITLE = "Your library is empty";
const DEFAULT_EMPTY_DESCRIPTION =
  "Add a folder and everything Luma finds in it will appear here, ready to play.";

/** The heading an error shows when the caller supplies no message. */
const DEFAULT_ERROR_TITLE = "This library could not be loaded";

export interface LibraryViewProps extends Omit<ComponentProps<"div">, "children" | "onSelect"> {
  readonly state: LibraryLoadState<LibraryItemView>;
  /** Called with an item's id when it is chosen. */
  readonly onSelect?: (id: string) => void;
  /** Renders each item as a link to this URL instead of a button. */
  readonly getHref?: (item: LibraryItemView) => string;
  readonly presentation?: LibraryPresentation;
  readonly columns?: number;
  readonly rowHeight?: number;
  /** Viewport height. Omitted, the grid measures its own container. */
  readonly height?: number;
  /** Accessible name of the list. */
  readonly label?: string;
  /** Overrides for the empty state. */
  readonly emptyTitle?: ReactNode;
  readonly emptyDescription?: ReactNode;
  /** The way out of an empty library — a link to add a folder, usually. */
  readonly emptyAction?: ReactNode;
  /**
   * Retry the failed load. Rendered as a button only when the state says the
   * failure is retryable, so a permanent failure does not offer an action that
   * cannot work.
   */
  readonly onRetry?: () => void;
}

export function LibraryView({
  state,
  onSelect,
  getHref,
  presentation = "grid",
  columns = DEFAULT_GRID_COLUMNS,
  rowHeight = DEFAULT_GRID_ROW_HEIGHT,
  height,
  label,
  emptyTitle = DEFAULT_EMPTY_TITLE,
  emptyDescription = DEFAULT_EMPTY_DESCRIPTION,
  emptyAction,
  onRetry,
  className,
  ...props
}: LibraryViewProps) {
  switch (state.status) {
    case "loading":
      return (
        <div
          {...props}
          data-slot="library-view"
          data-status="loading"
          aria-busy="true"
          // Clipped rather than sized to its content: a skeleton taller than
          // the region it stands in for would make the page scroll, and then
          // jump back when the real, shorter content arrived.
          className={cn("overflow-hidden", className)}
          style={height === undefined ? undefined : { height }}
        >
          {/* `Skeleton` is `aria-hidden`, so this is the announcement for the
              whole region. `role="status"` and not `alert`: a load that is
              proceeding normally must not interrupt what the user is doing. */}
          <p role="status" className="sr-only">
            Loading your library
          </p>
          <SkeletonGrid columns={columns} presentation={presentation} rowHeight={rowHeight} />
        </div>
      );

    case "empty":
      return (
        <div {...props} data-slot="library-view" data-status="empty" className={className}>
          <EmptyState
            // `h2`, not the default paragraph: an empty library is the content
            // of the screen, so it belongs in the document outline.
            titleAs="h2"
            title={emptyTitle}
            description={emptyDescription}
            {...(emptyAction === undefined ? {} : { action: emptyAction })}
          />
        </div>
      );

    case "error":
      return (
        <div {...props} data-slot="library-view" data-status="error" className={className}>
          <EmptyState
            titleAs="h2"
            title={DEFAULT_ERROR_TITLE}
            // The message is whatever the data layer said went wrong — a scan
            // error, a failed read, a permission problem. It is untrusted text
            // in the sense that it comes from outside this package, and it is
            // rendered as a React child like every other string here.
            description={state.message}
            {...(state.retryable && onRetry !== undefined
              ? {
                  action: (
                    <Button variant="secondary" onClick={onRetry}>
                      Try again
                    </Button>
                  ),
                }
              : {})}
          />
        </div>
      );

    case "ready":
      return (
        <LibraryGrid
          {...props}
          items={state.items}
          getKey={(item) => item.id}
          presentation={presentation}
          columns={columns}
          rowHeight={rowHeight}
          label={label}
          className={className}
          {...(height === undefined ? {} : { height })}
        >
          {(item) => (
            <ItemSurface
              item={item}
              presentation={presentation}
              onSelect={onSelect}
              href={getHref?.(item)}
            />
          )}
        </LibraryGrid>
      );
  }
}

/**
 * One item, as whichever surface the presentation calls for.
 *
 * Split out so the `ready` branch reads as a list of what it renders rather
 * than as two inline component trees. It is not exported: the presentation is
 * the caller's choice and the surface is this package's, and a caller who could
 * pick the surface directly would be choosing it independently of the
 * presentation the grid is laying out.
 */
function ItemSurface({
  item,
  presentation,
  onSelect,
  href,
}: {
  readonly item: LibraryItemView;
  readonly presentation: LibraryPresentation;
  readonly onSelect: ((id: string) => void) | undefined;
  readonly href: string | undefined;
}) {
  if (presentation === "list") {
    return (
      <LibraryListRow
        item={item}
        {...(onSelect === undefined ? {} : { onSelect })}
        {...(href === undefined ? {} : { href })}
      />
    );
  }
  return (
    <PosterCard
      item={item}
      {...(onSelect === undefined ? {} : { onSelect })}
      {...(href === undefined ? {} : { href })}
    />
  );
}

/**
 * The shapes a first load draws, laid out like the content that will replace it.
 *
 * Laid out like the content on purpose: a skeleton whose geometry differs from
 * the real thing *is* the layout shift it was meant to prevent, and a grid of
 * placeholder cards that arrives at a different column count than the grid that
 * follows reads as a glitch. The column count and the row geometry are the same
 * values the real grid gets, and `LibraryGrid` is not used here because there
 * are no items to virtualise — the list is a handful of boxes and virtualising
 * eight of them would cost more than drawing them.
 */
function SkeletonGrid({
  columns,
  presentation,
  rowHeight,
}: {
  readonly columns: number;
  readonly presentation: LibraryPresentation;
  readonly rowHeight: number;
}) {
  const isList = presentation === "list";
  // The same guard `rowsOf` applies, so the skeleton and the grid it stands in
  // for cannot disagree about how many cells go in a row.
  const perRow = isList
    ? 1
    : Number.isFinite(columns)
      ? Math.max(1, Math.floor(columns))
      : DEFAULT_GRID_COLUMNS;
  // The cells flow into rows of `perRow` by themselves, so there is no chunking
  // step here — a grid container with a fixed column count wraps its children.
  const cells = Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => index);

  return (
    <div
      className="grid gap-3 p-1"
      style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
    >
      {cells.map((index) => (
        <Skeleton
          key={index}
          shape="block"
          className="w-full"
          style={{ height: isList ? LIBRARY_ROW_HEIGHT : rowHeight }}
        />
      ))}
    </div>
  );
}
