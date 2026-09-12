/*
 * A library item as a row in a list.
 *
 * ## Why this is not `PosterCard` with a different class name
 *
 * The two differ in what they can show, not in how they look. A row has a fixed
 * height — that is what lets it be virtualised with `itemHeight` rather than
 * `estimatedItemHeight`, and a fixed height is worth a great deal: heights are
 * known before the first paint, so no row is ever measured and the scroll
 * position cannot shift as rows mount. A row also has columns: the duration and
 * the size line up down the right edge, which is the reason to choose a list
 * over a grid in the first place. A card has a cover at its own aspect ratio and
 * no columns to align to.
 *
 * What the two *do* share is the accessibility-critical part — which element
 * receives the click, and whether the keyboard can reach it — and that lives in
 * `ItemActionShell` in `poster-card.tsx`, defined once.
 *
 * ## The trust boundary
 *
 * Same as the card: the title, the subtitle and the facts line are strings from
 * a container or a filename (§ 66), handed to React as children and escaped
 * there. The artwork URL goes on an `<img src>` and nowhere else.
 */

import { Progress } from "@luma/ui";

import { ArtworkPlaceholder, ItemActionShell } from "./poster-card";

import type { ReactNode } from "react";
import type { LibraryItemView } from "../lib/library-model";

/**
 * The row's height in pixels.
 *
 * This is the value a caller passes to `VirtualList` as `itemHeight` and the
 * value the row styles itself with, from the same constant — a hand-written
 * `h-[72px]` in the class list would be a second copy of the number that could
 * silently disagree, and the symptom of a disagreement is a list that scrolls
 * to the wrong place, which looks like a bug in the virtualiser.
 *
 * 72px is a two-line row of small text with a thumbnail beside it.
 */
export const LIBRARY_ROW_HEIGHT = 72;

/** Space between the row's edges and its 56px thumbnail. */
const ROW_PADDING = 8;

/**
 * The thumbnail's box.
 *
 * Derived from the row height rather than fixed, so a caller who changes the row
 * height gets a thumbnail that still fits inside it. `aspect-square` is what
 * keeps a cover from being stretched when the artwork's own ratio differs.
 */
const THUMBNAIL_SIZE = LIBRARY_ROW_HEIGHT - ROW_PADDING * 2;

export interface LibraryListRowProps {
  readonly item: LibraryItemView;
  readonly onSelect?: (id: string) => void;
  readonly href?: string;
  /** Actions for this row — a menu trigger, a favourite toggle. */
  readonly actions?: ReactNode;
}

export function LibraryListRow({ item, onSelect, href, actions }: LibraryListRowProps) {
  return (
    <ItemActionShell
      id={item.id}
      href={href}
      onSelect={onSelect}
      style={{ height: LIBRARY_ROW_HEIGHT }}
      className="flex w-full items-center gap-3 rounded-control px-2 text-left hover:bg-surface-hover"
    >
      <div
        style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
        className="shrink-0 overflow-hidden rounded-control bg-surface-hover"
      >
        {item.artworkUrl === undefined ? (
          <ArtworkPlaceholder kind={item.kind} />
        ) : (
          <img
            alt=""
            src={item.artworkUrl}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-text">{item.title}</span>
        <FactsLine subtitle={item.subtitle} meta={item.metaLabel} />
        {item.resume !== undefined && (
          <Progress
            value={item.resume.fraction}
            max={1}
            // See the note in `poster-card.tsx`: the text beside this bar is
            // what a screen reader should read, and a list of these would
            // otherwise be a column of unlabelled percentages.
            aria-hidden="true"
          />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {item.missing && <span className="text-xs text-danger">Missing</span>}
        {item.resumeLabel !== undefined && (
          <span className="text-xs text-text-subtle">{item.resumeLabel}</span>
        )}
        <span className="text-xs tabular-nums text-text-muted">{item.durationLabel}</span>
        {actions}
      </div>
    </ItemActionShell>
  );
}

/**
 * The second line, assembled from whichever parts exist.
 *
 * Rendered as nothing at all when both are absent, rather than as an empty
 * element: an empty span still occupies a line box in some layouts and still
 * costs a node in a list that renders fifty thousand of them.
 */
function FactsLine({
  subtitle,
  meta,
}: {
  readonly subtitle: string | undefined;
  readonly meta: string | undefined;
}) {
  if (subtitle === undefined && meta === undefined) return null;
  return (
    <span className="truncate text-xs text-text-muted">
      {[subtitle, meta].filter(isPresent).join(" · ")}
    </span>
  );
}

/**
 * Drop the holes from a list of optional strings.
 *
 * A type predicate rather than `filter(Boolean)`: the standard library types
 * `Boolean` as a predicate over `unknown`, so it narrows nothing and the joined
 * array stays `(string | undefined)[]`. That happens to be harmless here, and
 * is exactly the kind of "happens to be harmless" that stops being harmless
 * after the next edit.
 */
function isPresent(value: string | undefined): value is string {
  return value !== undefined;
}
