/**
 * The playback state machine.
 *
 * The brief's rule is that playback state must be *one* state, not a pile of
 * loose booleans (`isPlaying`, `isLoading`, `isSeeking`, `hasError`,
 * `isBuffering`). Those five flags describe 32 combinations, of which perhaps
 * nine are reachable, and every consumer has to know which is which — so the
 * tenth combination, the one nobody thought about, is the one that ships as a
 * bug. Here the reachable combinations *are* the type.
 *
 * ## What each state is allowed to carry
 *
 * The union below is not a status string with a bag of optional fields next to
 * it. A state carries exactly the data that is meaningful in it, and nothing
 * else:
 *
 *   - `idle` has no duration, because there is no media to have one. Asking
 *     "how long is this?" before anything is loaded is not a question with a
 *     default answer — it is a question about the wrong state, and the type
 *     says so instead of returning `0` and letting the UI draw `0:00 / 0:00`.
 *   - `error` carries the error and whether retrying could help, so the UI does
 *     not have to reach for a second store to find out what went wrong.
 *   - `buffering` and `seeking` carry `resumeTo`: what to go back to when the
 *     condition clears. Without it, "buffering ended" has no defined
 *     destination and the player invents one — which is how a stall during a
 *     paused video turns into unexpected playback.
 *
 * ## Transient conditions are not orthogonal states
 *
 * A tempting alternative is to model intent (`play`/`pause`) and condition
 * (`ready`/`buffering`/`seeking`) as two independent axes. It is more elegant
 * and it is wrong for this project: the brief names nine flat states, the UI
 * renders one spinner for one status, and two axes would mean the UI computes
 * a nine-cell cross product at every call site. The single union keeps the
 * cross product inside this file, where the rules are tested.
 *
 * The one consequence worth stating: **`buffering` is entered from `playing`
 * or `paused`, never from `seeking`.** A seek into an unbuffered region fires
 * `waiting` on the media element, but the user-visible truth is still "seeking"
 * — the spinner is on screen because of the seek, and the seek is what will
 * finish. Folding it into `buffering` would lose the seek target and leave the
 * timeline showing the old position.
 */

import {
  playbackProgress as mediaPlaybackProgress,
  type MediaError,
  type MediaSource,
  isRetryable,
} from "@luma/media-core";

/**
 * The nine playback states.
 *
 * A plain union of the *names* is exported alongside the state union so that
 * exhaustive switches over a status — which do not need the payload — stay
 * readable.
 */
export type PlaybackStatus =
  "idle" | "loading" | "ready" | "playing" | "paused" | "buffering" | "seeking" | "ended" | "error";

export const PLAYBACK_STATUSES: readonly PlaybackStatus[] = [
  "idle",
  "loading",
  "ready",
  "playing",
  "paused",
  "buffering",
  "seeking",
  "ended",
  "error",
];

/**
 * Duration of a stream that has no end.
 *
 * A live stream has no duration, and `media-core` represents that as
 * `undefined` on `MediaFileInfo`. The player deliberately does *not*: it uses
 * infinity, so that every consumer can do position arithmetic without a
 * special case. `position / duration` is `0` rather than `NaN`, every
 * comparison behaves sensibly, and "is this seekable" is one `Number.isFinite`
 * call. `undefined` would push an `if` into the timeline, the scrubber, the
 * remaining-time readout and the progress bar, and the first one to forget it
 * draws a NaN-width bar.
 */
export const LIVE_DURATION = Number.POSITIVE_INFINITY;

/** Fields carried by every state in which media is loaded. */
interface LoadedPlayback {
  /** Length in seconds, or `LIVE_DURATION`. */
  readonly duration: number;
  /** Current position in seconds. Always finite, never negative. */
  readonly position: number;
}

/** The two states a transient condition can return to. */
export type ResumeTarget = "playing" | "paused";

