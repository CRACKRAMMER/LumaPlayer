import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check, Minus } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type CheckboxProps = ComponentProps<typeof CheckboxPrimitive.Root>;

/**
 * A checkbox: a choice that is staged and submitted with the form.
 *
 * The counterpart to `Switch`, and the difference is not cosmetic — see the note
 * there. A checkbox is right for "these three tracks", "remember this device",
 * "I have read the terms": things that are collected and then applied. A switch
 * is right for something that has already happened.
 *
 * `checked` accepts `"indeterminate"` as well as a boolean, which Radix renders
 * as `aria-checked="mixed"` — a parent checkbox whose children disagree. The
 * two glyphs are both rendered and one is hidden by the state class rather than
 * chosen with a conditional in render, because in uncontrolled mode this
 * component does not re-render when the box is clicked: Radix owns the state, so
 * a glyph picked from a prop here would keep showing the value the box started
 * with.
 */
export function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "group inline-flex size-(--control-height-sm) shrink-0 items-center justify-center",
        // `border-strong` rather than `border`: on a 28px box the outline is most
        // of what the user sees, and the hairline that reads as an edge on a
        // 300px-wide input disappears here.
        "rounded-control border border-border-strong bg-surface-elevated text-accent-foreground",
        "transition-colors duration-(--motion-fast)",
        "data-[state=checked]:border-accent data-[state=checked]:bg-accent",
        "data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        // 16px in a 28px box — the pairing `--control-height-sm` is defined by.
        "[&_svg]:pointer-events-none [&_svg]:size-4",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-items-center"
      >
        <Check aria-hidden="true" className="group-data-[state=indeterminate]:hidden" />
        <Minus aria-hidden="true" className="group-data-[state=checked]:hidden" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
