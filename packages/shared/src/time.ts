/**
 * Time formatting and frame arithmetic.
 *
 * The project brief calls out one requirement explicitly (§ Timeline): a
 * three-hour video must not lose precision. Everything here works in
 * floating-point seconds and rounds only at the moment of formatting, so
 * repeated seek arithmetic never accumulates drift.
 */

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;

/** `Unknown` is distinct from the empty string and from `0`. */
export const UNKNOWN_TIME = "--:--";

export interface ClockFormatOptions {
  /**
   * Force the hour segment even for short durations. Timelines usually want a
   * stable width so the layout does not shift when a video crosses 60 minutes.
   */
  forceHours?: boolean;
  /** Include a centisecond/millisecond tail. */
  showMilliseconds?: boolean;
  /** Placeholder for non-finite input. */
  placeholder?: string;
}

/**
 * Format seconds as a clock string.
 *
 *   65        → "1:05"
 *   3725      → "1:02:05"
 *   3725, fh  → "01:02:05"
 *   Infinity  → "--:--"
 */
export function formatClock(seconds: number, options: ClockFormatOptions = {}): string {
  const { forceHours = false, showMilliseconds = false, placeholder = UNKNOWN_TIME } = options;

  if (!Number.isFinite(seconds)) return placeholder;

  const negative = seconds < 0;
  const absolute = Math.abs(seconds);

  const hours = Math.floor(absolute / SECONDS_PER_HOUR);
  const minutes = Math.floor((absolute % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const wholeSeconds = Math.floor(absolute % SECONDS_PER_MINUTE);

  let text: string;
  if (hours > 0 || forceHours) {
    text = `${pad(hours)}:${pad(minutes)}:${pad(wholeSeconds)}`;
  } else {
    text = `${minutes}:${pad(wholeSeconds)}`;
  }

  if (showMilliseconds) {
    const milliseconds = Math.floor((absolute - Math.floor(absolute)) * 1000);
    text += `.${String(milliseconds).padStart(3, "0")}`;
    // Re-derive the minute/hour segments to include the fractional second's
    // carry — we intentionally do not, because the tail is informational.
  }

  return negative ? `-${text}` : text;
}

/**
 * Format seconds for human reading rather than for a scrub position.
 *
 *   5400 → "1 hr 30 min"
 *   300  → "5 min"
 *   45   → "45 sec"
 */
export function formatDuration(seconds: number, placeholder = "—"): string {
  if (!Number.isFinite(seconds) || seconds < 0) return placeholder;

  const total = Math.round(seconds);
  if (total < SECONDS_PER_MINUTE) return `${total} sec`;

  const days = Math.floor(total / SECONDS_PER_DAY);
  const hours = Math.floor((total % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${plural(days, "day")}`);
  if (hours > 0) parts.push(`${hours} ${plural(hours, "hr")}`);
  // Only show minutes when there is room for them to be meaningful.
  if (minutes > 0 && days === 0) parts.push(`${minutes} min`);

  return parts.join(" ");
}

/** `42:18 / 1:48:00`, with hours forced on both sides for a stable width. */
export function formatTimeRange(position: number, duration: number): string {
  const bothNeedHours = Number.isFinite(duration) && duration >= SECONDS_PER_HOUR;
  return `${formatClock(position, { forceHours: bothNeedHours })} / ${formatClock(duration, {
    forceHours: bothNeedHours,
  })}`;
}

/** `1:02:05` → `3725`. Tolerates `1:02`, `65`, and `1:02:05.500`. */
export function parseClock(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;

  const negative = trimmed.startsWith("-");
  const body = negative ? trimmed.slice(1) : trimmed;
  const segments = body.split(":");

  if (segments.length > 3) return null;

  let total = 0;
  for (const segment of segments) {
    if (!/^\d*\.?\d*$/.test(segment) || segment === "" || segment === ".") return null;
    const value = Number(segment);
    if (!Number.isFinite(value)) return null;
    total = total * SECONDS_PER_MINUTE + value;
  }

  return negative ? -total : total;
}

// --- Frame arithmetic ------------------------------------------------------

/** Fallback frame rate when a container does not report one. */
export const DEFAULT_FRAME_RATE = 25;

/**
 * Snap a timestamp to the nearest frame boundary.
 *
 * Frame stepping in the browser is best-effort: `HTMLMediaElement.currentTime`
 * is a double and the decoder seeks to the nearest keyframe for large jumps.
 * Snapping at least keeps the *requested* time on a clean frame boundary so a
 * sequence of steps does not drift.
 */
export function snapToFrame(time: number, frameRate: number): number {
  const rate = normaliseFrameRate(frameRate);
  return Math.round(time * rate) / rate;
}

/** Advance by whole frames, snapped to the new boundary. */
export function stepFrames(time: number, frames: number, frameRate: number): number {
  const rate = normaliseFrameRate(frameRate);
  const currentFrame = Math.round(time * rate);
  return (currentFrame + frames) / rate;
}

/** Frame index containing `time`. */
export function frameIndexAt(time: number, frameRate: number): number {
  return Math.floor(time * normaliseFrameRate(frameRate));
}

/**
 * Duration of a single frame in milliseconds, clamped to a sane range.
 * A container reporting `0` or a wildly wrong frame rate would otherwise make
 * frame stepping a no-op or a jump.
 */
export function frameDurationMs(frameRate: number): number {
  return 1000 / normaliseFrameRate(frameRate);
}

function normaliseFrameRate(frameRate: number): number {
  if (!Number.isFinite(frameRate) || frameRate <= 0) return DEFAULT_FRAME_RATE;
  // Guard against metadata claiming 1000fps (seen in the wild on broken muxers).
  if (frameRate > 240) return DEFAULT_FRAME_RATE;
  return frameRate;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function plural(value: number, unit: string): string {
  return value === 1 ? unit : `${unit}s`;
}

/** Clamp `value` into `[min, max]`, tolerating a `NaN` value. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.min(Math.max(value, min), max);
}

/** Clamp into `[0, 1]`. */
export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/**
 * Linear interpolation safe against a non-finite or degenerate range.
 * Used by the timeline, waveform and volume curves.
 */
export function inverseLerp(value: number, min: number, max: number): number {
  if (max === min || !Number.isFinite(min) || !Number.isFinite(max)) return 0;
  return clamp01((value - min) / (max - min));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}
