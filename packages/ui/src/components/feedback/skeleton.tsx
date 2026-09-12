import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

export type SkeletonShape = "text" | "block" | "circle";

/**
 * Three shapes, and no fourth.
 *
 * A skeleton set that grows a variant per screen is a set of magic numbers that
 * drift apart; these three cover a line of text, a thumbnail or a card, and an
 * avatar, and anything else is `className` — which is where a caller's own
 * dimensions belong anyway, since only the caller knows the grid it is holding
 * space for.
 */
const SHAPE: Record<SkeletonShape, string> = {
  text: "h-4 w-full rounded-control",
  block: "h-24 w-full rounded-panel",
  circle: "size-10 rounded-pill",
};

export interface SkeletonProps extends ComponentProps<"div"> {
  /** The kind of thing being stood in for. Defaults to a line of text. */
  shape?: SkeletonShape;
}

/**
 * A placeholder for content that has not arrived.
 *
 * **Decorative, and hidden from assistive technology.** The shape carries no
 * information: a screen reader told "rectangle" has been told nothing, and a
 * skeleton that is announced is a loading screen that reads out five anonymous
 * boxes. The announcement belongs to the region being replaced — `aria-busy`
 * and text — and that region belongs to the app, not here; a component that
 * cannot see the list it is standing in for cannot name it.
 *
 * The pulse is Tailwind's own, which means it is *outside* the `--motion-*`
 * tokens and gets no help from the global reduced-motion rule, so the switch is
 * spelled out. It is left on under reduced motion only in the sense that the
 * element stays a grey block — which is the whole of what it has to do.
 */
export function Skeleton({ shape = "text", className, ...props }: SkeletonProps) {
  return (
    <div
      data-slot="skeleton"
      data-shape={shape}
      // Before the spread, so a caller who really does want it announced can
      // say so.
      aria-hidden="true"
      className={cn(
        "animate-pulse bg-surface-hover motion-reduce:animate-none",
        SHAPE[shape],
        className,
      )}
      {...props}
    />
  );
}
