import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/cn";

export interface EmptyStateProps extends Omit<ComponentProps<"div">, "title"> {
  /**
   * The mark above the title. The icon *component*, not an element — the same
   * contract as `IconButton`, so one convention covers the package.
   */
  icon?: LucideIcon;
  /** What is missing, in the user's words: "Your library is empty". */
  title: ReactNode;
  /** What they can do about it, or why it is empty. */
  description?: ReactNode;
  /**
   * The way out — and whatever the caller needs it to be.
   *
   * A node rather than a rendered `<Button>`, because the honest answer differs
   * per screen and the difference is not cosmetic: an empty library's action
   * navigates (so it is a link, and middle-click and "open in new tab" work), a
   * scan's action opens a dialog (a button), and a search result's action is
   * sometimes two things. A component that renders its own button picks one of
   * those for every caller and gets it wrong on the other two.
   */
  action?: ReactNode;
  /**
   * The element the title renders as. Defaults to a paragraph.
   *
   * Not a heading by default: the level an empty state belongs at is a property
   * of where it is mounted — an `h2` in a panel, an `h3` inside a card — and a
   * component that guesses puts two `h2`s in a row in the document outline.
   * A caller whose empty state *is* the content of a screen asks for one.
   */
  titleAs?: "h2" | "h3" | "p";
}

/**
 * The "nothing here yet" screen.
 *
 * Centred, quiet, and deliberately without a fixed size: it is used for an empty
 * library, a search with no results, a folder that has not been scanned, and a
 * failed load, and the surrounding layout decides how much room it gets. Every
 * string is the caller's, because "No tracks" and "No results for “bowie”" are
 * not the same sentence and a design system cannot write either.
 *
 * The icon is decoration — `aria-hidden`, no name. A screen reader that reads
 * "music note, Your library is empty" has been given the same information twice,
 * once of it in a vocabulary only sighted users have.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  titleAs = "p",
  className,
  ...props
}: EmptyStateProps) {
  const Title = titleAs;

  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center justify-center gap-3 px-6 py-12 text-center",
        className,
      )}
      {...props}
    >
      {Icon ? (
        <span
          data-slot="empty-state-icon"
          className="flex size-12 shrink-0 items-center justify-center rounded-panel bg-surface-hover text-text-subtle"
        >
          <Icon aria-hidden="true" className="size-6" />
        </span>
      ) : null}

      <Title className="text-base font-medium text-text">{title}</Title>

      {description ? <p className="max-w-sm text-sm text-text-muted">{description}</p> : null}

      {action ? (
        <div
          data-slot="empty-state-action"
          // Wraps: two buttons and a small screen is the normal case, and
          // `justify-center` inside a centred column keeps them centred once
          // they do.
          className="mt-1 flex flex-wrap items-center justify-center gap-2"
        >
          {action}
        </div>
      ) : null}
    </div>
  );
}
