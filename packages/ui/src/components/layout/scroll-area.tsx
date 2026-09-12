import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";
import type { ComponentProps, ReactNode, Ref } from "react";

import { cn } from "../../lib/cn";

export type ScrollAreaOrientation = "vertical" | "horizontal" | "both";

/** Which scrollbars to mount, in the order Radix expects them. */
const SCROLLBARS: Record<ScrollAreaOrientation, readonly ("vertical" | "horizontal")[]> = {
  vertical: ["vertical"],
  horizontal: ["horizontal"],
  both: ["vertical", "horizontal"],
};

export interface ScrollAreaProps extends Omit<
  ComponentProps<typeof ScrollAreaPrimitive.Root>,
  "children"
> {
  children: ReactNode;
  /**
   * Which scrollbars to mount. Not which axis may overflow — the viewport is
   * always scrollable on both — only which of them gets a styled bar.
   *
   * Defaults to `vertical`, and that absence is a statement: a horizontal bar
   * under a list of rows is almost never wanted, and mounting one "just in case"
   * reserves nothing but *draws* a bar the moment the content is one pixel wide.
   */
  orientation?: ScrollAreaOrientation;
  /**
   * The scrolling element — the one whose `scrollTop` moves and whose
   * `scrollTop`/`clientHeight` describe where the user is.
   *
   * It exists because that element is where the interesting work happens: a
   * virtualised list reads its offset, a "scroll to top" button writes it, and
   * neither can be expressed through the root's props.
   */
  viewportRef?: Ref<HTMLDivElement>;
  viewportClassName?: string;
}

/**
 * A scroll container with a styled scrollbar, on Radix's implementation.
 *
 * The reason to use one at all is that a native scrollbar cannot be styled on
 * every platform consistently — WebKitGTK draws one that ignores most of the
 * CSS, and scrollbar-gutter differs — and a media app puts scrollbars against
 * dark artwork where an unstyleable grey slab is the most visible thing on
 * screen. Radix renders its own thumb, hides the native bar, and handles the
 * drag, the click-track-to-page and the cross-axis corner.
 *
 * **It needs a bounded height.** Radix's viewport is `overflow: scroll`; the
 * root does not grow to its content and cannot, or there would be nothing to
 * scroll. Give the root a height — `h-full` inside a sized parent, or one of the
 * control-height tokens for a small list — or the content simply overflows
 * invisibly.
 *
 * The viewport is deliberately not given a tabindex. Chromium (which is what
 * Tauri uses on Windows and Linux, and what the web build runs in) puts
 * scrollable containers in the tab order itself, so adding one would be a second
 * tab stop on every scroll area in the app; where the content is focusable
 * anyway, keyboard users reach the scroll by focusing into it. A caller that
 * needs the older behaviour can pass `viewportRef` and set `tabIndex` on it.
 */
export function ScrollArea({
  children,
  className,
  orientation = "vertical",
  viewportRef,
  viewportClassName,
  ...props
}: ScrollAreaProps) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        // `rounded-[inherit]`, so a caller's `rounded-panel` on the root does not
        // get square corners from the viewport's own paint. Written as a literal
        // because `inherit` cannot come from a token: it is the value of whatever
        // the root was given.
        className={cn("size-full rounded-[inherit]", viewportClassName)}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>

      {SCROLLBARS[orientation].map((axis) => (
        <ScrollAreaPrimitive.Scrollbar
          key={axis}
          orientation={axis}
          data-slot="scroll-area-scrollbar"
          className={cn(
            "flex touch-none select-none p-0.5 transition-colors duration-(--motion-fast)",
            "data-[state=hidden]:opacity-0",
            axis === "vertical" ? "h-full w-2.5 flex-col" : "h-2.5 w-full flex-row",
          )}
        >
          <ScrollAreaPrimitive.Thumb
            data-slot="scroll-area-thumb"
            className="relative flex-1 rounded-pill bg-border-strong"
          />
        </ScrollAreaPrimitive.Scrollbar>
      ))}

      {/* The square where two bars meet. Radix renders nothing until both are
          actually mounted and sized, so this costs one element. */}
      <ScrollAreaPrimitive.Corner data-slot="scroll-area-corner" className="bg-transparent" />
    </ScrollAreaPrimitive.Root>
  );
}
