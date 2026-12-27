import * as SliderPrimitive from "@radix-ui/react-slider";
import type { ComponentProps } from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";

/**
 * The four parts of a slider, as class strings.
 *
 * Exported because `RangeSlider` is the same control with a second thumb, and
 * the alternative — two copies of a 16px thumb — is a drift bug with a delay
 * fuse on it: someone tunes one of them, and the other silently stops matching.
 * Same reasoning as `buttonVariants`, one step down: these are strings rather
 * than a recipe because there is no variant to select on.
 */
export const sliderPartClasses = {
  root: cn(
    "relative flex w-full touch-none select-none items-center",
    // A vertical slider's *length* is a layout decision and belongs to whoever
    // places it, but a slider with no height collapses to nothing at all: 160px
    // stands in until `className` overrides it.
    "data-[orientation=vertical]:h-40 data-[orientation=vertical]:w-full",
    "data-[orientation=vertical]:flex-col",
    "data-[disabled]:opacity-50",
  ),
  track: cn(
    // `overflow-hidden` clips the fill to the rounded track; the thumb is a
    // sibling of the track, not a child, so it is not clipped with it.
    "relative grow overflow-hidden rounded-pill bg-border",
    "data-[orientation=horizontal]:h-1 data-[orientation=vertical]:w-1",
  ),
  range: cn(
    "absolute rounded-pill bg-accent",
    "data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full",
  ),
  // A bordered disc rather than a solid one: the fill it sits on is the same
  // accent, so a solid thumb would vanish into its own track the moment the
  // value moved past it.
  thumb: cn(
    "relative block size-4 rounded-pill border-2 border-accent bg-surface-elevated",
    "[@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-3.5 [@media(pointer:coarse)]:before:content-['']",
    "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
    "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  ),
} as const;

export interface SliderProps extends Omit<
  ComponentProps<typeof SliderPrimitive.Root>,
  | "value"
  | "defaultValue"
  | "onValueChange"
  | "onValueCommit"
  | "children"
  | "asChild"
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
> {
  /** The current value. Omit it to let the slider own its own. */
  value?: number;
  /** Where an uncontrolled slider starts. Defaults to `min`, as Radix's does. */
  defaultValue?: number;
  /** Called with every value the slider lands on, including mid-drag. */
  onValueChange?: (value: number) => void;
  /**
   * Called when an interaction finishes, with the value it finished on.
   *
   * The difference from `onValueChange` is the whole reason it exists: seeking a
   * player on every pixel of a drag issues a seek per frame, and committing once
   * at the end issues one. A key press is already the end of an interaction, so
   * each key commits — it is the drag that this callback collapses, not the
   * keyboard.
   */
  onValueCommit?: (value: number) => void;
  /**
   * What a screen reader should say for a value, where the number alone is not
   * something a person would say out loud — `"1:23"` for a position, `"40%"` for
   * a level.
   *
   * Left unset the raw number is announced, which is right for a slider that
   * genuinely counts something (a count, a percentage). It is wrong for anything
   * with a unit, and the component cannot invent one: `30` could be seconds,
   * decibels or megabytes, and guessing produces a plausible lie.
   */
  getValueLabel?: (value: number) => string;
  /**
   * The accessible name, which is applied to the thumb — the element with
   * `role="slider"`.
   *
   * These are redeclared rather than inherited because the root is a plain
   * `<span>` with no role of its own: a name set there is read by nobody, and
   * the thumb, which is what a screen reader announces, would go unnamed. Set
   * one of these two, or the slider announces a value with no idea what it is a
   * value *of*.
   */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** Also forwarded to the thumb: a hint read after the value. */
  "aria-describedby"?: string;
}

/**
 * A slider: one value picked from a continuous range.
 *
 * Radix owns everything that is not paint. Pointer capture, the drag, arrow
 * keys, Page Up and Page Down, Home and End, the vertical and RTL directions,
 * the hidden input a form submits, and `role="slider"` with its four `aria-value*`
 * attributes are all the primitive's; a wrapper that got any of them wrong would
 * be a wrapper that looked right and behaved wrong.
 *
 * `value` is a number, not Radix's array of numbers. The array is what makes a
 * slider with one thumb and a slider with two the same primitive, and it is
 * exactly the detail a caller should not have to carry — so it is wrapped and
 * unwrapped at this boundary, and `RangeSlider` is the same code with a second
 * thumb in it.
 *
 * `ref` is a plain prop and lands on the root `<span>`; the focusable element is
 * the thumb inside it.
 */
export function Slider({
  className,
  min = 0,
  max = 100,
  step = 1,
  // A default referring to an earlier binding in the same pattern, which reads
  // oddly and is deliberate: `min` is where Radix starts an unset slider too,
  // and a slider from -1 to 1 should start where every other slider starts.
  defaultValue = min,
  value,
  onValueChange,
  onValueCommit,
  getValueLabel,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  ...props
}: SliderProps) {
  const [current, setCurrent] = useControllableState({
    value,
    defaultValue,
    onChange: onValueChange,
  });

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      // Controlled from Radix's point of view either way: `current` is the prop
      // when the caller passed one and this component's own state when they did
      // not, and Radix has no reason to know which of the two it is holding.
      value={[current]}
      onValueChange={([next]) => {
        // Radix clamps and snaps before it reports, so `undefined` here means an
        // empty list, which is not a value the slider can rest on.
        if (next !== undefined) setCurrent(next);
      }}
      onValueCommit={([next]) => {
        if (next !== undefined) onValueCommit?.(next);
      }}
      min={min}
      max={max}
      step={step}
      className={cn(sliderPartClasses.root, className)}
      {...props}
    >
      <SliderPrimitive.Track data-slot="slider-track" className={sliderPartClasses.track}>
        <SliderPrimitive.Range data-slot="slider-range" className={sliderPartClasses.range} />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        className={sliderPartClasses.thumb}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-valuetext={getValueLabel ? getValueLabel(current) : undefined}
      />
    </SliderPrimitive.Root>
  );
}
