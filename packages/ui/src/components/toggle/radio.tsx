import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type RadioGroupProps = ComponentProps<typeof RadioGroupPrimitive.Root>;
export type RadioProps = ComponentProps<typeof RadioGroupPrimitive.Item>;

/**
 * A set of radios: exactly one of several, and never none once a choice exists.
 *
 * The group is the component, not the radio. Arrow keys move the selection, Tab
 * moves past the whole group, and the group remembers where the user was —
 * which is the behaviour a hand-rolled version gets wrong in the same two ways
 * every time: every item in the tab order, and arrows that do nothing. Radix
 * does the roving tabindex; the two exports here only paint.
 *
 * `value` is a string, because that is what a form submits and what Radix
 * compares. A caller with a better type maps at the edge:
 *
 *     const [quality, setQuality] = useState<Quality>("high");
 *     <RadioGroup value={quality} onValueChange={(next) => setQuality(next as Quality)}>
 *
 * `aria-label` or `aria-labelledby` on the group is the group's *name* — "Autoplay
 * quality" — and not the name of any item. Without one a screen reader announces
 * the group with no idea what it is a group of, so a visible heading is better
 * still: `<h3 id="quality">Autoplay quality</h3>` plus
 * `<RadioGroup aria-labelledby="quality">`.
 */
export function RadioGroup({ className, ...props }: RadioGroupProps) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      // `gap-2` matches the 28px control inside a `--control-height-md` row, so
      // the spacing between two radios is the same as the spacing a row of
      // buttons would have.
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  );
}

/**
 * One radio. Its label is a `<label htmlFor>` pointing at the item's `id`, which
 * is the association that gives it an accessible name — a radio has no text of
 * its own, and a click target worth having is the label anyway:
 *
 *     <Radio id="high" value="high" />
 *     <label htmlFor="high">High</label>
 *
 * An item may also be wrapped in a `<label>`, but then the label contains the
 * button rather than pointing at it, and clicking anywhere in it works only for
 * as long as the markup stays that way.
 */
export function Radio({ className, ...props }: RadioProps) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio"
      className={cn(
        "inline-flex size-(--control-height-sm) shrink-0 items-center justify-center",
        // A circle, so `rounded-pill` and not `rounded-control` — the token is
        // the one that stays round at any size.
        "rounded-pill border border-border-strong bg-surface-elevated",
        "transition-colors duration-(--motion-fast)",
        "data-[state=checked]:border-accent",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator
        data-slot="radio-indicator"
        className="grid place-items-center"
      >
        {/* 12px inside a 26px inner box: the dot says "selected" from across the
            room without the ring having to be read. */}
        <span className="block size-3 rounded-pill bg-accent" />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
}
