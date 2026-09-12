import * as SliderPrimitive from "@radix-ui/react-slider";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";
import { sliderPartClasses, type SliderProps } from "./slider";

/** Radix indexes thumbs by their place in the DOM, and there are always two. */
const THUMB_INDEXES = [0, 1] as const;

export interface RangeSliderProps extends Omit<
  SliderProps,
  | "value"
  | "defaultValue"
  | "onValueChange"
  | "onValueCommit"
  | "getValueLabel"
  // A name belongs to one element. Two thumbs pointing at the same label would
  // be two sliders a screen reader cannot tell apart; `thumbLabels` is the
  // prop that names them individually.
  | "aria-label"
  | "aria-labelledby"
> {
  /**
   * The two ends, smaller first.
   *
   * A tuple rather than `number[]` because the count is the component's
   * guarantee, not the caller's problem: a range with one value or three is not
   * a range, and the type says so once instead of every call site re-checking
   * `values.length`.
   */
  value?: readonly [number, number];
  /** Where an uncontrolled range starts. Defaults to the whole range. */
  defaultValue?: readonly [number, number];
  onValueChange?: (value: readonly [number, number]) => void;
  /** Once the interaction ends, as on `Slider`. */
  onValueCommit?: (value: readonly [number, number]) => void;
  /**
   * A label per thumb, in the same order as the values.
   *
   * Unset, the thumbs are announced as "Minimum" and "Maximum" — Radix's
   * defaults, and the right words for most ranges. Set it where the two ends
   * have names of their own: "Start" and "End" for a clip, "Low" and "High" for
   * a bitrate ladder.
   */
  thumbLabels?: readonly [string, string];
  getValueLabel?: (value: number, index: 0 | 1) => string;
}

/**
 * A range slider: two thumbs, and a value that is always a pair.
 *
 * Same primitive as `Slider`, and the same four parts — literally the same class
 * strings — with a second thumb in it. Radix keeps the pair sorted and never
 * lets the thumbs cross, which is the invariant worth having: a caller that
 * receives `[low, high]` backwards has to decide what to do about it, and there
 * is no good answer at the point where the value arrives.
 *
 * `minStepsBetweenThumbs`, from the underlying primitive, is how a range refuses
 * to be collapsed to nothing — a price filter where the two ends may not touch
 * passes `1`.
 */
export function RangeSlider({
  className,
  min = 0,
  max = 100,
  step = 1,
  defaultValue = [min, max],
  value,
  onValueChange,
  onValueCommit,
  getValueLabel,
  thumbLabels,
  "aria-describedby": ariaDescribedBy,
  ...props
}: RangeSliderProps) {
  const [current, setCurrent] = useControllableState({
    value,
    defaultValue,
    onChange: onValueChange,
  });

  return (
    <SliderPrimitive.Root
      data-slot="range-slider"
      value={[...current]}
      onValueChange={([minimum, maximum]) => {
        // Both ends or neither: half a range would leave the state holding a
        // value this component promises is a pair.
        if (minimum !== undefined && maximum !== undefined) setCurrent([minimum, maximum]);
      }}
      onValueCommit={([minimum, maximum]) => {
        if (minimum !== undefined && maximum !== undefined) {
          onValueCommit?.([minimum, maximum]);
        }
      }}
      min={min}
      max={max}
      step={step}
      className={cn(sliderPartClasses.root, className)}
      {...props}
    >
      <SliderPrimitive.Track data-slot="range-slider-track" className={sliderPartClasses.track}>
        <SliderPrimitive.Range data-slot="range-slider-range" className={sliderPartClasses.range} />
      </SliderPrimitive.Track>
      {THUMB_INDEXES.map((index) => (
        <SliderPrimitive.Thumb
          key={index}
          data-slot="range-slider-thumb"
          className={sliderPartClasses.thumb}
          // Absent rather than `undefined`: Radix names an unlabelled thumb
          // "Minimum" or "Maximum" and spreads the caller's props over that
          // default, so an `aria-label` that is present-but-undefined wipes it
          // rather than falling back to it.
          {...(thumbLabels === undefined ? undefined : { "aria-label": thumbLabels[index] })}
          aria-describedby={ariaDescribedBy}
          aria-valuetext={getValueLabel?.(current[index], index)}
        />
      ))}
    </SliderPrimitive.Root>
  );
}
