import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";
import { IconButton } from "../button/icon-button";

/**
 * The chrome the overlays in this directory share.
 *
 * Three of them are one component. `Dialog`, `Drawer` and `BottomSheet` differ
 * only in where the panel sits and which edge it slides from; everything hard
 * about any of them — trapping focus, restoring it to the trigger on close,
 * closing on Escape, hiding the page behind the scrim, wiring `aria-modal` —
 * is Radix's and is identical across all three. Written separately that is
 * three copies of the same wiring and three chances for one copy to drift, so
 * the presentation is a value and the rest is written once, here.
 *
 * The floating overlays share less than that, but they share this: they float
 * above a page rather than sitting in it, which is what `--color-surface-elevated`
 * is for and what `--color-overlay` puts behind them. `floatingSurface` is that
 * recipe; each of them adds its own padding and radius on top.
 *
 * Nothing in this file casts a shadow, and the omission is deliberate. The token
 * set defines no shadow token, so a component reaching for Tailwind's `shadow-lg`
 * would be spending `rgb(0 0 0 / 0.1)` — a colour no theme can reach and no
 * override can retune. Depth in Luma comes from the elevated surface and its
 * border, both of which a theme owns.
 */

/**
 * The panel recipe for the overlays that point at something.
 *
 * A tooltip, a popover and a menu are the same object seen at three sizes:
 * something small, above the page, next to whatever asked for it. They take
 * `--color-surface-elevated` rather than `--color-surface` because they are not
 * in the page — `--color-surface` is a card's surface, and a menu painted with
 * it looks like a card that happens to be floating.
 */
export const floatingSurface = cn(
  // No radius here, and that is not an oversight: `cn` merges on the property
  // prefix, and `rounded-control`/`rounded-panel` are values tailwind-merge has
  // never been taught, so stacking the two leaves both classes in the string and
  // lets the stylesheet decide. Each overlay below names the one it wants.
  "z-50 border border-border bg-surface-elevated text-sm text-text shadow-lg outline-none",
  "max-h-(--radix-popper-available-height) overflow-y-auto",
  // The enter transition is `@starting-style`, and it is why nothing below is
  // keyed off `data-state`. Radix mounts the content with `data-state="open"`
  // already on it, so there is no state *change* for a transition to run on —
  // a `data-[state=open]:` class would simply always apply. `@starting-style`
  // describes the values the element is treated as having held at the instant
  // it was inserted, which is the only style change CSS ever sees here.
  //
  // There is no exit animation, as a deliberate stop rather than an oversight.
  // Radix keeps a closing element mounted for exactly as long as it animates,
  // and it decides that by reading `animation-name` off the element: a
  // *transition* is not consulted, because the element would have to still be
  // in the tree for one to have somewhere to run. An exit therefore needs
  // `@keyframes`, and keyframes belong to whoever owns a stylesheet — the app's
  // `styles.css`, not this package. So the panel leaves as fast as the scrim.
  "scale-100 transition-[opacity,scale] duration-(--motion-normal)",
  "starting:scale-95 starting:opacity-0",
);

/**
 * The parts of a menu.
 *
 * Here rather than in `dropdown-menu.tsx` because `context-menu.tsx` is the same
 * menu with a different trigger, and the two files would otherwise hold two
 * copies of these strings that agree until someone restyles an item in one of
 * them. They are class names rather than components because the parts they dress
 * come from two different Radix packages — `DropdownMenu.Item` and
 * `ContextMenu.Item` are separate components that must stay separate, since one
 * anchors to a trigger and the other to a pointer position.
 */

/** Long lists scroll rather than run off the top of the screen. */
export const menuContentClasses = "p-1";

/**
 * `cursor-default`, not `cursor-pointer`.
 *
 * Native menus do not change the cursor as it moves down them, and a menu that
 * does reads as a list of links — which is what the highlight is already saying,
 * once, in a way the user is already looking at.
 */
export const menuItemClasses = cn(
  "relative flex cursor-default select-none items-center gap-2 rounded-control px-2 py-1.5 outline-none",
  "transition-colors duration-(--motion-fast)",
  // `focus` for the keyboard (Radix highlights by moving real focus, so the two
  // agree about which item is current) and `data-highlighted` for the pointer.
  "focus:bg-surface-hover data-[highlighted]:bg-surface-hover",
  "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  // An icon is decoration: it must not take the click meant for the item, and it
  // must not resize the row when the item has none.
  "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
);

/**
 * The check or dot on a checkbox or radio item.
 *
 * Absolutely positioned, so that an item's text does not move when it is
 * selected — a menu whose labels shift sideways as the user arrows down it is
 * hard to read and easy to mis-select.
 */
export const menuIndicatorClasses = "absolute start-2 flex size-4 items-center justify-center";

/** A heading over a group of items. Not focusable: it is not something to choose. */
export const menuLabelClasses = "px-2 py-1.5 text-xs font-medium text-text-subtle";

/** The rule between groups, bleeding to the panel's edge rather than to its padding. */
export const menuSeparatorClasses = "-mx-1 my-1 h-px bg-border";

/** Where the panel sits, and which edge it comes in from. */
export type DialogPresentation = "center" | "left" | "right" | "bottom";

/**
 * The presentation, as classes.
 *
 * A record rather than a `cva` recipe: there is one axis here and nothing to
 * combine, and `cva` earns its place in `button.tsx` because that recipe is
 * exported and reused on elements that are not a `Button`. Nothing outside this
 * file composes a dialog's presentation.
 *
 * The explicit `translate-x-0`/`translate-y-0`/`scale-100` are the other half of
 * the `starting:` values above. An element with no translate utility has
 * `translate: none`, and interpolating out of `none` is a corner of the spec
 * worth not standing on when a plain `0` says the same thing unambiguously.
 */
