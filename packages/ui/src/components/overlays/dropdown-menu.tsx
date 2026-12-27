import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";
import {
  floatingSurface,
  menuContentClasses,
  menuIndicatorClasses,
  menuItemClasses,
  menuLabelClasses,
  menuSeparatorClasses,
} from "./overlay-surface";

/**
 * A menu opened by a button.
 *
 * Radix owns the parts that are easy to get subtly wrong and hard to notice:
 * arrow-key navigation that skips disabled items, typeahead, Escape returning
 * focus to the trigger, focus moving into the menu on open and out of it on
 * close, and submenus that open on hover after a delay but immediately on
 * `ArrowRight`. This file owns the appearance, which is the item recipe shared
 * with `context-menu.tsx` plus a radius.
 *
 * Use this when there is a button that opens the menu. When the menu belongs to
 * a piece of content rather than to a control — a track row, a file, a
 * thumbnail — use `ContextMenu`, which is the same menu on a right-click.
 */
export const DropdownMenu = DropdownMenuPrimitive.Root;

export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;

export const DropdownMenuGroup = DropdownMenuPrimitive.Group;

export const DropdownMenuSub = DropdownMenuPrimitive.Sub;

export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

export interface DropdownMenuContentProps extends ComponentProps<
  typeof DropdownMenuPrimitive.Content
> {
  /** Optional portal mount container so menus stay visible inside system fullscreen elements. */
  container?: HTMLElement | null;
}

export function DropdownMenuContent({
  className,
  sideOffset = 4,
  container,
  ...props
}: DropdownMenuContentProps) {
  return (
    <DropdownMenuPrimitive.Portal container={container ?? undefined}>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(floatingSurface, "rounded-panel", menuContentClasses, className)}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export interface DropdownMenuItemProps extends ComponentProps<typeof DropdownMenuPrimitive.Item> {}

export function DropdownMenuItem({ className, ...props }: DropdownMenuItemProps) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(menuItemClasses, className)}
      {...props}
    />
  );
}

export interface DropdownMenuCheckboxItemProps extends ComponentProps<
  typeof DropdownMenuPrimitive.CheckboxItem
> {}

/**
 * `ps-8` leaves the column the indicator sits in, so every item in a menu that
 * has checkboxes lines up whether it is checked or not.
 *
 * Note that Radix's `CheckboxItem` is controlled: without a `checked` and an
 * `onCheckedChange` it reports changes and never moves. That is a deliberate
 * choice on their part — a menu is usually closing while the selection changes,
 * and the menu should render what the state actually is, not what it last saw.
 */
export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: DropdownMenuCheckboxItemProps) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(menuItemClasses, "ps-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

export interface DropdownMenuRadioItemProps extends ComponentProps<
  typeof DropdownMenuPrimitive.RadioItem
> {}

export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: DropdownMenuRadioItemProps) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(menuItemClasses, "ps-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          {/* A dot drawn with a box, not with an icon: `[&_svg]:size-4` on the
              item outranks any size an icon carries, so a `Circle` here would be
              as large as the check it sits next to. `bg-current` is the item's
              own `--color-text`, which is the point — the mark is the text. */}
          <span className="size-1.5 rounded-full bg-current" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

export interface DropdownMenuLabelProps extends ComponentProps<
  typeof DropdownMenuPrimitive.Label
> {}

export function DropdownMenuLabel({ className, ...props }: DropdownMenuLabelProps) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn(menuLabelClasses, className)}
      {...props}
    />
  );
}

export interface DropdownMenuSeparatorProps extends ComponentProps<
  typeof DropdownMenuPrimitive.Separator
> {}

export function DropdownMenuSeparator({ className, ...props }: DropdownMenuSeparatorProps) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(menuSeparatorClasses, className)}
      {...props}
    />
  );
}

export interface DropdownMenuSubTriggerProps extends ComponentProps<
  typeof DropdownMenuPrimitive.SubTrigger
> {}

/**
 * The item that opens a submenu.
 *
 * The chevron is `ms-auto` rather than a fixed position so that a submenu's
 * parent is marked at the end of the row in either writing direction, and
 * `aria-hidden` because "submenu" is what `aria-haspopup` on the item already
 * says out loud.
 */
export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: DropdownMenuSubTriggerProps) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      // Radix keeps `data-state="open"` on this item while its submenu is open,
      // so the row the pointer came from stays lit after the highlight has moved
      // into the submenu — otherwise the submenu appears to belong to nothing.
      className={cn(menuItemClasses, "data-[state=open]:bg-surface-hover", className)}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden="true" className="ms-auto" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

export interface DropdownMenuSubContentProps extends ComponentProps<
  typeof DropdownMenuPrimitive.SubContent
> {}

export function DropdownMenuSubContent({
  className,
  sideOffset = 4,
  ...props
}: DropdownMenuSubContentProps) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      sideOffset={sideOffset}
      className={cn(floatingSurface, "rounded-panel", menuContentClasses, className)}
      {...props}
    />
  );
}
