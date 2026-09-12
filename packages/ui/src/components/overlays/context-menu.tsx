import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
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
 * The menu a right-click opens.
 *
 * Everything about the menu itself is `dropdown-menu.tsx`'s, down to the item
 * recipe — the two Radix packages render the same `react-menu` underneath, and
 * the only real difference is what the menu is anchored to. A dropdown is
 * anchored to a button and is reachable by keyboard; a context menu is anchored
 * to a point in a piece of content, and the browser decides when to open it.
 *
 * That difference is the reason to choose one over the other, and it is also the
 * reason a context menu needs a keyboard-reachable twin: the platform opens this
 * menu on Shift+F10 or the Menu key, which a desktop app has and a phone does
 * not. A row whose only menu is a right-click is unreachable on touch, so give
 * the row a `DropdownMenu` on a visible button as well, or give it `ContextMenu`
 * *and* a button — do not make the mouse the only way in.
 *
 * Radix anchors the panel to the pointer, and to the trigger when the menu is
 * opened by keyboard, which is why it warns when `open` is set to `true` by
 * hand: there is no pointer, so there is no position to open at.
 */
export const ContextMenu = ContextMenuPrimitive.Root;

export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;

export const ContextMenuGroup = ContextMenuPrimitive.Group;

export const ContextMenuSub = ContextMenuPrimitive.Sub;

export const ContextMenuRadioGroup = ContextMenuPrimitive.RadioGroup;

export interface ContextMenuContentProps extends ComponentProps<
  typeof ContextMenuPrimitive.Content
> {}

export function ContextMenuContent({ className, ...props }: ContextMenuContentProps) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        className={cn(floatingSurface, "rounded-panel", menuContentClasses, className)}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export interface ContextMenuItemProps extends ComponentProps<typeof ContextMenuPrimitive.Item> {}

export function ContextMenuItem({ className, ...props }: ContextMenuItemProps) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(menuItemClasses, className)}
      {...props}
    />
  );
}

export interface ContextMenuCheckboxItemProps extends ComponentProps<
  typeof ContextMenuPrimitive.CheckboxItem
> {}

/** Controlled by `checked`/`onCheckedChange`, as Radix's checkbox items are. */
export function ContextMenuCheckboxItem({
  className,
  children,
  ...props
}: ContextMenuCheckboxItemProps) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      className={cn(menuItemClasses, "ps-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <ContextMenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

export interface ContextMenuRadioItemProps extends ComponentProps<
  typeof ContextMenuPrimitive.RadioItem
> {}

export function ContextMenuRadioItem({ className, children, ...props }: ContextMenuRadioItemProps) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      className={cn(menuItemClasses, "ps-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <ContextMenuPrimitive.ItemIndicator>
          <span className="size-1.5 rounded-full bg-current" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

export interface ContextMenuLabelProps extends ComponentProps<typeof ContextMenuPrimitive.Label> {}

export function ContextMenuLabel({ className, ...props }: ContextMenuLabelProps) {
  return (
    <ContextMenuPrimitive.Label
      data-slot="context-menu-label"
      className={cn(menuLabelClasses, className)}
      {...props}
    />
  );
}

export interface ContextMenuSeparatorProps extends ComponentProps<
  typeof ContextMenuPrimitive.Separator
> {}

export function ContextMenuSeparator({ className, ...props }: ContextMenuSeparatorProps) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn(menuSeparatorClasses, className)}
      {...props}
    />
  );
}

export interface ContextMenuSubTriggerProps extends ComponentProps<
  typeof ContextMenuPrimitive.SubTrigger
> {}

export function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: ContextMenuSubTriggerProps) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      className={cn(menuItemClasses, "data-[state=open]:bg-surface-hover", className)}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden="true" className="ms-auto" />
    </ContextMenuPrimitive.SubTrigger>
  );
}

export interface ContextMenuSubContentProps extends ComponentProps<
  typeof ContextMenuPrimitive.SubContent
> {}

export function ContextMenuSubContent({ className, ...props }: ContextMenuSubContentProps) {
  return (
    <ContextMenuPrimitive.SubContent
      data-slot="context-menu-sub-content"
      className={cn(floatingSurface, "rounded-panel", menuContentClasses, className)}
      {...props}
    />
  );
}