const SURFACE: Record<DialogPresentation, string> = {
  // Centred, and never wider than the viewport minus a gutter — a dialog that
  // touches both edges on a phone reads as a page, not as something on top of
  // one. `dvh` rather than `vh` so a mobile browser's collapsing toolbar does
  // not leave the panel taller than the space it is centred in.
  center: cn(
    "left-1/2 top-1/2 w-[calc(100%_-_2rem)] max-w-lg max-h-[90dvh]",
    "-translate-x-1/2 -translate-y-1/2 scale-100 rounded-panel border",
  ),
  // Full height, and against the edge, so the radius goes on the inner corners
  // only: rounding all four would put two of them against the viewport edge,
  // where the scrim shows through the cut and the panel looks clipped.
  left: cn(
    "inset-y-0 left-0 w-full max-w-sm translate-x-0",
    "rounded-r-panel border-r starting:-translate-x-full",
  ),
  right: cn(
    "inset-y-0 right-0 w-full max-w-sm translate-x-0",
    "rounded-l-panel border-l starting:translate-x-full",
  ),
  // `inset-x-0` and a top-only radius, for the same reason as the drawers: the
  // bottom edge is the viewport edge, and it should look like it.
  bottom: cn(
    "inset-x-0 bottom-0 max-h-[85dvh] translate-y-0",
    "rounded-t-panel border-t starting:translate-y-full",
  ),
};

const SURFACE_BASE = cn(
  "fixed z-50 flex flex-col gap-4 border-border bg-surface-elevated p-5 text-text shadow-lg outline-none",
  "transition-[opacity,translate,scale] duration-(--motion-normal) starting:opacity-0",
);

/**
 * The scrim.
 *
 * `--color-overlay`, not a black at some opacity: the two themes want different
 * weights of it (0.45 in light, 0.68 in dark) and only the token knows which one
 * is in play.
 */
function DialogOverlay({ className, ...props }: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-overlay",
        "transition-opacity duration-(--motion-normal) starting:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export interface DialogSurfaceProps extends ComponentProps<typeof DialogPrimitive.Content> {
  /** Where the panel sits. `dialog`, `drawer` and `bottom-sheet` pick one each. */
  presentation: DialogPresentation;
  /**
   * The `data-slot` the public component reports.
   *
   * Passed in rather than derived from the presentation, so that a right-hand
   * drawer and a left-hand drawer are both `drawer-content` to anything
   * querying the DOM, and neither is `dialog-content`.
   */
  slot: string;
  /** Render the dismiss button in the panel's top corner. On by default. */
  showClose?: boolean;
  /** Accessible name for the built-in top-corner dismiss button. Defaults to `"Close"`. */
  closeLabel?: string;
  /** Optional portal mount target (e.g. a fullscreen container so overlays stay visible in system fullscreen). */
  portalContainer?: HTMLElement | null;
}

/**
 * The panel: portal, scrim, and a dialog box in one of four presentations.
 *
 * The body scrolls and the panel does not, which is why there are two elements
 * here rather than one. The corner the dismiss button sits in is inside the
 * panel's padding, so it stays put while a long dialog scrolls under it — on a
 * single scrolling element the button would ride up and off with the content,
 * and a dialog whose close button has scrolled away is not dismissible from the
 * pointer.
 *
 * `min-h-0` on the scroller is load-bearing rather than stylistic: a flex item's
 * minimum size is its content, so without it the body would refuse to shrink
 * below its content height and the panel would grow past its own `max-h` instead
 * of scrolling.
 */
export function DialogSurface({
  presentation,
  slot,
  showClose = true,
  closeLabel = "Close",
  portalContainer,
  className,
  children,
  ...props
}: DialogSurfaceProps) {
  return (
    <DialogPrimitive.Portal container={portalContainer ?? undefined}>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot={slot}
        data-presentation={presentation}
        className={cn(SURFACE_BASE, SURFACE[presentation], className)}
        {...props}
      >
        <div
          data-slot="dialog-body"
          className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain"
        >
          {children}
        </div>
        {showClose && (
          <DialogPrimitive.Close asChild>
            <IconButton
              icon={X}
              aria-label={closeLabel}
              size="sm"
              className="absolute end-3 top-3"
            />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/**
 * The parts below are Radix's, restyled once and re-exported by all three
 * dialog-shaped components under their own prefixes. They keep the `dialog-`
 * slot names inside a drawer on purpose: a drawer *is* a dialog, and a query
 * that wants "the title of whatever is open" should not have to know which edge
 * it came from.
 */

export const DialogRoot = DialogPrimitive.Root;

export const DialogTrigger = DialogPrimitive.Trigger;

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      // End margin reserves the corner the dismiss button occupies so the title's
      // box never overlaps the close control even when wrapping across languages.
      className={cn("me-10 text-base font-semibold text-text", className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-text-muted", className)}
      {...props}
    />
  );
}

/**
 * A close button the caller places.
 *
 * Unstyled, because what it wraps is the caller's decision: a "Cancel" button,
 * a menu item, a link. `asChild` is the usual spelling —
 * `<DialogClose asChild><Button>Cancel</Button></DialogClose>`.
 */
export const DialogClose = DialogPrimitive.Close;
