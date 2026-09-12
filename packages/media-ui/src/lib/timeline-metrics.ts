/**
 * Timeline geometry, as arithmetic rather than as layout.
 *
 * Everything a timeline has to place — the fill, the buffered spans, the chapter
 * ticks, the A-B section, the preview bubble — is a position in seconds mapped
 * onto a horizontal span. That mapping is the only part of the component that is
 * worth reasoning about, so it lives here, as pure functions over numbers, and
 * the components turn the answers into inline styles.
 *
 * ## Why the answers are fractions, not pixels
 *
 * A component that measured its own width and returned pixels would be
 * untestable without a layout engine and wrong the moment the window resized
 * between the measurement and the paint. Percentages are resolution-independent:
 * the browser does the arithmetic that depends on how wide the element actually
 * is, and nothing here has to know.
 *
 * ## Where geometry does come in
 *
 * `fractionFromPointer` is the one function that needs a rectangle, and it takes
 * it as an argument rather than reading `getBoundingClientRect` itself. That
 * keeps the arithmetic testable against a rectangle a test can state, and it is
 * what lets the pointer path handle the degenerate case below honestly.
 */

/**
 * Map a position onto 0–1, or `undefined` when there is no meaningful fraction.
 *
 * `undefined` rather than `0` for a live stream and for a duration that has not
 * arrived: "no fraction" and "at the very start" are different answers, and a
 * bar drawn at 0 for the first is a bar that permanently says the stream is at
 * its beginning. The arithmetic is `@luma/media-core`'s, so a timeline and the
 * resume logic cannot disagree about what 40% means.
 */
export function timelineFraction(position: number, duration: number): number | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  if (!Number.isFinite(position)) return undefined;
  return clamp01(position / duration);
}

/** The inverse of `timelineFraction`: a fraction back into seconds. */
export function timelinePosition(fraction: number, duration: number): number {
  if (!Number.isFinite(fraction) || !Number.isFinite(duration) || duration <= 0) return 0;
  return clamp01(fraction) * duration;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

/**
 * A fraction as a CSS percentage.
 *
 * Rounded to four decimals: a 3-hour film is 10 800 seconds, and at three
 * decimals a hundredth of a percent is ~1 s of drift on the widest screens a
 * user is likely to own. Four keeps the error under a tenth of a second and
 * still produces a short string, which matters because these go into inline
 * styles that are diffed on every render.
 */
export function toPercent(fraction: number): string {
  return `${Number((clamp01(fraction) * 100).toFixed(4))}%`;
}

/** A span's offsets as percentages, ready for `left` and `width`. */
export function rangeStyle(start: number, end: number, duration: number): RangeStyle {
  const from = timelineFraction(start, duration);
  const to = timelineFraction(end, duration);
  if (from === undefined || to === undefined || to <= from) return { left: "0%", width: "0%" };
  return { left: toPercent(from), width: toPercent(to - from) };
}

export interface RangeStyle {
  readonly left: string;
  readonly width: string;
}

/**
 * The fraction under a pointer, or `undefined` when the element has no width.
 *
 * The zero-width case is not defensive noise. jsdom reports every element as
 * 0×0, so a component that divided by it would turn every test's pointer move
 * into `NaN` — and `NaN` is contagious: it reaches the state as a seek target,
 * the machine clamps it back to the current position, and the failure surfaces
 * as "seeking does nothing" rather than as "the rectangle was empty". Returning
 * `undefined` keeps the arithmetic in one place and makes the caller decide.
 *
 * `clamp01` is applied last: a pointer a few pixels past the right edge of a
 * track is a user aiming at the end, not a request for a position beyond it.
 */
export function fractionFromPointer(
  clientX: number,
  rect: { readonly left: number; readonly width: number },
): number | undefined {
  if (!Number.isFinite(clientX) || !Number.isFinite(rect.width) || rect.width <= 0) return undefined;
  if (!Number.isFinite(rect.left)) return undefined;
  return clamp01((clientX - rect.left) / rect.width);
}

/**
 * How far one arrow-key press moves the timeline handle.
 *
 * A fixed step cannot serve both ends of the range: 5 seconds is a fifth of a
 * 30-second clip and a rounding error on a three-hour film, while 0.1 seconds is
 * unusable dragging through a podcast. The ladder is by duration, and the values
 * are the ones a player's users already expect from the arrow keys — a second on
 * a normal film, five on a long one. The step is a *keyboard* granularity only;
 * the pointer path is continuous.
 */
export function timelineStep(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0.1;
  if (duration <= 60) return 0.1;
  if (duration <= 600) return 0.5;
  if (duration <= 3600) return 1;
  return 5;
}