export type PlaybackState =
  /** Nothing loaded. */
  | { readonly status: "idle" }
  /**
   * A source is being opened. There is no duration yet even if the caller
   * already knows one — the engine has not confirmed it, and a progress bar
   * that fills before playback is possible is a lie.
   */
  | { readonly status: "loading"; readonly source: MediaSource; readonly position: 0 }
  /** Loaded, positioned, and deliberately not playing. Also the state after `stop`. */
  | ({ readonly status: "ready" } & LoadedPlayback)
  | ({ readonly status: "playing" } & LoadedPlayback)
  | ({ readonly status: "paused" } & LoadedPlayback)
  /** Stalled mid-playback. `resumeTo` is what was happening when it stalled. */
  | ({ readonly status: "buffering"; readonly resumeTo: ResumeTarget } & LoadedPlayback)
  /** A seek in flight. `target` is where we are going, `position` where we were. */
  | ({
      readonly status: "seeking";
      readonly target: number;
      readonly resumeTo: ResumeTarget;
    } & LoadedPlayback)
  | ({ readonly status: "ended" } & LoadedPlayback)
  | {
      readonly status: "error";
      readonly error: MediaError;
      /** Whether retrying could plausibly succeed. Permanent failures never are. */
      readonly retryable: boolean;
      /** Present when the failure happened after a source was chosen. */
      readonly source?: MediaSource;
    };

/**
 * The events the machine accepts.
 *
 * These are *inputs to the state machine*, and are deliberately not the same
 * thing as the events the controller emits to the UI. `playing` here means "the
 * engine reports playback has begun"; the emitted `play` event is a notification
 * the UI renders. Conflating the two is how a state machine ends up containing
 * UI concerns.
 */
export type PlaybackEvent =
  | { readonly type: "load"; readonly source: MediaSource }
  | { readonly type: "loaded"; readonly duration: number }
  | { readonly type: "duration"; readonly duration: number }
  | { readonly type: "load-failed"; readonly error: MediaError }
  | { readonly type: "play" }
  | { readonly type: "playing" }
  | { readonly type: "pause" }
  | { readonly type: "paused" }
  | { readonly type: "seek"; readonly to: number }
  | { readonly type: "seeked"; readonly at: number }
  | { readonly type: "buffering" }
  | { readonly type: "buffered" }
  | { readonly type: "time"; readonly position: number }
  | { readonly type: "ended" }
  | { readonly type: "stop" }
  | { readonly type: "error"; readonly error: MediaError };

/** What happened when an event was handed to the machine. */
export type TransitionOutcome =
  /** The state changed. */
  | "applied"
  /** Legal, but a no-op in this state — a redundant `pause` while paused. */
  | "ignored"
  /**
   * Not legal in this state. The state is unchanged. This is the interesting
   * one: it means an engine emitted something it should not have, or a caller
   * raced a command against a state that had already moved on. It is reported
   * rather than thrown because a media element is allowed to be surprising, and
   * a player that crashes on a stray `seeked` is worse than one that logs it.
   */
  | "rejected";

export interface PlaybackTransition {
  readonly state: PlaybackState;
  readonly outcome: TransitionOutcome;
  /** Kebab-case slug, always present. Stable enough for tests to assert on. */
  readonly reason: string;
}

const applied = (state: PlaybackState, reason: string): PlaybackTransition => ({
  state,
  outcome: "applied",
  reason,
});

const ignored = (state: PlaybackState, reason: string): PlaybackTransition => ({
  state,
  outcome: "ignored",
  reason,
});

const rejected = (state: PlaybackState, reason: string): PlaybackTransition => ({
  state,
  outcome: "rejected",
  reason,
});

/** The initial state of a player that has never loaded anything. */
export const IDLE_PLAYBACK: PlaybackState = { status: "idle" };

// --- Queries ---------------------------------------------------------------

export function isLoaded(
  state: PlaybackState,
): state is Extract<PlaybackState, { duration: number }> {
  return "duration" in state;
}

/** True only while the engine is actually advancing. */
export function isPlaying(state: PlaybackState): boolean {
  return state.status === "playing";
}

