/**
 * The player's event vocabulary.
 *
 * The brief's rule (§ 九十三) is that events must be a defined set, and that
 * ad-hoc strings must not be passed around. So there is one map, it is typed,
 * and both the engine-facing and UI-facing subscriptions are keyed by it.
 *
 * ## Two shapes, on purpose
 *
 * `PlayerEvents` is a *map*, which is what `Emitter` needs so that
 * `on("time-update", listener)` infers the payload type.
 *
 * `PlayerEvent` is the same information flattened into a discriminated union,
 * which is what the brief's `subscribe(listener)` needs — a single handler that
 * receives everything and switches on `type`.
 *
 * Both exist because both call styles are legitimate and neither is a special
 * case of the other: per-event subscription is what a React component wants
 * (subscribe to the two events it renders), and the single listener is what a
 * logger, an OS media-session adapter or a test harness wants.
 *
 * ## What is deliberately absent
 *
 * There is no generic `change` event carrying the whole state. The state is
 * available synchronously from `controller.getState()`, and re-emitting it on
 * every change would either duplicate `state-changed` or push callers into
 * comparing whole state objects to find out what moved. Subscribers that want
 * the state listen to `state-changed`; subscribers that render a control listen
 * to the specific thing that control shows.
 */

import type { MediaError, MediaSource, MediaTracks } from "@luma/media-core";
import type { PlaybackState } from "./state";

/** A contiguous buffered span, in seconds. Mirrors `TimeRanges` without the DOM. */
export interface BufferedRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Declared as a type alias rather than an interface, and that is load-bearing:
 * `Emitter<Events extends Record<string, unknown>>` is satisfied by a type alias
 * with an implicit index signature but *not* by an interface, which never gets
 * one. As an interface this compiles here and fails at every `new
 * Emitter<PlayerEvents>()` in the package.
 */
export type PlayerEvents = {
  /** A new source was chosen. Fires before loading begins. */
  "source-changed": { readonly source: MediaSource | undefined };
  /**
   * The state machine moved.
   *
   * `reason` is the transition slug from `reducePlayback`, which is what makes
   * a playback bug diagnosable from a log: "buffering → playing" is routine,
   * "buffering → playing (buffer-filled)" after a user pause is not.
   */
  "state-changed": {
    readonly state: PlaybackState;
    readonly previous: PlaybackState;
    readonly reason: string;
  };
  /** Metadata arrived: duration is known and tracks are available. */
  "media-loaded": {
    readonly source: MediaSource;
    readonly duration: number;
    readonly tracks: MediaTracks;
  };
  /** Duration changed after load — a stream that grew, or a remux that finished. */
  "duration-changed": { readonly duration: number };
  play: { readonly position: number };
  pause: { readonly position: number };
  seeking: { readonly target: number; readonly position: number };
  seeked: { readonly position: number };
  buffering: { readonly position: number };
  buffered: { readonly position: number };
  /**
   * The position moved. High frequency — up to display rate — which is why the
   * controller emits it coalesced and why the UI subscribes with a `Signal`
   * rather than through React state on every frame.
   */
  "time-update": { readonly position: number; readonly duration: number };
  /** The buffered spans changed. Separate from `time-update`: they move rarely. */
  progress: { readonly buffered: readonly BufferedRange[] };
  /** The active audio or subtitle track changed. `null` means "none". */
  "track-changed": {
    readonly kind: "audio" | "subtitle";
    readonly id: string | null;
  };
  "rate-changed": { readonly rate: number };
  "volume-changed": { readonly volume: number; readonly muted: boolean };
  ended: { readonly source: MediaSource | undefined };
  error: { readonly error: MediaError; readonly retryable: boolean };
  /** The queue's contents or order changed. */
  "queue-changed": { readonly length: number; readonly index: number };
  /** A different queue entry became current. */
  "queue-entry-changed": { readonly index: number };
  /**
   * The A-B section changed: A marked, B marked, or the section cleared.
   *
   * Carries both ends rather than a delta, because every consumer renders the
   * whole section — a control showing "0:12 – 0:34" has no use for "B moved".
   */
  "ab-repeat-changed": {
    readonly a: number | undefined;
    readonly b: number | undefined;
  };
};

export type PlayerEventName = keyof PlayerEvents;

/**
 * Every event as a discriminated union member.
 *
 * `{ type: "play", payload: { position } }` — flattened so that a single
 * handler can `switch (event.type)` and get the payload narrowed with it, which
 * a `{ type, payload }` pair of separate type parameters cannot do as cleanly.
 */
export type PlayerEvent = {
  [K in PlayerEventName]: { readonly type: K; readonly payload: PlayerEvents[K] };
}[PlayerEventName];

/**
 * The single-listener subscription shape the brief specifies for engines.
 *
 * Returns an unsubscribe function rather than requiring a matching `off`, so a
 * caller cannot unsubscribe the wrong listener or forget to.
 */
export type PlaybackListener = (event: PlayerEvent) => void;

export function playerEvent<K extends PlayerEventName>(
  type: K,
  payload: PlayerEvents[K],
): PlayerEvent {
  return { type, payload } as PlayerEvent;
}

/**
 * The names, for exhaustive iteration in tests and diagnostics.
 *
 * Kept as a literal tuple rather than `Object.keys` of a sample object so that
 * adding a member to `PlayerEvents` without adding it here is a type error.
 */
export const PLAYER_EVENT_NAMES = [
  "source-changed",
  "state-changed",
  "media-loaded",
  "duration-changed",
  "play",
  "pause",
  "seeking",
  "seeked",
  "buffering",
  "buffered",
  "time-update",
  "progress",
  "track-changed",
  "rate-changed",
  "volume-changed",
  "ended",
  "error",
  "queue-changed",
  "queue-entry-changed",
  "ab-repeat-changed",
] as const satisfies readonly PlayerEventName[];

/**
 * Events that must never be coalesced.
 *
 * `time-update` and `progress` are emitted through `emitCoalesced` because a
 * media element fires them far faster than a display refreshes, and a listener
 * that runs four times per frame is doing three times the work for none of the
 * benefit. Everything else is a discrete occurrence: skipping one would lose
 * information, so they dispatch synchronously.
 *
 * This list exists so that the distinction is data rather than a rule each call
 * site has to remember.
 */
export const COALESCED_EVENTS: readonly PlayerEventName[] = ["time-update", "progress"];

export function isCoalesced(event: PlayerEventName): boolean {
  return COALESCED_EVENTS.includes(event);
}
