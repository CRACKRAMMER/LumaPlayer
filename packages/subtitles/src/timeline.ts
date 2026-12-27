/**
 * The cue lookup engine, queried once per animation frame while media plays.
 *
 * Two properties matter here and drive the whole design.
 *
 * **It must not allocate or scan on the hot path.** Subtitles are queried at
 * display rate, so a linear scan over a 5000-cue file would run 300 000
 * comparisons per second to answer a question whose answer changes a few times a
 * minute. The timeline builds one sorted index at construction and answers with
 * binary searches afterwards.
 *
 * **It must not fire updates that are not changes.** React re-renders the
 * subtitle subtree per event; dispatching one per frame would re-render at 60Hz
 * for a line of text that is not moving. `update()` compares the new active set
 * against the previous one and emits only when the *rendered result* differs.
 *
 * The delay is a query-time offset rather than a mutation: cues are immutable,
 * the user's delay control is live, and rewriting 5000 timestamps per keystroke
 * of a delay slider is work the player cannot afford.
 */

import { Emitter } from "@luma/shared";

import type { Cue } from "./cue";
import type { SubtitleStyle, SubtitleStyleOverrides, SubtitleStylePatch } from "./style";
import {
  DEFAULT_PRIMARY_STYLE,
  DEFAULT_SECONDARY_STYLE,
  resolveSubtitleStyle,
  toCssVariables,
} from "./style";

/** Shared instance: an empty result must not allocate on the hot path. */
const NO_CUES: readonly Cue[] = Object.freeze([]);

export interface CueTimelineOptions {
  /**
   * Milliseconds to shift every cue by. Positive shows subtitles later, matching
   * the sign of the player's own "subtitle delay" control.
   */
  readonly delay?: number;
  /** Include ASS/SSA comment lines. Off by default; they are not for display. */
  readonly includeComments?: boolean;
}

export interface CueTimelineChange {
  /** Media time the change was computed at, before the delay offset. */
  readonly time: number;
  readonly cues: readonly Cue[];
  readonly previous: readonly Cue[];
}

export type CueTimelineEvents = {
  readonly change: CueTimelineChange;
};

/**
 * The cue set active at one instant.
 *
 * `at()` answers with an array rather than a single cue because a subtitle file
 * may legitimately show several lines at once — a sign and a translation, or two
 * speakers in a conversation. Returning one cue would silently drop the others.
 */
const LONG_CUE_DURATION_SECONDS = 60;

export class CueTimeline {
  private readonly cues: readonly Cue[];
  /** `maxEnd[i]` is the largest `end` among `cues[0..i]`; non-decreasing. */
  private readonly maxEnd: readonly number[];
  /** Regular-duration cues indexed for O(log n) lookup even when ASS watermarks exist. */
  private readonly shortCues: readonly Cue[];
  private readonly shortMaxEnd: readonly number[];
  /** Long-spanning cues (duration > 60s, e.g. watermarks/credits) checked separately. */
  private readonly longCues: readonly Cue[];
  private readonly emitter = new Emitter<CueTimelineEvents>();

  private currentDelayMs: number;
  private active: readonly Cue[] = NO_CUES;
  private lastTime: number | undefined;