/**
 * True when playback is happening *or* is about to resume on its own.
 *
 * This is what a transport button renders: a stall mid-playback still shows
 * "pause", because pressing it is what the user wants to do. `isPlaying` is for
 * logic that must know whether time is advancing right now.
 */
export function isActive(state: PlaybackState): boolean {
  if (state.status === "playing") return true;
  if (state.status === "buffering" || state.status === "seeking") {
    return state.resumeTo === "playing";
  }
  return false;
}

/** True when a seek can be attempted. */
export function canSeek(state: PlaybackState): boolean {
  if (!isLoaded(state)) return false;
  return Number.isFinite(state.duration);
}

/** True for an unseekable stream with no known end. */
export function isLive(state: PlaybackState): boolean {
  return isLoaded(state) && state.duration === LIVE_DURATION;
}

export function playbackPosition(state: PlaybackState): number {
  return isLoaded(state) ? state.position : 0;
}

export function playbackDuration(state: PlaybackState): number | undefined {
  return isLoaded(state) ? state.duration : undefined;
}

/**
 * Position as 0–1, or `undefined` when there is no meaningful fraction.
 *
 * Live streams have no fraction — the concept does not apply, and returning
 * `0` would make a live stream render as "at the very start" forever.
 *
 * Named for what it returns rather than `playbackProgress`, which is what
 * `media-core` and this package's `resume` module both already call something
 * else. The arithmetic is `media-core`'s, so the two cannot drift.
 */
export function playbackFraction(state: PlaybackState): number | undefined {
  if (!isLoaded(state)) return undefined;
  return mediaPlaybackProgress(state.duration, state.position);
}

// --- Guards ----------------------------------------------------------------

/**
 * Keep a number usable as a position.
 *
 * Media elements report `NaN` for `currentTime` before metadata arrives and for
 * `duration` on a stream whose length is unknown, and a `NaN` that reaches state
 * spreads: every subsequent comparison is false, so a scrubber stops moving and
 * a `position >= duration` completion check never fires. `media-core` holds the
 * same invariant for track numbers; this is the playback-side equivalent.
 */
