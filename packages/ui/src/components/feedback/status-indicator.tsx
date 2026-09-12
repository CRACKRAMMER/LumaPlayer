import {
  CircleCheck,
  CircleSlash,
  LoaderCircle,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/cn";

export type StatusState = "ready" | "scanning" | "error" | "offline";

/**
 * The first channel: shape.
 *
 * Four silhouettes that share no outline — a ring with a check, an open arc, a
 * triangle, a ring with a slash — because at fourteen pixels the *interior*
 * detail is what disappears and the outline is what survives.
 */
const GLYPH: Record<StatusState, LucideIcon> = {
  ready: CircleCheck,
  scanning: LoaderCircle,
  error: TriangleAlert,
  offline: CircleSlash,
};

/**
 * The second channel: colour.
 *
 * Second, not first, and only ever on the mark — never on the label text. A
 * status colour applied to a sentence is a colour that has to pass a text
 * contrast budget it was never picked for, and it turns the *word* into a
 * signal that the reader may not be able to see.
 */
const TONE: Record<StatusState, string> = {
  ready: "text-success",
  scanning: "text-accent",
  error: "text-danger",
  offline: "text-text-subtle",
};

const WORD: Record<StatusState, string> = {
  ready: "Ready",
  scanning: "Scanning",
  error: "Error",
  offline: "Offline",
};

export interface StatusIndicatorProps extends ComponentProps<"span"> {
  state: StatusState;
  /**
   * What the status is *about*: "Library", "USB drive", "Subtitles".
   *
   * Omitted, the indicator shows the state word itself, which is the right
   * answer when the thing being described is obvious from where the indicator
   * sits.
   */
  children?: ReactNode;
}

/**
 * The state of something, in a mark and a word.
 *
 * ## Why this is not a coloured dot
 *
 * A dot that is green when things are well and red when they are not is
 * invisible to the one man in twelve who cannot separate those two, and it
 * disappears again in forced-colors mode, where the system overrides every
 * colour token with the user's own palette and all four states come out the
 * same shade of canvas text. Colour is an excellent *second* channel. It cannot
 * be the first, so the first is the glyph's outline, which survives greyscale,
 * colour blindness, forced colours, and a monochrome screenshot in a bug
 * report.
 *
 * Motion is a third channel for the one state that has no settled shape to
 * show: the scanning arc turns. It is explicitly switched off under
 * `prefers-reduced-motion`, and switching it off costs nothing, because an open
 * arc still reads as "in progress" when it is standing still — which is why an
 * arc was chosen over an animation in the first place.
 *
 * ## The word is not optional either
 *
 * With no children the visible label *is* the state word, so "Scanning" is
 * self-describing to a sighted user and to a screen reader without any hidden
 * text at all. With children, the caller's label is what is on screen and the
 * state word moves into the accessible name — "Scanning: Library" — rather than
 * being dropped, because a glyph that only sighted users can interpret is the
 * bug this component exists to avoid.
 */
export function StatusIndicator({ state, children, className, ...props }: StatusIndicatorProps) {
  const Glyph = GLYPH[state];
  const word = WORD[state];

  return (
    <span
      data-slot="status-indicator"
      data-state={state}
      className={cn("inline-flex items-center gap-1.5 text-sm", className)}
      {...props}
    >
      <Glyph
        aria-hidden="true"
        // Sized in `em`, like `IconButton`: the mark follows the text it sits
        // beside instead of needing a size prop that the caller would have to
        // keep in step with the font size.
        className={cn(
          "size-[1em] shrink-0",
          TONE[state],
          state === "scanning" && "animate-spin motion-reduce:animate-none",
        )}
      />
      <span>
        {children == null ? (
          word
        ) : (
          <>
            <span className="sr-only">{word}: </span>
            {children}
          </>
        )}
      </span>
    </span>
  );
}
