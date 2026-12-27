/*
 * The play queue.
 *
 * ## Why this is presentational
 *
 * It takes entries and callbacks, not a `PlayerController`. Three reasons, in
 * increasing order of importance:
 *
 *  - It can be rendered in a test, a story or a showcase with no engine, no
 *    element and no media;
 *  - `@luma/player-core`'s queue is a frozen contract, and a view that reads it
 *    directly is a view that has to change when the contract does — whereas a
 *    structural prop type is satisfied by it and by anything shaped like it;
 *  - the *rules* of the queue are not here. Where a reorder lands, whether
 *    `next` wraps, what a repeat mode means — all of that is the queue's, and a
 *    view that re-derived any of it would be a second implementation of the
 *    rules that drifts from the first. This component decides only which row is
 *    marked current and where a "move up" button sits.
 *
 * ## Keyboard operation, and why every row is a real button
 *
 * `onSelect` is wired to a `<button>`, and the reorder and remove controls are
 * `<button>`s. A `div` with `onClick` is not operable from the keyboard without
 * re-implementing Enter, Space, focus management and the focus ring, and it is
 * not announced as a control at all. Nested buttons are invalid HTML, which is
 * why the row is a flex container holding sibling buttons rather than one
 * button wrapping the others — the whole-row-clickable pattern has to be built
 * out of siblings for exactly this reason.
 *
 * ## The virtualiser
 *
 * A queue can be a whole album, a whole season, or a folder of thousands of
 * files, and the list is built on `@luma/ui`'s `VirtualList` so that a
 * thousand-entry queue costs the same as a five-entry one. `itemHeight` is given
 * rather than estimated: these rows are one line of title plus one line of
 * subtitle, always the same height, and a fixed height means the window never
 * shifts as rows mount. A fixed default also works in jsdom. Drawers can opt
 * into the virtualiser’s ResizeObserver by passing height="fill".
 */

import { Button, EmptyState, VirtualList, cn } from "@luma/ui";
import { formatClock } from "@luma/shared";

import { UNTITLED_TRACK } from "./now-playing";

import type { ReactNode } from "react";

/**
 * One queue entry, as this view needs it.
 *
 * Structural, and deliberately a subset: `@luma/player-core`'s `QueueEntry`
 * carries a `source` and an optional `duration`, and it is assignable to this
 * without a cast because it has every field named here. A caller with its own
 * shape gets the same deal.
 */
export interface QueueEntryView {
  readonly id: string;
  readonly title?: string;
  /** A second line — the artist, the album, the episode number. */
  readonly subtitle?: string;
  /** Known length in seconds. `undefined` while the media has not been probed. */
  readonly duration?: number;
}

/**
 * The row height, in pixels, and the list's default viewport.
 *
 * Both are design values, not measurements: the row is one title line plus one
 * subtitle line at the design system's type scale, and the viewport is tall
 * enough to show six of them — enough to make the list read as a list rather
 * than as a slot machine. Named because `VirtualList` needs them as numbers and
 * a bare `56` in a prop is exactly the magic number the brief forbids.
 */
const QUEUE_ROW_HEIGHT = 56;
const QUEUE_VIEWPORT_HEIGHT = 336;
/** Rows painted beyond the viewport. Four, matching the design system's default. */
const QUEUE_OVERSCAN = 4;

interface QueueLabels {
  readonly untitled: string;
  readonly playing: string;
  readonly moveUp: (title: string) => string;
  readonly moveDown: (title: string) => string;
  readonly remove: (title: string) => string;
}

const defaultLabels: QueueLabels = {
  untitled: UNTITLED_TRACK,
  playing: "Playing",
  moveUp: (title) => `Move ${title} up`,
  moveDown: (title) => `Move ${title} down`,
  remove: (title) => `Remove ${title} from the queue`,
};

export interface QueueViewProps {
  readonly labels?: QueueLabels;
  readonly entries: readonly QueueEntryView[];
  /** The entry being played, or `null` when nothing has been started. */
  readonly currentId: string | null;
  /** Called when a row is chosen. Omit it and rows are not clickable at all. */
  readonly onSelect?: (id: string) => void;
  readonly onRemove?: (id: string) => void;
  /**
   * Called to move an entry to a new position in the list.
   *
   * An absolute index rather than a delta. A delta would have to be applied to
   * whatever index the view believed the entry had, and the view's belief is a
   * frame behind the queue's — which is how "move up" ends up swapping the wrong
   * two entries when it is pressed twice quickly.
   */
  readonly onMove?: (id: string, toIndex: number) => void;
  /** The list's viewport height. Defaults to about six rows. */
  readonly height?: number | "fill";
  /** Accessible name of the list. Defaults to "Play queue". */
  readonly label?: string;
  /** What to show instead of the list when the queue is empty. */
  readonly emptyState?: ReactNode;
  readonly className?: string;
}