  constructor(cues: readonly Cue[], options: CueTimelineOptions = {}) {
    const usable = options.includeComments === true ? cues : cues.filter((cue) => !cue.isComment);

    // A cue with a non-finite time would poison the binary search: every
    // comparison against NaN is false, so the search would silently return
    // nonsense for the whole file rather than for the one bad cue.
    const timed = usable.filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end));

    const sorted = [...timed].sort(
      (a, b) => a.start - b.start || a.end - b.end || a.index - b.index,
    );

    const maxEnd: number[] = new Array<number>(sorted.length);
    let running = Number.NEGATIVE_INFINITY;
    const shortCues: Cue[] = [];
    const shortMaxEnd: number[] = [];
    const longCues: Cue[] = [];
    let shortRunning = Number.NEGATIVE_INFINITY;

    for (let index = 0; index < sorted.length; index++) {
      const cue = sorted[index]!;
      const end = cue.end;
      if (end > running) running = end;
      maxEnd[index] = running;

      if (cue.end - cue.start > LONG_CUE_DURATION_SECONDS) {
        longCues.push(cue);
      } else {
        shortCues.push(cue);
        if (end > shortRunning) shortRunning = end;
        shortMaxEnd.push(shortRunning);
      }
    }

    this.cues = sorted;
    this.maxEnd = maxEnd;
    this.shortCues = shortCues;
    this.shortMaxEnd = shortMaxEnd;
    this.longCues = longCues;
    this.currentDelayMs = normaliseDelay(options.delay);
  }

  /** Number of cues this timeline can return. */
  get cueCount(): number {
    return this.cues.length;
  }

  /** End of the last cue in seconds, or 0 when there are none. */
  get duration(): number {
    const last = this.maxEnd[this.cues.length - 1];
    return last === undefined || !Number.isFinite(last) ? 0 : Math.max(0, last);
  }

  /** Current delay in milliseconds. */
  get delay(): number {
    return this.currentDelayMs;
  }

  /**
   * Change the delay.
   *
   * If the timeline has already been queried, the active set is recomputed at
   * the last known time and a change is emitted when the delay moved subtitles
   * in or out — otherwise a delay adjustment during playback would not take
   * effect until the next cue boundary.
   */
  setDelay(milliseconds: number): void {
    const next = normaliseDelay(milliseconds);
    if (next === this.currentDelayMs) return;
    this.currentDelayMs = next;
    if (this.lastTime !== undefined) this.update(this.lastTime);
  }

  /** The active set at `time`, without dispatching anything. */
  at(time: number): readonly Cue[] {
    const query = time - this.currentDelayMs / 1000;
    if (!Number.isFinite(query) || this.cues.length === 0) return NO_CUES;

    // Fast path when no long-spanning cues exist (99% of subtitle files).
    if (this.longCues.length === 0) {
      const last = this.lastStartAtOrBefore(query);
      if (last === -1) return NO_CUES;
      const first = this.lastMaxEndAtOrBefore(query, last);
      if (first === last) {
        const only = this.cues[last];
        return only && only.end > query ? [only] : NO_CUES;
      }
      const found: Cue[] = [];
      for (let index = first + 1; index <= last; index++) {
        const cue = this.cues[index];
        if (cue && cue.end > query) found.push(cue);
      }
      return found.length === 0 ? NO_CUES : found;
    }

    // Separate short cues (O(log n)) and long cues (typically 1-5 watermarks/signs)
    // and merge in sorted document order so a 2-hour ASS watermark never degrades
    // every animation frame to O(n).
    const found: Cue[] = [];
    if (this.shortCues.length > 0) {
      let lo = 0;
      let hi = this.shortCues.length - 1;
      let last = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if ((this.shortCues[mid]?.start ?? Number.POSITIVE_INFINITY) <= query) {
          last = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (last !== -1) {
        let mlo = 0;
        let mhi = last;
        let first = -1;
        while (mlo <= mhi) {
          const mid = (mlo + mhi) >>> 1;
          if ((this.shortMaxEnd[mid] ?? Number.POSITIVE_INFINITY) <= query) {
            first = mid;
            mlo = mid + 1;
          } else {
            mhi = mid - 1;
          }
        }
        for (let index = first + 1; index <= last; index++) {
          const cue = this.shortCues[index];
          if (cue && cue.end > query) found.push(cue);
        }
      }
    }
    let addedLong = false;
    for (const cue of this.longCues) {
      if (cue.start > query) break;
      if (cue.end > query) {
        found.push(cue);
        addedLong = true;
      }
    }
    if (found.length === 0) return NO_CUES;
    if (addedLong && found.length > 1) {
      found.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
    }
    return found;
  }

  /**
   * Advance the playhead, emitting `change` when the active set differs from
   * what was last reported.
   *
   * This is the entry point the player calls each frame; it returns the new set
   * so a caller that renders synchronously does not have to query twice.
   */
  update(time: number): readonly Cue[] {
    this.lastTime = time;
    const next = this.at(time);
    if (!sameCueSet(next, this.active)) {
      const previous = this.active;
      this.active = next;
      // Coalesced: a scrub issues many updates in one tick, and each would
      // otherwise tear down and rebuild the rendered subtitle subtree.
      this.emitter.emitCoalesced("change", { time, cues: next, previous });
    }
    return next;
  }

  /** The active set as of the last `update()` call. */
  current(): readonly Cue[] {
    return this.active;
  }

  /** Subscribe to active-set changes. Returns an idempotent unsubscribe. */
  on(event: keyof CueTimelineEvents, listener: (change: CueTimelineChange) => void): () => void {
    return this.emitter.on(event, listener);
  }

  /** Every cue overlapping `[from, to)`, in document order, delay applied. */
  range(from: number, to: number): readonly Cue[] {
    const offset = this.currentDelayMs / 1000;
    const start = from - offset;
    const end = to - offset;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return NO_CUES;
    if (this.cues.length === 0) return NO_CUES;

    // First index whose prefix still holds a cue ending after `start`; nothing
    // before it can overlap the range.
    const first = this.lastMaxEndAtOrBefore(start, this.cues.length - 1) + 1;
    const last = this.firstStartAtOrAfter(end) - 1;

    const found: Cue[] = [];
    for (let index = first; index <= last; index++) {
      const cue = this.cues[index];
      if (cue && cue.end > start) found.push(cue);
    }
    return found;
  }

  /**
   * Largest index whose cue starts at or before `time`, or -1.
   *
   * `start` is the only key the binary search can use directly, since a cue
   * ending after `time` may appear anywhere in the array.
   */
  private lastStartAtOrBefore(time: number): number {
    let low = 0;
    let high = this.cues.length - 1;
    let result = -1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const cue = this.cues[middle];
      if (cue !== undefined && cue.start <= time) {
        result = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  }

  /** First index whose cue starts at or after `time`, or `cues.length`. */
  private firstStartAtOrAfter(time: number): number {
    let low = 0;
    let high = this.cues.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const cue = this.cues[middle];
      if (cue !== undefined && cue.start < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /**
   * Largest index at or before `limit` whose running maximum end is at or below
   * `time`. `maxEnd` is non-decreasing, so this is a valid binary search.
   */
  private lastMaxEndAtOrBefore(time: number, limit: number): number {
    let low = 0;
    let high = limit;
    let result = -1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const maxEnd = this.maxEnd[middle];
      if (maxEnd !== undefined && maxEnd <= time) {
        result = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  }
}

/** `undefined` and `NaN` both mean "no delay"; a partial millisecond is noise. */
function normaliseDelay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.round(value);
}

/** Identity comparison: cues are immutable objects owned by the timeline. */
function sameCueSet(a: readonly Cue[], b: readonly Cue[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

// --- Dual subtitles ---------------------------------------------------------

export type SubtitleLineRole = "primary" | "secondary";

/**
 * One line of a dual-subtitle presentation.
 *
 * The pair is deliberately two structured objects rather than two strings joined
 * with a newline. The renderer needs the two languages to be separately
 * styled, separately positioned (the secondary sits above the primary) and
 * separately alignable, and a joined string can express none of that — it also
 * throws away the segment tree, which is the only thing that is safe to render.
 */
export interface SubtitleLine {
  readonly role: SubtitleLineRole;
  /** Active cues, in document order. Empty when nothing is showing on this line. */
  readonly cues: readonly Cue[];
  /** Fully resolved style for this line. */
  readonly style: SubtitleStyle;
  /** The same style as CSS custom properties, ready to spread on a container. */
  readonly cssVariables: Record<string, string | number>;
}

export interface DualSubtitleState {
  readonly primary: SubtitleLine;
  readonly secondary: SubtitleLine;
}

export interface DualSubtitleStateWithChange {
  readonly primary: SubtitleLine;
  readonly secondary: SubtitleLine;
  readonly changed: boolean;
}

export interface DualSubtitleOptions {
  readonly primary: readonly Cue[] | CueTimeline;
  /** The second language's cues. Absent means the secondary line is empty. */
  readonly secondary?: readonly Cue[] | CueTimeline;
  /** Delay for the primary line, milliseconds. */
  readonly primaryDelay?: number;
  /** Delay for the secondary line, kept separate: the two tracks drift apart. */
  readonly secondaryDelay?: number;
  /** Document-level style derived from the file (an ASS `Style:` line). */
  readonly documentStyle?: SubtitleStylePatch;
  /** Layer-specific document styles; take precedence over `documentStyle`. */
  readonly primaryDocumentStyle?: SubtitleStylePatch;
  readonly secondaryDocumentStyle?: SubtitleStylePatch;
  readonly primaryStyle?: SubtitleStyleOverrides;
  readonly secondaryStyle?: SubtitleStyleOverrides;
  readonly includeComments?: boolean;
}

export type DualSubtitleEvents = {
  readonly change: DualSubtitleStateWithChange;
};

/**
 * Two subtitle tracks presented together.
 *
 * Each side owns its timeline, so each keeps its own delay: two files timed
 * against different releases are the normal case, not the exception, and a
 * single shared delay would make one of them wrong.
 */
export class DualSubtitleTimeline {
  readonly primary: CueTimeline;
  readonly secondary: CueTimeline;

  private readonly emitter = new Emitter<DualSubtitleEvents>();
  private readonly primaryBase: SubtitleStyle;
  private readonly secondaryBase: SubtitleStyle;
  private readonly primaryDocumentStyle: SubtitleStylePatch | undefined;
  private readonly secondaryDocumentStyle: SubtitleStylePatch | undefined;
  private readonly primaryOverrides: SubtitleStyleOverrides | undefined;
  private readonly secondaryOverrides: SubtitleStyleOverrides | undefined;
  private lastTime: number | undefined;
  private primaryLine: SubtitleLine;
  private secondaryLine: SubtitleLine;
  private currentState: DualSubtitleState;

  constructor(options: DualSubtitleOptions) {
    const shared: CueTimelineOptions = {
      ...(options.includeComments === undefined
        ? {}
        : { includeComments: options.includeComments }),
    };
    this.primary = toTimeline(options.primary, options.primaryDelay, shared);
    this.secondary = toTimeline(options.secondary ?? [], options.secondaryDelay, shared);
    this.primaryBase = DEFAULT_PRIMARY_STYLE;
    this.secondaryBase = DEFAULT_SECONDARY_STYLE;
    this.primaryDocumentStyle = options.primaryDocumentStyle ?? options.documentStyle;
    this.secondaryDocumentStyle = options.secondaryDocumentStyle ?? options.documentStyle;
    this.primaryOverrides = options.primaryStyle;
    this.secondaryOverrides = options.secondaryStyle;
    this.primaryLine = this.buildLine("primary", NO_CUES);
    this.secondaryLine = this.buildLine("secondary", NO_CUES);
    this.currentState = { primary: this.primaryLine, secondary: this.secondaryLine };
  }

  /** Both lines as they are now (stable snapshot reference between updates). */
  get current(): DualSubtitleState {
    return this.currentState;
  }

  /** Set both delays at once, in milliseconds, refreshing current lines if time is known. */
  setDelays(primaryMs: number, secondaryMs: number): void {
    this.primary.setDelay(primaryMs);
    this.secondary.setDelay(secondaryMs);
    if (this.lastTime !== undefined) {
      this.update(this.lastTime);
    }
  }

  /** Advance both sides. Emits `change` only when a line actually differs. */
  update(time: number): DualSubtitleStateWithChange {
    this.lastTime = time;
    const primaryCues = this.primary.update(time);
    const secondaryCues = this.secondary.update(time);

    // Content comparison, not identity: `at()` hands back a fresh array per
    // query, so identity would report a change on every single frame.
    const primaryChanged = !sameCueSet(primaryCues, this.primaryLine.cues);
    const secondaryChanged = !sameCueSet(secondaryCues, this.secondaryLine.cues);
    const changed = primaryChanged || secondaryChanged;

    if (changed) {
      if (primaryChanged) this.primaryLine = this.buildLine("primary", primaryCues);
      if (secondaryChanged) this.secondaryLine = this.buildLine("secondary", secondaryCues);
      this.currentState = { primary: this.primaryLine, secondary: this.secondaryLine };
      // Coalesced so a scrub produces one render rather than one per frame.
      this.emitter.emitCoalesced("change", {
        primary: this.primaryLine,
        secondary: this.secondaryLine,
        changed,
      });
    }

    return { primary: this.primaryLine, secondary: this.secondaryLine, changed };
  }

  /** Both lines at `time` without dispatching. */
  at(time: number): DualSubtitleState {
    return {
      primary: this.buildLine("primary", this.primary.at(time)),
      secondary: this.buildLine("secondary", this.secondary.at(time)),
    };
  }

  on(
    event: keyof DualSubtitleEvents,
    listener: (state: DualSubtitleStateWithChange) => void,
  ): () => void {
    return this.emitter.on(event, listener);
  }

  /**
   * Combine the active cues of one line into a resolved style.
   *
   * When several cues are open at once their patches are merged in document
   * order, so the later cue wins — the same order they are painted in.
   */
  private buildLine(role: SubtitleLineRole, cues: readonly Cue[]): SubtitleLine {
    const base = role === "primary" ? this.primaryBase : this.secondaryBase;
    const overrides = role === "primary" ? this.primaryOverrides : this.secondaryOverrides;

    let cuePatch: SubtitleStylePatch | undefined;
    for (const cue of cues) {
      const alignment = cue.alignment;
      if (cue.style === undefined && alignment === undefined) continue;
      cuePatch = {
        ...cuePatch,
        ...cue.style,
        // The file's `\an`/`\a` is line-level, so it lands here rather than on
        // the segments. User overrides still come last and still win.
        ...(alignment === undefined ? {} : { position: { alignment } }),
      };
    }

    const docStyle =
      role === "primary" ? this.primaryDocumentStyle : this.secondaryDocumentStyle;
    const style = resolveSubtitleStyle({
      base,
      ...(docStyle === undefined ? {} : { document: docStyle }),
      ...(cuePatch === undefined ? {} : { cue: cuePatch }),
      ...(overrides === undefined ? {} : { overrides }),
    });

    return { role, cues, style, cssVariables: toCssVariables(style) };
  }
}

function toTimeline(
  source: readonly Cue[] | CueTimeline,
  delay: number | undefined,
  options: CueTimelineOptions,
): CueTimeline {
  if (source instanceof CueTimeline) {
    if (delay !== undefined) source.setDelay(delay);
    return source;
  }
  return new CueTimeline(source, { ...options, ...(delay === undefined ? {} : { delay }) });
}
