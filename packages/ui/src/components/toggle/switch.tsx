import * as SwitchPrimitive from "@radix-ui/react-switch";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type SwitchProps = ComponentProps<typeof SwitchPrimitive.Root>;

/**
 * A switch: a setting that takes effect the moment it is flipped.
 *
 * Which of this and `Checkbox` a screen should use is a question about *when*
 * the setting applies, not about looks. A checkbox stages a choice that is
 * submitted with the form — unticking it and closing the dialog changes nothing
 * — while a switch is the change itself: subtitles on, autoplay off, loop on.
 * The two are announced differently ("checked" against "on"), so picking the
 * wrong one quietly tells the user the wrong thing about their own click. The
 * test is what happens if they walk away: a switch has already happened.
 *
 * `checked`, `defaultChecked` and `onCheckedChange` are Radix's own props,
 * passed straight through. The controlled/uncontrolled split is already decided
 * correctly inside the primitive, and re-deciding it here would keep the same
 * value in two places with no rule for which one wins.
 *
 * `ref` is a plain prop — React 19 hands it to the DOM node without
 * `forwardRef`, and it lands on the `<button>` Radix renders.
 */
export function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        // `--control-height-sm` rather than a size of its own: a switch is a
        // 28px-tall control like any other in dense chrome, and it is the one
        // height a settings row can put next to a small button and a checkbox
        // without any of them looking like a mistake.
        "inline-flex h-(--control-height-sm) w-12 shrink-0 items-center rounded-pill bg-border p-1",
        "transition-colors duration-(--motion-fast)",
        "data-[state=checked]:bg-accent",
        // `focus-visible`, never `focus`: the ring is for the keyboard, where it
        // is the only thing saying where the user is, and is noise on a click.
        "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          // The thumb is the track's height less the 4px of padding on either
          // side of it, and it travels exactly its own width — the same
          // expression twice, so raising `--control-height-sm` widens the thumb
          // and its travel together and the track's 48px stays 40px of travel
          // plus the padding it happens in.
          "block size-[calc(var(--control-height-sm)-0.5rem)] rounded-pill",
          // Off is a muted neutral, on is the accent's own foreground: the knob
          // has to be visible against `border` in light and in dark, and those
          // are the two tokens the palette already guarantees contrast for.
          "bg-text-subtle shadow-sm",
          "transition-[translate,background-color] duration-(--motion-fast)",
          "data-[state=checked]:translate-x-[calc(var(--control-height-sm)-0.5rem)]",
          "data-[state=checked]:bg-accent-foreground",
        )}
      />
    </SwitchPrimitive.Root>
  );
}
