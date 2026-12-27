import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { createContext, useContext, type ComponentProps } from "react";

import { cn } from "../../lib/cn";
import { floatingSurface } from "./overlay-surface";

/**
 * A short label for a control, shown on hover and on keyboard focus.
 *
 * Radix requires a `TooltipProvider` above every `Tooltip`: one provider holds
 * the delay budget for a whole set of tooltips, so moving the pointer along a
 * toolbar reveals the next one immediately instead of making the user wait again
 * they have already waited. That is worth not breaking — a provider per tooltip
 * is exactly the regression that turns a toolbar into a stutter.
 *
 * But a lone `<Tooltip>` that throws is a worse first experience than one that
 * works, and the throw is not obvious from the outside. So `Tooltip` renders a
 * provider of its own *only when there is not one above it*. The context below
 * is that question and nothing else — Radix's provider is not readable from
 * here, so the answer has to be carried alongside it.
 */
const ProviderAbove = createContext(false);

export type TooltipProviderProps = ComponentProps<typeof TooltipPrimitive.Provider>;

/**
 * Wrap the app once, near the root.
 *
 * 400ms rather than Radix's 700. A tooltip is a hint, and half a second is long
 * enough that a user has already decided the control is unlabelled; the delay
 * exists to stop tooltips flaring as the pointer crosses a toolbar, and this is
 * still comfortably past that.
 */
export function TooltipProvider({ delayDuration = 400, children, ...props }: TooltipProviderProps) {
  return (
    <ProviderAbove.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={delayDuration} {...props}>
        {children}
      </TooltipPrimitive.Provider>
    </ProviderAbove.Provider>
  );
}

export type TooltipProps = ComponentProps<typeof TooltipPrimitive.Root>;

export function Tooltip({ children, ...props }: TooltipProps) {
  const hasProviderAbove = useContext(ProviderAbove);
  const tooltip = <TooltipPrimitive.Root {...props}>{children}</TooltipPrimitive.Root>;

  return hasProviderAbove ? tooltip : <TooltipProvider>{tooltip}</TooltipProvider>;
}

export const TooltipTrigger = TooltipPrimitive.Trigger;

export interface TooltipContentProps extends ComponentProps<typeof TooltipPrimitive.Content> {
  /** Optional portal mount container so tooltips stay visible inside system fullscreen elements. */
  container?: HTMLElement | null;
}

/**
 * The tooltip itself.
 *
 * `duration-(--motion-fast)` where a popover takes `--motion-normal`: a tooltip
 * is a glance, and one that fades in on the same curve as a panel reads as slow
 * because nothing about it is worth waiting for.
 *
 * The content deliberately accepts pointer events, which is not the obvious
 * choice for something that closes on hover-out. Radix tracks the pointer across
 * the gap between trigger and tooltip — so that a user who moves onto the
 * tooltip to finish reading it does not dismiss it by accident — and that
 * tracking reads pointer events on this element. `pointer-events-none` here
 * looks harmless and quietly deletes the feature.
 *
 * The line to hold is therefore not "make it unclickable" but "put nothing
 * clickable inside it": a tooltip holds text, and a tooltip that needs a link or
 * a button is a `Popover` wearing the wrong name.
 */
export function TooltipContent({
  className,
  sideOffset = 6,
  container,
  children,
  ...props
}: TooltipContentProps) {
  return (
    <TooltipPrimitive.Portal container={container ?? undefined}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          floatingSurface,
          "max-w-xs rounded-control px-2.5 py-1.5 text-xs duration-(--motion-fast)",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
