import * as TogglePrimitive from "@radix-ui/react-toggle";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type ToggleSize = "sm" | "md" | "lg";

/**
 * The three button heights, borrowed from the same tokens `Button` uses.
 *
 * A toggle is a button — it sits in a toolbar next to buttons and has to be the
 * same height as them — so it takes Button's scale rather than one of its own.
 * A record and not a `cva` recipe because there is one axis here and no variant
 * to combine it with; the day there is one, this becomes a recipe.
 */
const TOGGLE_HEIGHT: Record<ToggleSize, string> = {
  sm: "h-(--control-height-sm)",
  md: "h-(--control-height-md)",
  lg: "h-(--control-height-lg)",
};

export interface ToggleProps extends ComponentProps<typeof TogglePrimitive.Root> {
  /** Defaults to `md`, the same default `Button` has. */
  size?: ToggleSize;
}

/**
 * A two-state button: pressed or not, applied immediately.
 *
 * The third of the toggle family, and the one to reach for when the control
 * *is* the action — "shuffle", "repeat", "mute" — rather than a value in a form.
 * Radix renders a real `<button>` with `aria-pressed`, so Space and Enter both
 * work, the browser treats it as a button for tab order, and assistive
 * technology announces "pressed" rather than "on": a state a user can press
 * again, which is exactly what it is.
 *
 * For an icon-only toggle whose label is a drawing, `IconButton` is the wrong
 * component and `Button` is worse: pass the icon as children and an `aria-label`
 * for the name, which nothing here can derive.
 */
export function Toggle({ className, size = "md", ...props }: ToggleProps) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap",
        "rounded-control px-3 text-sm font-medium",
        "text-text-muted hover:bg-surface-hover hover:text-text",
        // On wins over hover, and deliberately: a pressed toggle keeps its
        // accent while the pointer is over it, because the state is the more
        // important of the two things to see. The tint is an accent at 15% so
        // the off state stays quiet — a toolbar of solid accent buttons has no
        // accent left for the one that matters.
        "data-[state=on]:bg-accent/15 data-[state=on]:text-accent",
        "transition-colors duration-(--motion-fast)",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        // An icon inside a toggle is decoration: it must not eat the click that
        // belongs to the button, nor shrink when the label wraps.
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        TOGGLE_HEIGHT[size],
        className,
      )}
      {...props}
    />
  );
}