export function QueueView({
  entries,
  currentId,
  onSelect,
  onRemove,
  onMove,
  height = QUEUE_VIEWPORT_HEIGHT,
  labels = defaultLabels,
  label = "Play queue",
  emptyState,
  className,
}: QueueViewProps) {
  const isEmpty = entries.length === 0;

  return (
    /*
     * The wrapper is not decoration. `VirtualList` spreads a caller's props onto
     * its root *after* its own, so a `data-slot` passed to it would overwrite the
     * design system's `data-slot="virtual-list"` — quietly breaking anything that
     * queries the list by its own name. Marking the surface this component owns
     * means owning an element, and it also gives the empty and non-empty
     * branches the same shape, so a caller styling `[data-slot="queue-view"]`
     * does not have their rule stop applying the moment the queue fills up.
     */
    <div
      data-slot="queue-view"
      data-empty={isEmpty ? "true" : undefined}
      className={cn("min-w-0", height === "fill" && "h-full", className)}
    >
      {isEmpty ? (
        // `EmptyState` from the design system, never a hand-rolled one. The
        // action is the caller's, because what an empty queue should offer
        // depends on where the queue is — "Browse your library" on a music
        // screen, "Add a file" on a player with nothing loaded.
        <div className="p-4">
          {emptyState ?? (
            <EmptyState
              title="Nothing in the queue"
              description="Tracks you add will line up here, in the order they will play."
            />
          )}
        </div>
      ) : (
        <VirtualList
          items={entries}
          getKey={(entry) => entry.id}
          itemHeight={QUEUE_ROW_HEIGHT}
          {...(height === "fill" ? { className: "h-full" } : { height })}
          overscan={QUEUE_OVERSCAN}
          interactiveRows
          label={label}
        >
          {(entry, index) => (
            <QueueRow
              entry={entry}
              labels={labels}
              index={index}
              count={entries.length}
              isCurrent={entry.id === currentId}
              onSelect={onSelect}
              onRemove={onRemove}
              onMove={onMove}
            />
          )}
        </VirtualList>
      )}
    </div>
  );
}

interface QueueRowProps {
  readonly labels: QueueLabels;
  readonly entry: QueueEntryView;
  readonly index: number;
  readonly count: number;
  readonly isCurrent: boolean;
  readonly onSelect: ((id: string) => void) | undefined;
  readonly onRemove: ((id: string) => void) | undefined;
  readonly onMove: ((id: string, toIndex: number) => void) | undefined;
}

function QueueRow({
  labels,
  entry,
  index,
  count,
  isCurrent,
  onSelect,
  onRemove,
  onMove,
}: QueueRowProps) {
  const title = entry.title?.trim() ? entry.title : labels.untitled;
  const subtitle = entry.subtitle?.trim();
  const duration = entry.duration;

  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span data-slot="queue-row-title" title={title} className="truncate text-sm text-text">
          {title}
        </span>
        {isCurrent || subtitle ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-text-muted">
            {isCurrent && (
              <span data-slot="queue-row-marker" className="shrink-0 font-medium text-accent">
                {labels.playing}
              </span>
            )}
            {subtitle && <span className="truncate">{subtitle}</span>}
          </span>
        ) : null}
      </span>
      {duration !== undefined ? (
        // `formatClock` from `@luma/shared` handles the non-finite case itself,
        // rendering its `--:--` placeholder for a live or unprobed entry — so
        // there is no branch here and no chance of the string "Infinity" on a
        // row.
        <span className="ml-auto shrink-0 text-xs tabular-nums text-text-subtle">
          {formatClock(duration)}
        </span>
      ) : null}
    </>
  );

  return (
    <div
      data-slot="queue-row"
      data-current={isCurrent ? "true" : undefined}
      // `aria-current` and not a selected/checked state: the current entry is
      // where playback is, which is a position in a sequence rather than a
      // choice in a set. "Playing" as visible text is added below, because a
      // colour alone is not an indicator for anyone.
      aria-current={isCurrent ? "true" : undefined}
      className={cn(
        "flex h-full items-center gap-0.5 px-1",
        isCurrent ? "bg-accent/10" : "bg-transparent",
      )}
    >
      {onSelect !== undefined ? (
        <button
          type="button"
          onClick={() => onSelect(entry.id)}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 rounded-control px-2 py-1.5",
            "outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus-ring",
          )}
        >
          {body}
        </button>
      ) : (
        // No handler means no button. A button that does nothing when pressed is
        // a worse answer than a plain row: it takes focus, it is announced as a
        // control, and it lies.
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5">{body}</div>
      )}

      {onMove !== undefined && count > 1 ? (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            disabled={index === 0}
            title={labels.moveUp(title)}
            aria-label={labels.moveUp(title)}
            onClick={() => onMove(entry.id, index - 1)}
          >
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m6 15 6-6 6 6" />
            </svg>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            disabled={index === count - 1}
            title={labels.moveDown(title)}
            aria-label={labels.moveDown(title)}
            onClick={() => onMove(entry.id, index + 1)}
          >
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </Button>
        </>
      ) : null}
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          className="hover:text-danger"
          title={labels.remove(title)}
          aria-label={labels.remove(title)}
          onClick={() => onRemove(entry.id)}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            aria-hidden="true"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M6 18 18 6" />
          </svg>
        </Button>
      )}
    </div>
  );
}
