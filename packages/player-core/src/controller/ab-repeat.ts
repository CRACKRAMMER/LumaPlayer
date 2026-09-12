/**
 * A-B repeat: loop a section of one item.
 *
 * Used for language learning, choreography, sport analysis and transcribing
 * music — the cases where the user wants four bars, not a whole track.
 *
 * ## Why this is a separate module
 *
 * The rules have three genuinely tricky parts, and none of them is about
 * playing media:
 *
 *  - **B before A.** Setting B to a point earlier than A is not an error to
 *    throw at the user, it is either a re-definition of A or a no-op. Which one
 *    depends on whether A was set deliberately, so the *state* has to answer it
 *    rather than each call site.
 *  - **A degenerate range.** A and B a millisecond apart makes the player seek
 *    in a tight loop, which looks like a hang and hammers the decoder. The
 *    minimum gap is therefore structural, not advisory.
 *  - **Setting A again.** A user who wants to move the start of the section
 *    presses A a second time and expects the old B to be dropped — keeping it
 *    would leave B before the new A, which is not a range at all.
 *
 * Kept pure so all of it is testable without an engine, and so the controller
 * stays about orchestration.
 */

/** The smallest loop worth having, in seconds. Below it the seek never settles. */
export const MIN_AB_GAP_SECONDS = 0.25;

export interface AbRepeat {
  /** Start of the section, or `undefined` when not set. */
  readonly a: number | undefined;
  /** End of the section. Only ever set alongside `a`. */
  readonly b: number | undefined;
}

export const NO_AB_REPEAT: AbRepeat = { a: undefined, b: undefined };

/** Whether a complete, usable section is defined. */
export function isAbActive(repeat: AbRepeat): boolean {
  return repeat.a !== undefined && repeat.b !== undefined;
}

/**
 * Set A to the current position.
 *
 * Any existing B is discarded. Keeping it would normally leave a range that
 * runs backwards, and a backwards range is not a section the user could have
 * meant — pressing A again is how the start of the section is moved.
 */
export function setAbStart(repeat: AbRepeat, position: number): AbRepeat {
  if (!Number.isFinite(position) || position < 0) return repeat;
  return { a: position, b: undefined };
}

/**
 * Set B to the current position.
 *
 * Ignored when A is not set: "B" has no meaning without a start, and inventing
 * one from the current position would silently create a section the user did
 * not ask for. Ignored when B would land on or before A, and when the gap is
 * below `MIN_AB_GAP_SECONDS` — the honest response to "loop these 4
 * milliseconds" is to do nothing rather than to lock the decoder in a spin.
 */
export function setAbEnd(repeat: AbRepeat, position: number): AbRepeat {
  const { a } = repeat;
  if (a === undefined) return repeat;
  if (!Number.isFinite(position)) return repeat;
  if (position - a < MIN_AB_GAP_SECONDS) return repeat;
  return { a, b: position };
}

export function clearAbRepeat(): AbRepeat {
  return NO_AB_REPEAT;
}

/**
 * Where the playhead should jump to, given a position.
 *
 * Returns `undefined` for "keep playing" so that the caller's check is a single
 * truthiness test at the one place high-frequency updates are handled.
 *
 * The comparison is `>=` rather than `>`: a track played at a rate above 1 with
 * a coarse time-update can report a position exactly on B, and with `>` that
 * read would sail past the loop point.
 */
export function abLoopTarget(repeat: AbRepeat, position: number): number | undefined {
  const { a, b } = repeat;
  if (a === undefined || b === undefined) return undefined;
  if (!Number.isFinite(position)) return undefined;
  return position >= b ? a : undefined;
}

/** How long the defined section is, or `undefined` when it is not complete. */
export function abDuration(repeat: AbRepeat): number | undefined {
  const { a, b } = repeat;
  return a === undefined || b === undefined ? undefined : b - a;
}

/** Ready to show in a control: `"0:12 – 0:34"`, or a prompt for the next press. */
export function describeAbRepeat(repeat: AbRepeat, format: (seconds: number) => string): string {
  const { a, b } = repeat;
  if (a === undefined) return "Press A to mark the start";
  if (b === undefined) return `${format(a)} – press B to mark the end`;
  return `${format(a)} – ${format(b)}`;
}
