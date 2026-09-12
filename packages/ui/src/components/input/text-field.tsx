import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

/**
 * What a text input looks like, as a class string.
 *
 * Exported because `SearchField` is the same box with an icon and a clear button
 * in it, and the two must not drift.
 *
 * The horizontal padding is deliberately *not* here. `SearchField` makes room for
 * its icon with `pl-9`, and a `px-3` in this string would not be replaced by it:
 * `cn` merges `pl-*` against `pl-*`, and a `px-*` is a different group that
 * survives alongside it — leaving `px-3 pl-9` in the class list and the winner
 * to Tailwind's rule order, which is the exact fragility `cn` exists to remove.
 * Each component states its own horizontal padding instead.
 */
export const inputControlClasses = [
  "h-(--control-height-md) w-full min-w-0 rounded-control border border-border bg-surface-elevated",
  "text-sm text-text placeholder:text-text-subtle",
  "transition-colors duration-(--motion-fast)",
  "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
  "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  // `aria-invalid`, not an `invalid` prop: the attribute is what a screen reader
  // reads as well as what the style is hung from, so there is one thing to set
  // and no way for the red border and the announcement to disagree. Only
  // `"true"` is styled — `"spelling"` and `"grammar"` are the same attribute
  // with a completely different meaning.
  "aria-invalid:border-danger aria-invalid:focus-visible:ring-danger",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

export type TextFieldProps = ComponentProps<"input">;

/**
 * A single-line text input.
 *
 * A styled `<input>` and nothing else: every DOM prop passes through, so `type`,
 * `name`, `required`, `autoComplete`, `inputMode` and the rest behave exactly as
 * they do natively, and the component has no opinion about any of them. It does
 * not own its value — an `<input>` is the one control the browser already
 * manages perfectly well, and wrapping it in state buys nothing until a
 * component needs to *read* the value, which is why `SearchField` has that state
 * and this does not.
 *
 * The accessible name is the caller's to supply, by whichever of the three ways
 * fits the layout: a `<label htmlFor>` matching the field's `id`, an
 * `aria-label`, or an `aria-labelledby` pointing at existing text. Nothing here
 * can derive one, and an input with no name is announced as "edit text" and
 * nothing more.
 *
 * `ref` is a plain prop and lands on the DOM node.
 */
export function TextField({ className, ...props }: TextFieldProps) {
  return (
    <input
      data-slot="text-field"
      className={cn(inputControlClasses, "px-3", className)}
      {...props}
    />
  );
}
