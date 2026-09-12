import * as TabsPrimitive from "@radix-ui/react-tabs";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

/**
 * Tabs, on Radix's implementation.
 *
 * Radix owns the parts of a tab list that are easy to get subtly wrong: the
 * roving tabindex (one tab stop for the whole list, arrow keys moving inside
 * it), the `aria-selected` / `aria-controls` pairing between a tab and its
 * panel, and the question of whether arrowing *moves* or *activates* —
 * `activationMode`, defaulting to "automatic", so the panel changes as you
 * arrow. That default is right for a short list of local views and wrong for a
 * list that fetches on activation; the prop is passed through untouched for
 * whoever needs the other one.
 *
 * What is left is appearance. The four parts are exported separately rather
 * than hidden behind an `items` array because a tab's label is often not a
 * string — a count badge, a status dot, an icon — and because a fixed array API
 * cannot express `disabled`, `aria-describedby` or a per-tab test id.
 *
 * `value` / `defaultValue` / `onValueChange` are Radix's, not a second
 * controlled/uncontrolled implementation on top of them: Radix's internal
 * value is what drives the roving focus and the panel mounting, so mirroring it
 * through `useControllableState` would mean two sources of truth for one
 * question and a re-render where the two disagree.
 */
export function Tabs({ className, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />
  );
}

/**
 * The strip of triggers.
 *
 * It has no accessible name of its own, and a screen reader announces a `tablist`
 * by name — so a caller with more than one tab list on a screen must label it
 * (`aria-label="Library sections"`). Left to the caller rather than required,
 * because the common case is one tab list directly under its own heading, and
 * `aria-labelledby` pointing at that heading is a decision only the caller can
 * make.
 */
export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "inline-flex w-fit items-center gap-1 rounded-control border border-border bg-surface p-1",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex h-(--control-height-sm) shrink-0 select-none items-center justify-center gap-2",
        "whitespace-nowrap rounded-control px-3 text-sm font-medium",
        "text-text-muted transition-colors duration-(--motion-fast)",
        "hover:text-text",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        // `data-[state=active]`, not `aria-selected`: Radix emits both, they say
        // the same thing, and the data attribute is the one its own CSS contract
        // documents — so the two never drift apart in a consumer's stylesheet.
        "data-[state=active]:bg-surface-elevated data-[state=active]:text-text",
        "data-[state=active]:shadow-sm",
        "disabled:pointer-events-none disabled:opacity-50",
        // An icon in a tab is decoration: it must not eat the click, and it must
        // not squash when the label wraps.
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A panel.
 *
 * Radix unmounts the panels that are not selected, so a tab holding a media
 * list costs nothing while another tab is showing — a caller that needs the DOM
 * kept alive (a `<video>` mid-playback, a form being typed into) opts in per
 * panel with `forceMount`.
 *
 * `focus-visible` on the panel is not decoration: when a tab is activated from
 * the keyboard Radix moves focus *into* the panel, and without a ring a keyboard
 * user's position is invisible from there on.
 */
export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn(
        "mt-4 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        className,
      )}
      {...props}
    />
  );
}
