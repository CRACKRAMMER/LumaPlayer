/*
 * A poster card: one library item, as a cover with a caption under it.
 *
 * ## The element is a button, or it is a link, and never a div
 *
 * A card that is a `<div onClick>` is the single most common keyboard-accessibility
 * bug in a media grid: it cannot be reached by Tab, it cannot be activated by
 * Enter or Space, and it reports itself to a screen reader as a group with a
 * click handler. The two honest shapes are a `<button type="button">` for an
 * action the app performs and an `<a href>` for a navigation, so this component
 * renders whichever the caller asked for by passing `onSelect` or `href`. Both
 * are focusable and activatable by the keyboard with no handler of ours — which
 * is the point: a card that needs `onKeyDown` is a card that got the element
 * wrong.
 *
 * `href` is a plain string, not a router. This package may not import routing
 * (`eslint.config.js`, `NO_PLATFORM_IMPORTS`), and it does not need to: an
 * anchor with a real `href` is also the only version that supports middle-click,
 * "open in new tab" and the browser's own link context menu.
 *
 * ## What the pixels are allowed to be
 *
 * The title, the subtitle and the metadata line all come from a container a
 * stranger produced, or from a filename on disk (§ 66). They are rendered as
 * React children, which escapes them; there is no `dangerouslySetInnerHTML` here
 * and no raw-HTML escape hatch anywhere in this package. The artwork URL goes on
 * an `<img src>` and nowhere else — never into a `style`, never into a handler.
 *
 * ## The alternates
 *
 * `ArtworkPlaceholder` is exported because the cover slot is the same idea in
 * three places — this card, the list row, the detail header — and three
 * different drawings of "no cover" is how a package starts looking like three
 * packages. It is a shape, not an image: the kind's initial letter on a surface.
 * A spinner or a broken-image glyph would say "something is wrong"; a missing
 * cover is not wrong, it is just missing, and for an audio file with no embedded
 * art it is the normal case.
 */

import { Progress, cn } from "@luma/ui";

import type { ComponentProps, CSSProperties, ReactNode } from "react";
import type { LibraryItemKindView, LibraryItemView } from "../lib/library-model";

/**
 * Cover proportions, per kind.
 *
 * Named rather than written inline because the aspect ratio is the one thing
 * that makes a grid of mixed media look deliberate: posters are portrait,
 * albums and photographs are square, and a grid that forced one ratio on all
 * three would either letterbox every album or crop the top off every poster.
 */
const COVER_ASPECT: Readonly<Record<LibraryItemKindView, string>> = {
  video: "aspect-2/3",
  audio: "aspect-square",
  image: "aspect-square",
};

/** What an item with no cover shows instead, by kind. */
const PLACEHOLDER_INITIAL: Readonly<Record<LibraryItemKindView, string>> = {
  video: "V",
  audio: "A",
  image: "I",
};

/** The focus ring, spelled out here because a card is not a `Button`. */
const CARD_FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export interface PosterCardProps extends Omit<ComponentProps<"div">, "onSelect" | "children"> {
  readonly item: LibraryItemView;
  /** Called with the item's id when the card is activated. */
  readonly onSelect?: (id: string) => void;
  /** Renders the card as a link instead of a button. */
  readonly href?: string;
  /** Overlay in the cover's corner — a favourite mark, a menu trigger. */
  readonly overlay?: ReactNode;
}