function safePosition(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Keep a duration usable, mapping the media element's "no known end" to
 * `LIVE_DURATION` rather than to zero.
 *
 * A live `<video>` reports `duration === Infinity`, and some streams report
 * `NaN` or `0` while they are still opening. All three mean the same thing to
 * the player: there is no end to seek towards.
 */
function safeDuration(value: number): number {
  if (value === LIVE_DURATION) return LIVE_DURATION;
  return Number.isFinite(value) && value > 0 ? value : LIVE_DURATION;
}

/**
 * Apply an incoming position to a loaded state, clamping to the duration and
 * refusing to move *backwards* to a stale value during a seek.
 *
 * While a seek is in flight the element keeps reporting the old `currentTime`
 * until the seek lands. Accepting that would snap the timeline back to where
 * the user just dragged away from, which reads as the scrubber being broken.
 */
function withPosition<S extends LoadedPlayback>(state: S, position: number): S {
  const next = clamp(safePosition(position, state.position), 0, state.duration);
  if (next === state.position) return state;
  return { ...state, position: next };
}

// --- The machine -----------------------------------------------------------

/**
 * Apply one event to the current state.
 *
 * Pure, total, and never throws. Callers that care whether an event was
 * unexpected should look at `outcome`; callers that do not can use the returned
 * state alone.
 */
export function reducePlayback(state: PlaybackState, event: PlaybackEvent): PlaybackTransition {
  switch (event.type) {
    case "load":
      // Loading a new source is always legal, including over an error: opening
      // something else is the most natural response to "this file failed".
      return applied({ status: "loading", source: event.source, position: 0 }, "source-loading");

    case "loaded": {
      if (state.status !== "loading") {
        return rejected(state, "loaded-without-load");
      }
      return applied(
        { status: "ready", duration: safeDuration(event.duration), position: 0 },
        "metadata-ready",
      );
    }

    case "duration": {
      if (!isLoaded(state)) {
        return rejected(state, "duration-without-source");
      }
      const duration = safeDuration(event.duration);
      if (duration === state.duration) {
        return ignored(state, "duration-unchanged");
      }
      const position = clamp(state.position, 0, duration);
      if (state.status === "seeking") {
        const target = clamp(state.target, 0, duration);
        return applied({ ...state, duration, position, target }, "duration-changed");
      }
      return applied({ ...state, duration, position }, "duration-changed");
    }

    case "load-failed":
      // Only meaningful while loading. After a successful load, a later failure
      // arrives as `error`, which carries different expectations.
      if (state.status !== "loading") return rejected(state, "load-failed-without-load");
      return applied(failTo(state, event.error, state.source), "load-failed");

    case "error":
      // A failure is legal from anywhere except idle, where there is nothing to
      // fail. A driver that reports one there has a bug worth surfacing.
      if (state.status === "idle") return rejected(state, "error-while-idle");
      return applied(failTo(state, event.error, sourceOf(state)), "engine-error");

    case "play":
      return applyPlay(state);

    case "playing": {
      if (state.status === "playing") return ignored(state, "already-playing");
      // The engine says playback began. Legal from any state where media is
      // loaded, because it is a *report* and may overtake our own bookkeeping —
      // `play()` resolves after the element has already started.
      if (!isLoaded(state)) return rejected(state, "playing-without-source");
      return applied({ ...state, status: "playing", position: settlePosition(state) }, "playing");
    }

    case "pause":
      return applyPause(state);

    case "paused": {
      if (state.status === "paused") return ignored(state, "already-paused");
      if (state.status === "ended") return ignored(state, "already-ended");
      if (!isLoaded(state)) return rejected(state, "paused-without-source");
      // A `paused` report while we believe we are playing is the engine
      // correcting us — an autoplay refusal, a policy block, a device error the
      // engine handles internally. Trust the engine.
      return applied({ ...state, status: "paused", position: settlePosition(state) }, "paused");
    }

    case "seek": {
      // `isLoaded` is what rejects `idle`, `loading` and `error` together:
      // none of those carry a duration, so none can be seeked to a position.
      if (!isLoaded(state)) return rejected(state, "seek-without-source");
      if (!Number.isFinite(state.duration)) return rejected(state, "seek-on-live");
      if (state.status === "ended") {
        // Seeking in an ended item resumes it: the user dragged the scrubber
        // backwards, which unambiguously means "play from here".
        return applied(
          { ...state, status: "playing", position: clampSeekTarget(state, event.to) },
          "seek-from-end",
        );
      }
      if (state.status === "seeking") {
        // A second seek while one is in flight is normal — a user dragging a
        // scrubber generates dozens. The later target wins.
        return applied({ ...state, target: clampSeekTarget(state, event.to) }, "seek-retargeted");
      }

      return applied(
        {
          ...state,
          status: "seeking",
          target: clampSeekTarget(state, event.to),
          resumeTo:
            state.status === "playing"
              ? "playing"
              : state.status === "buffering"
                ? state.resumeTo
                : "paused",
        },
        "seeking",
      );
    }

    case "seeked": {
      if (!isLoaded(state)) return rejected(state, "seeked-without-source");

      if (state.status === "seeking") {
        // A `NaN` here would be an element reporting a position it does not
        // have; the seek target is the better answer, and it is what the UI is
        // already showing.
        const landed = Number.isFinite(event.at) ? event.at : state.target;
        return applied(
          {
            ...withPosition(state, landed),
            status: state.resumeTo === "playing" ? "playing" : "paused",
          },
          "seek-completed",
        );
      }

      // A `seeked` we never asked for — the element repositioning itself, which
      // a live-to-VOD transition can cause. Applied rather than rejected: the
      // element's position is the truth, and the state's job is to reflect it.
      const moved = withPosition(state, event.at);
      return moved === state ? ignored(state, "seeked-unchanged") : applied(moved, "seeked");
    }

    case "buffering": {
      if (!isLoaded(state)) return rejected(state, "buffering-without-source");
      if (state.status === "buffering") return ignored(state, "already-buffering");
      // Per the module note, a stall during a seek stays `seeking`: the seek is
      // still what the user is waiting for, and `seeking` holds the target.
      if (state.status === "seeking") return ignored(state, "buffering-during-seek");
      if (state.status !== "playing" && state.status !== "paused") {
        return rejected(state, "buffering-not-playing");
      }
      return applied(
        {
          ...state,
          status: "buffering",
          resumeTo: state.status === "playing" ? "playing" : "paused",
        },
        "buffering",
      );
    }

    case "buffered": {
      if (state.status !== "buffering") return ignored(state, "not-buffering");
      // Note this cannot resurrect playback the user stopped: `pause` moves out
      // of `buffering` into `paused`, so a stall the user cancelled is already
      // `paused` by the time the buffer fills.
      return applied(
        { ...state, status: state.resumeTo === "playing" ? "playing" : "paused" },
        "buffer-filled",
      );
    }

    case "time": {
      if (!isLoaded(state)) return rejected(state, "time-without-source");
      if (state.status === "seeking") return ignored(state, "time-during-seek");
      const moved = withPosition(state, event.position);
      return moved === state ? ignored(state, "time-unchanged") : applied(moved, "time-update");
    }

    case "ended": {
      if (!isLoaded(state)) return rejected(state, "ended-without-source");
      if (state.status === "ended") return ignored(state, "already-ended");
      // The element's `ended` is authoritative for position when duration is
      // finite; for a live stream ending without a finite duration, keep the
      // last finite position so `position` never becomes `Infinity`.
      const position = Number.isFinite(state.duration) ? state.duration : state.position;
      return applied({ ...state, status: "ended", position }, "ended");
    }

    case "stop": {
      if (state.status === "idle") return ignored(state, "already-idle");
      if (!isLoaded(state)) {
        // Stopping during `loading` unloads entirely: there is nothing to hold
        // a position in, and the caller asked for the media to be released.
        return applied(IDLE_PLAYBACK, "stopped-while-loading");
      }
      // Stop keeps the source loaded and returns to the start. Unloading is a
      // separate, deliberate act; conflating them means a `stop()` in a queue
      // forces a full reload before the next track.
      return applied({ ...state, status: "ready", position: 0 }, "stopped");
    }
  }
}

/**
 * The position a state should carry once it settles.
 *
 * While a seek is in flight the visible position is the *target*: the user
 * dragged the scrubber there and the UI is already showing it optimistically.
 * An engine report that arrives mid-seek (`playing`, `paused`) must settle to
 * that target, not to the stale pre-seek position — otherwise pressing pause
 * during a seek snaps the scrubber back to where the user dragged *from*, which
 * reads as the seek having been cancelled.
 */
function settlePosition(state: PlaybackState & LoadedPlayback): number {
  return state.status === "seeking" ? state.target : state.position;
}

/**
 * A play request from the user, which is legal from every state but with a
 * different answer in each.
 *
 * Extracted from the `reducePlayback` switch rather than inlined as a nested
 * switch. Both work, but a nested switch defeats ESLint's `no-fallthrough`
 * analysis: the rule cannot prove an inner switch covers every case, so it
 * reports the *outer* case as falling into the next one. The alternatives were
 * to add a `default` clause — which would silence the very exhaustiveness check
 * TypeScript is giving us, and let a new status go unhandled — or to disable
 * the rule. A named function that returns keeps both checks live: TypeScript
 * still proves this is exhaustive because the return type admits no path out
 * without a value, and ESLint sees an ordinary `return` at the call site.
 */
function applyPlay(state: PlaybackState): PlaybackTransition {
  switch (state.status) {
    case "idle":
      return rejected(state, "play-without-source");
    case "loading":
      return rejected(state, "play-while-loading");
    case "playing":
      return ignored(state, "already-playing");
    case "buffering":
      if (state.resumeTo === "playing") return ignored(state, "already-resuming");
      return applied({ ...state, resumeTo: "playing" }, "resume-after-buffering");
    case "ended":
      // Play after the end means "start over" — the universal behaviour of
      // every transport control, and the reason this is not `ignored`.
      return applied({ ...state, status: "playing", position: 0 }, "replay-from-end");
    case "ready":
    case "paused":
      // `ready` means loaded-but-not-started. Pressing play moves to `playing`
      // optimistically; the engine confirms with `playing`, and a failure
      // arrives as `error`.
      return applied({ ...state, status: "playing" }, "play-requested");
    case "seeking":
      // Resuming while a seek is in flight: record the intent and let the seek
      // finish. Starting playback now would fight the seek.
      if (state.resumeTo === "playing") return ignored(state, "already-resuming");
      return applied({ ...state, resumeTo: "playing" }, "resume-after-seek");
    case "error":
      return rejected(state, "play-after-error");
  }
}

/**
 * A pause request from the user, or a completion report from the engine.
 *
 * Extracted for the same reason as `applyPlay` — see the note there.
 */
function applyPause(state: PlaybackState): PlaybackTransition {
  switch (state.status) {
    case "idle":
      return rejected(state, "pause-without-source");
    case "loading":
      return rejected(state, "pause-while-loading");
    case "paused":
      return ignored(state, "already-paused");
    case "ended":
      return ignored(state, "already-ended");
    case "error":
      return rejected(state, "pause-after-error");
    case "playing":
    case "ready":
    case "buffering":
      return applied(pauseTo(state), "pause-requested");
    case "seeking":
      if (state.resumeTo === "paused") return ignored(state, "already-pausing");
      return applied(pauseTo(state), "pause-requested");
  }
}

/**
 * Clamp a requested seek target into the seekable range.
 *
 * This is deliberately not `safePosition`, which is for *reports*. A negative
 * `currentTime` from the element is a glitch to be ignored, but a negative seek
 * target is a user dragging a scrubber to the left edge, where float rounding
 * routinely lands a hair below zero — and the meaning is unambiguous. Treating
 * it as nonsense made dragging to the very start a no-op, leaving the player
 * where it already was.
 *
 * `NaN` is the genuinely meaningless case: it names no position, so the player
 * stays where it is rather than jumping somewhere nobody asked for. The
 * infinities are *not* meaningless — they are "the end" and "the start".
 */
function clampSeekTarget(state: LoadedPlayback, to: number): number {
  if (Number.isNaN(to)) return state.position;
  return clamp(to, 0, state.duration);
}

function pauseTo(state: PlaybackState): PlaybackState {
  if (!isLoaded(state)) return state;
  // Pausing mid-seek keeps the seek: it is still going somewhere, we just no
  // longer intend to resume when it lands.
  if (state.status === "seeking") {
    return { ...state, resumeTo: "paused", position: state.target };
  }
  return { ...state, status: "paused", position: state.position };
}

function sourceOf(state: PlaybackState): MediaSource | undefined {
  if (state.status === "loading") return state.source;
  if (state.status === "error") return state.source;
  return undefined;
}

/**
 * Build the error state, preserving whatever we know about the source.
 *
 * `retryable` is derived here rather than passed in, using `media-core`'s
 * taxonomy, so that a permanent failure cannot be marked retryable by a caller
 * that forgot. The brief is explicit that a permanent error — an unsupported
 * codec being the named example — must never be retried.
 */
function failTo(
  state: PlaybackState,
  error: MediaError,
  source: MediaSource | undefined,
): PlaybackState {
  return {
    status: "error",
    error,
    retryable: isRetryable(error),
    ...(source === undefined ? {} : { source }),
  };
}

/** `"playing"` / `"paused"`, for a log line or an aria-live region. */
export function describePlayback(state: PlaybackState): string {
  switch (state.status) {
    case "idle":
      return "Nothing loaded";
    case "loading":
      return "Loading";
    case "ready":
      return "Ready";
    case "playing":
      return "Playing";
    case "paused":
      return "Paused";
    case "buffering":
      return "Buffering";
    case "seeking":
      return "Seeking";
    case "ended":
      return "Finished";
    case "error":
      return state.error.message;
  }
}
