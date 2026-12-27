import * as PopoverPrimitive from "@radix-ui/react-popover";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";
import { floatingSurface } from "./overlay-surface";

/**
 * A panel anchored to a control.
 *
 * The line between this and `Tooltip` is not size, it is what the user is
 * allowed to do inside. A tooltip is read and dismissed; a popover is typed in,
 * clicked and tabbed through. Anything interactive — a date picker, a volume
 * slider, a rename field — is a popover, and the reason it cannot be a tooltip
 * is that a tooltip closes the moment the pointer leaves the thing that opened
 * it, which makes its contents unreachable rather than merely awkward.
 *
 * The other line is with `Dialog`: a popover is non-modal by default. It does
 * not trap focus, and clicking anywhere outside it closes it and returns focus
 * to the trigger, because the page behind it was never disabled. Pass
 * `modal` on the root when the content genuinely must be dealt with first — but
 * then it is a dialog, and its position is about where it was anchored rather
 * than about what it is.
 *
 * `open`/`defaultOpen`/`onOpenChange` pass straight through to Radix, which
 * already owns the controlled/uncontrolled split.
 */
export const Popover = PopoverPrimitive.Root;

export const PopoverTrigger = PopoverPrimitive.Trigger;

/**
 * Anchors the content to something other than the trigger.
 *
 * For the case the trigger cannot express: a table cell that opens a popover on
 * the cell but must report the trigger's open state somewhere else, or a
 * selection that follows the cursor. The trigger keeps `aria-expanded`; the
 * panel is positioned against the anchor.
 */
export const PopoverAnchor = PopoverPrimitive.Anchor;

export const PopoverClose = PopoverPrimitive.Close;

export interface PopoverContentProps extends ComponentProps<typeof PopoverPrimitive.Content> {
  /** Optional portal mount container so popovers stay visible inside system fullscreen elements. */
  container?: HTMLElement | null;
}

/**
 * `align="start"` rather than Radix's `center`: a popover is anchored to a
 * control that is usually small next to it, and centring a panel wider than its
 * trigger makes it overhang the trigger on both sides — which on the last
 * column of a table is off the edge of the screen, resolved by a collision
 * shift that moves the panel somewhere unrelated to the thing it belongs to.
 *
 * `w-72` is a default, not a decision about this popover's content: with no
 * width of its own a popover shrinks to its content, which puts a sentence in a
 * very wide box and a date picker in a very narrow one, both unpredictable. The
 * caller overrides it through `className` when the content has an opinion.
 */
export function PopoverContent({
  className,
  align = "start",
  sideOffset = 6,
  container,
  children,
  ...props
}: PopoverContentProps) {
  return (
    <PopoverPrimitive.Portal container={container ?? undefined}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(floatingSurface, "w-72 rounded-panel p-4", className)}
        {...props}
      >
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}