export function PosterCard({
  item,
  onSelect,
  href,
  overlay,
  className,
  ...props
}: PosterCardProps) {
  const body = (
    <>
      <div
        className={cn(
          "relative w-full overflow-hidden rounded-panel bg-surface-hover",
          COVER_ASPECT[item.kind],
        )}
      >
        {item.artworkUrl === undefined ? (
          <ArtworkPlaceholder kind={item.kind} />
        ) : (
          <img
            // `alt=""` on purpose. The title is the very next thing in the same
            // control, so a description here would make a screen reader read
            // the item's name twice; an empty alt is how you say "decorative"
            // rather than "the author forgot".
            alt=""
            src={item.artworkUrl}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        )}

        {/* Sits on the artwork, so it carries its own scrim rather than
            inheriting whatever the cover happens to look like behind it. */}
        <span className="absolute right-1.5 bottom-1.5 rounded-pill bg-(--player-overlay) px-1.5 py-0.5 text-xs tabular-nums text-(--player-control-foreground)">
          {item.durationLabel}
        </span>
        {overlay}
      </div>

      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-text">{item.title}</span>
        {item.subtitle !== undefined && (
          <span className="truncate text-xs text-text-muted">{item.subtitle}</span>
        )}
        {item.metaLabel !== undefined && (
          <span className="truncate text-xs text-text-subtle">{item.metaLabel}</span>
        )}
      </div>

      {item.resume !== undefined && item.resumeLabel !== undefined && (
        <div className="flex flex-col gap-1">
          <Progress
            value={item.resume.fraction}
            max={1}
            // Hidden from assistive technology, and this is deliberate rather
            // than lazy: the *text* below carries the same fact in a form a
            // screen reader can use ("Resume from 42:18"), while a grid of
            // fifty cards would otherwise announce fifty unlabelled
            // percentages. The bar is the visual echo of the line underneath
            // it, and nothing is lost by hiding the echo.
            aria-hidden="true"
          />
          <span className="truncate text-xs text-text-muted">{item.resumeLabel}</span>
        </div>
      )}

      {item.missing && (
        <span className="text-xs text-danger">
          File not found
          {/* The visual marker is the colour, which a screen reader cannot see
              and a colour-blind user may not either. This is the same fact in
              words, for the accessible name only. */}
          <span className="sr-only"> — the last scan could not find this file</span>
        </span>
      )}
      {item.favourite && (
        <span className="text-xs text-text-subtle">
          <span aria-hidden="true">★</span>
          <span className="sr-only">Favourite</span>
        </span>
      )}
    </>
  );

  return (
    <div {...props} className={className}>
      <ItemActionShell
        id={item.id}
        href={href}
        onSelect={onSelect}
        className="flex w-full flex-col gap-2 rounded-panel text-left"
      >
        {body}
      </ItemActionShell>
    </div>
  );
}

export interface ItemActionShellProps {
  /** The item this control acts on, passed straight to `onSelect`. */
  readonly id: string;
  readonly href?: string;
  readonly onSelect?: (id: string) => void;
  readonly className?: string;
  /**
   * Inline style, for the one caller whose geometry is arithmetic.
   *
   * The list row sizes itself from `LIBRARY_ROW_HEIGHT` so that the height it
   * paints and the height it reports to `VirtualList` cannot disagree, and a
   * value computed at runtime has to arrive as a style rather than as a class.
   */
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}

/**
 * The button-or-link decision, made once for every item surface.
 *
 * Exported because the card, the list row and the search result all need the
 * same answer, and the answer is an accessibility decision rather than a
 * styling one: get it wrong in a copy and one surface in the app becomes
 * unreachable by keyboard, in a way no test of the other two would notice.
 * Sharing it means the choice has one definition and one place to change.
 *
 * The keydown handling `@luma/ui`'s `Button` carries is not needed: `<button>`
 * fires `click` for both Enter and Space natively, and `<a href>` fires it for
 * Enter. A `div` would need both handlers, which is exactly why there is no
 * `div` branch.
 */
export function ItemActionShell({
  id,
  href,
  onSelect,
  className,
  style,
  children,
}: ItemActionShellProps) {
  // `onClick` only when there is a handler: an `<a href>` with an `onClick` that
  // also ran for a middle-click would navigate *and* select.
  const onClick = onSelect === undefined ? undefined : () => onSelect(id);

  if (href !== undefined) {
    return (
      <a href={href} onClick={onClick} className={cn(CARD_FOCUS, className)} style={style}>
        {children}
      </a>
    );
  }

  return (
    <button type="button" onClick={onClick} className={cn(CARD_FOCUS, className)} style={style}>
      {children}
    </button>
  );
}

/**
 * The drawing that stands in for a cover.
 *
 * A letter on a surface rather than a picture glyph. It is not pretending to be
 * an image, it is not a state the user needs to act on, and it is the same
 * silhouette for every item of that kind — which is what makes a grid of
 * coverless files read as "these are videos" instead of as a wall of identical
 * broken-image icons.
 */
export function ArtworkPlaceholder({
  kind,
  className,
}: {
  readonly kind: LibraryItemKindView;
  readonly className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex size-full items-center justify-center bg-surface-hover text-text-subtle",
        className,
      )}
    >
      <span className="text-2xl font-medium tracking-tight opacity-60">
        {PLACEHOLDER_INITIAL[kind]}
      </span>
    </div>
  );
}
