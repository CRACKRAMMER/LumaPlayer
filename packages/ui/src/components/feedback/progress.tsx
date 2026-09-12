import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type ProgressVariant = "accent" | "success" | "warning" | "danger";

/**
 * The four tones a bar is allowed to be.
 *
 * The indicator's colour is not a prop a caller can reach with `className` —
 * `className` lands on the track, and a bar whose fill cannot be set is a bar
 * that has to be rebuilt from scratch the first time someone needs a red one for
 * a failed import.
 */
const INDICATOR_COLOUR: Record<ProgressVariant, string> = {
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

export interface ProgressProps extends Omit<ComponentProps<"div">, "children" | "role"> {
  /**
   * How much is done, on a `min`–`max` scale.
   *
   * `null`, `undefined` and a non-finite number all mean **unknown**, which
   * renders an indeterminate bar. Three spellings for one idea is not
   * indecision: `null` is what a job queue returns before the first byte is
   * parsed, `undefined` is what an optional prop looks like when the caller has
   * nothing, and `NaN` is what `elapsed / total` returns when the duration was
   * never read. Treating any of them as zero would report "started and stuck" —
   * the most misleading thing a progress bar can say.
   */
  value?: number | null;
  /** The value that counts as empty. Defaults to 0. */
  min?: number;
  /**
   * The value that counts as complete. Defaults to 1.
   *
   * A fraction rather than 100, matching `<progress>` and `position/duration`:
   * the two numbers a player already has. A caller working in percent passes
   * `max={100}` — and the default is loud enough in the type that they should
   * notice they need to.
   */
  max?: number;
  /** The fill's tone. Nothing here turns a bar red on its own. */
  variant?: ProgressVariant;
  /**
   * What a screen reader says instead of the raw number.
   *
   * "42:18 of 1:48:00" rather than "0.39". A time or a byte count on a
   * progressbar is a number the user is meant to read, and the ratio between
   * `value` and `max` is an implementation detail of how the bar is drawn —
   * `aria-valuetext` exists to separate the two, and no formatting or locale
   * decision belongs in a component that cannot know either.
   */
  valueText?: string;
  /** The bar's accessible name — "Importing", "Scanning library". */
  label?: string;
}

/**
 * A progress bar, determinate or not.
 *
 * **The value may move backwards.** Nothing here ratchets, remembers a maximum
 * or expects monotonicity, because a player that seeks backwards and a job that
 * restarts both produce a smaller number than the one before, and a bar that
 * refuses to shrink is a bar that lies about where the user is. The width
 * transition makes the reversal visible rather than hiding it.
 *
 * **A value that is unknown is a state, not a zero.** The bar renders
 * `aria-valuenow` only when it has a value — the attribute's *absence* is how
 * ARIA spells indeterminate, and `aria-valuenow="0"` on a running job is the
 * one wrong answer that looks right in every DOM assertion.
 *
 * The accessible contract is the whole of it: `role="progressbar"` with
 * `aria-valuemin`/`aria-valuemax`, an optional `aria-valuetext`, and
 * `aria-valuenow` when — and only when — the value is known.
 */
export function Progress({
  value,
  min = 0,
  max = 1,
  variant = "accent",
  valueText,
  label,
  className,
  ...props
}: ProgressProps) {
  const known = typeof value === "number" && Number.isFinite(value) ? value : null;
  const span = max - min;

  // A bar needs a range to be a fraction of. `max <= min` is a live stream or a
  // duration that has not been read yet, and it is *not* a reason to divide by
  // zero and paint `width: NaN%`. It is also the case where ARIA would demand a
  // `aria-valuenow` inside a range that does not exist, so unknown is the only
  // answer that is both truthful and valid.
  const indeterminate = known === null || !(Number.isFinite(span) && span > 0);

  // Clamped rather than reported raw: a position past the end of the file is
  // stale data, not a bar that overflows its track, and `aria-valuenow` outside
  // `[aria-valuemin, aria-valuemax]` is invalid ARIA. The visible fill and the
  // announced number are clamped together, so they never disagree.
  const clamped = known === null ? min : Math.min(Math.max(known, min), max);
  const percent = indeterminate ? 0 : ((clamped - min) / span) * 100;

  return (
    <div
      role="progressbar"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={indeterminate ? undefined : clamped}
      aria-valuetext={indeterminate ? undefined : valueText}
      aria-label={label}
      data-slot="progress"
      data-state={indeterminate ? "indeterminate" : "determinate"}
      data-variant={variant}
      className={cn("h-1.5 w-full overflow-hidden rounded-pill bg-border", className)}
      {...props}
    >
      <div
        data-slot="progress-indicator"
        // A width, not a transform. `scaleX` would animate on the compositor,
        // and it would also stretch the pill's rounded cap into an ellipse at
        // every value between empty and full. A six-pixel bar repainting a few
        // times a second is not what makes a player slow.
        style={indeterminate ? undefined : { width: `${percent}%` }}
        className={cn(
          "h-full rounded-pill transition-[width] duration-(--motion-normal)",
          INDICATOR_COLOUR[variant],
          // No keyframes are reachable from here — this package owns one
          // stylesheet and it is not this file — so the indeterminate state is
          // an opacity pulse rather than the sliding bar it would like to be.
          // The pulse is not the contract; `role="progressbar"` with no
          // `aria-valuenow` is, and it survives the animation being switched
          // off under `prefers-reduced-motion`.
          indeterminate && "w-1/3 animate-pulse motion-reduce:animate-none",
        )}
      />
    </div>
  );
}
