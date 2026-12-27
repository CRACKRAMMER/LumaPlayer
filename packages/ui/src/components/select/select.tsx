import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

/**
 * A select, on Radix's implementation.
 *
 * A native `<select>` cannot be styled, cannot render a thumbnail beside an
 * option and cannot show a two-line option at all — and this is a media app,
 * where the option the user is picking is usually "Director's cut · 1080p ·
 * English". So the listbox is Radix's, and Radix is worth using here rather
 * than a hand-rolled dropdown because a select is not a menu: typeahead, the
 * `aria-activedescendant` / `aria-selected` pairing, scroll-into-view on open,
 * and the fact that a screen reader must hear "checked" rather than "focused"
 * are all things an implementation gets wrong quietly.
 *
 * It also renders a real `<select>` next to the trigger, hidden and synced, so
 * a form still submits a value and `required` still means something.
 *
 * `value` / `defaultValue` / `onValueChange` are Radix's own
 * controlled/uncontrolled pair. They are passed through rather than re-wrapped
 * in `useControllableState`: Radix's value drives its item highlighting, its
 * hidden input and its focus behaviour, so a second copy of it in this file
 * would be a second source of truth for one question.
 */

const TRIGGER_SIZE = {
  sm: "h-(--control-height-sm) px-2.5 text-sm",
  md: "h-(--control-height-md) px-3 text-sm",
  lg: "h-(--control-height-lg) px-4 text-base",
} as const;

export type SelectSize = keyof typeof TRIGGER_SIZE;

/**
 * The root. A re-export rather than a wrapper: it renders no element of its
 * own to put a `data-slot` on — only context and the hidden `<select>`.
 */
export const Select = SelectPrimitive.Root;

export interface SelectTriggerProps extends ComponentProps<typeof SelectPrimitive.Trigger> {
  size?: SelectSize;
}

export function SelectTrigger({ className, size = "md", children, ...props }: SelectTriggerProps) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "inline-flex w-full select-none items-center justify-between gap-2",
        "rounded-control border border-border bg-surface-elevated text-text",
        "transition-colors duration-(--motion-fast) hover:bg-surface-hover",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        // Radix marks an empty select with `data-placeholder`, which is the only
        // way to tell "nothing chosen" from "chose the option labelled nothing".
        "data-[placeholder]:text-text-subtle",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        TRIGGER_SIZE[size],
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown aria-hidden="true" className="size-[1.125em] opacity-60" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

/** The chosen option's text. Radix renders the placeholder here when empty. */
export function SelectValue({ className, ...props }: ComponentProps<typeof SelectPrimitive.Value>) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      // Truncation belongs here and not on the trigger: the trigger is a flex
      // row with the chevron in it, and a long track title must lose its tail
      // rather than push the chevron out of the control.
      className={cn("truncate text-left", className)}
      {...props}
    />
  );
}

export function SelectGroup({ className, ...props }: ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" className={cn(className)} {...props} />;
}

export function SelectLabel({ className, ...props }: ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      // Not focusable and not an option: a group heading in a listbox is
      // announced through `aria-labelledby` on the group, which Radix wires up.
      className={cn("px-2 py-1.5 text-xs font-medium text-text-subtle", className)}
      {...props}
    />
  );
}

export function SelectSeparator({
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export interface SelectContentProps extends ComponentProps<typeof SelectPrimitive.Content> {
  /** Optional portal mount container so select lists stay visible inside system fullscreen elements. */
  container?: HTMLElement | null;
}

export function SelectContent({
  className,
  children,
  // `popper` rather than Radix's default of `item-aligned`. Item-aligned puts
  // the chosen row on top of the trigger, which is the native picker's feel and
  // is wrong for a list whose rows carry thumbnails and metadata: the list moves
  // under the pointer as the selection changes, and there is no room above the
  // trigger for a menu that opens at the bottom of the window.
  position = "popper",
  sideOffset = 4,
  container,
  ...props
}: SelectContentProps) {
  return (
    <SelectPrimitive.Portal container={container ?? undefined}>
      <SelectPrimitive.Content
        data-slot="select-content"
        position={position}
        sideOffset={sideOffset}
        className={cn(
          "relative z-50 max-h-(--radix-select-content-available-height) min-w-32",
          "overflow-hidden rounded-panel border border-border bg-surface-elevated text-text",
          "shadow-lg",
          className,
        )}
        {...props}
      >
        <ScrollButton direction="up" />
        <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
        <ScrollButton direction="down" />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

/**
 * The affordances Radix shows when the list is longer than the space it has.
 *
 * They exist even when the list is short — Radix decides whether to draw them
 * from the measured sizes — so they are internal, and a caller never has to
 * think about them.
 */
function ScrollButton({ direction }: { direction: "up" | "down" }) {
  const Button =
    direction === "up" ? SelectPrimitive.ScrollUpButton : SelectPrimitive.ScrollDownButton;
  const Icon = direction === "up" ? ChevronUp : ChevronDown;

  return (
    <Button
      data-slot={`select-scroll-${direction}`}
      className="flex h-6 cursor-default items-center justify-center text-text-subtle"
    >
      <Icon aria-hidden="true" className="size-4" />
    </Button>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full min-h-(--control-height-sm) cursor-default select-none items-center",
        "rounded-control py-1.5 pr-8 pl-2 text-sm text-text outline-none",
        "data-[highlighted]:bg-surface-hover",
        "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check aria-hidden="true" className="size-4 text-accent" />
        </SelectPrimitive.ItemIndicator>
      </span>
      {/* Everything is wrapped in `ItemText` so Radix can read the option's text
          for typeahead and for the hidden `<select>`; a caller passing a
          thumbnail or a badge alongside the label still gets a working typeahead
          for the part that is text. */}
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}
