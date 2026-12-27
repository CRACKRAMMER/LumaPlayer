/**
 * Reading the player, one value at a time.
 *
 * ## The problem these exist to solve
 *
 * `PlayerController` emits `state-changed` on every `timeupdate` — up to display
 * rate — because the position is part of the state machine's state. A component
 * that subscribes to `state-changed` and renders therefore re-renders sixty
 * times a second, and if that component is the controls bar, so does every
 * button in it. § 70 of the brief is about exactly this, and the fix is not to
 * render less but to subscribe to less: a mute button's appearance depends on
 * `muted`, and on nothing else.
 *
 * So each hook here subscribes to the narrowest event that can change its value,
 * and returns a value that is `Object.is`-identical to the previous one when
 * nothing relevant changed. React bails out of a re-render on an identical value
 * even when `setState` was called, which is what makes the narrow subscription
 * worth having: the listener still runs, but the component does not render.
 *
 * ## Why not `useSyncExternalStore`
 *
 * It is the idiomatic tool for this and it is wrong here, for a reason specific
 * to this controller: `getSnapshot` must return a value that is stable between
 * changes, and `getTracks()` and `getBuffered()` build a fresh array on every
 * call. React compares snapshots with `Object.is` on every render, so a
 * `getSnapshot` that allocates a new object each time is an infinite render
 * loop — the exact failure `useSyncExternalStore`'s own documentation warns
 * about. Caching the snapshot in the hook would work, but it would mean the hook
 * owns a copy of the player's state, and a copy is what goes stale.
 *
 * The `useState` + subscription pair below reads the value once at mount and
 * then only when the controller says it changed, which is the same contract
 * without the snapshot-identity requirement.
 *
 * ## What is deliberately absent
 *
 * There is no `usePlayerSnapshot`. A hook returning the whole `PlayerSnapshot`
 * looks convenient and re-renders on every `timeupdate`, which is the thing this
 * module exists to avoid; a component that genuinely needs several fields at
 * once subscribes to several hooks, and the reason it re-renders is then written
 * down where the component is.
 *
 * There is no hook for the quality ladder, because the controller does not
 * expose one: `getCapabilities().qualitySelection` says whether a variant can be
 * chosen, and `selectQuality(id)` chooses one, but nothing lists them. See the
 * note in the package report — it is a gap in the frozen contract, not an
 * omission here.
 */

import { useEffect, useState } from "react";

import type { MediaError, MediaTracks } from "@luma/media-core";
import type { Unsubscribe } from "@luma/shared";
import type {
  BufferedRange,
  EngineCapabilities,
  PlaybackQueue,
  PlaybackState,
  PlaybackStatus,
  PlayerController,
  PlayerSnapshot,
} from "@luma/player-core";

import {
  canAdvance,
  canRetreat,
  canStop,
  canTogglePlay,
  isBusy,
  isErrorRetryable,
  isPlayIntent,
  playbackError,
} from "../lib/transport";

/** The A-B section, as the controller's own snapshot describes it. */
export type AbRepeat = PlayerSnapshot["abRepeat"];

/**
 * The one place a controller subscription becomes React state.
 *
 * `read` and `subscribe` are module-level functions at every call site, never
 * closures, so this hook's effect has stable dependencies and cannot resubscribe
 * on every render. That is not a style preference: a resubscribing effect here
 * would tear down and reattach a listener sixty times a second.
 */
function usePlayerValue<T>(
  controller: PlayerController,
  read: (controller: PlayerController) => T,
  subscribe: (controller: PlayerController, onChange: (value: T) => void) => Unsubscribe,
  /**
   * When the value counts as unchanged.
   *
   * `Object.is` for every value that is a primitive or a stable object, which is
   * all of them except the two bundles below: those are records of booleans,
   * rebuilt on every event, and without a field-wise comparison they would be a
   * new object sixty times a second and React would render every time.
   */
  equal: (previous: T, next: T) => boolean = Object.is,
): T {
  const [value, setValue] = useState(() => read(controller));

  // A controller swapped for another has to be re-read, and the documented way
  // to adjust state when an input changes is during render rather than in an
  // effect: an effect would paint one frame of the previous controller's values.
  // This runs once per controller object, ever.
  const [source, setSource] = useState(controller);
  if (source !== controller) {
    setSource(controller);
    setValue(read(controller));
  }

  useEffect(() => {
    const sync = (next: T): void => {
      setValue((previous) => (equal(previous, next) ? previous : next));
    };
    const unsubscribe = subscribe(controller, sync);
    // Catch transitions that fired between render's initial `useState` read and
    // passive `useEffect` subscription (for example fast local decode errors or
    // metadata arriving while a lazy player screen mounts).
    sync(read(controller));
    return unsubscribe;
  }, [controller, read, subscribe, equal]);

  return value;
}

// --- state ---------------------------------------------------------------

const readState = (controller: PlayerController): PlaybackState => controller.getState();
const subscribeState = (
  controller: PlayerController,
  onChange: (state: PlaybackState) => void,
): Unsubscribe => controller.on("state-changed", (payload) => onChange(payload.state));

/**
 * The whole playback state.
 *
 * Re-renders on every `timeupdate`, because position is part of the state and a
 * component that draws a position has to re-render for it. That is the correct
 * cost for the timeline and the wrong cost for anything else — this is the
 * widest hook here on purpose, and the others exist so a component can avoid it.
 */
export function usePlayerState(controller: PlayerController): PlaybackState {
  return usePlayerValue(controller, readState, subscribeState);
}

const readStatus = (controller: PlayerController): PlaybackStatus => controller.getState().status;
const subscribeStatus = (
  controller: PlayerController,
  onChange: (status: PlaybackStatus) => void,
): Unsubscribe => controller.on("state-changed", (payload) => onChange(payload.state.status));

/**
 * Just the status.
 *
 * A string, so React's identity check makes the `timeupdate` renders disappear:
 * the listener fires sixty times a second and `setStatus` is called with an
 * unchanged string, which React bails out of without rendering. This is the hook
 * the transport buttons and the controls bar use.
 */
export function usePlayerStatus(controller: PlayerController): PlaybackStatus {
  return usePlayerValue(controller, readStatus, subscribeStatus);
}

// --- volume --------------------------------------------------------------

export interface PlayerVolume {
  /** 0–1, as the engine last reported it. */
  readonly volume: number;
  readonly muted: boolean;
}

const readVolume = (controller: PlayerController): PlayerVolume => {
  const snapshot = controller.getSnapshot();
  return { volume: snapshot.volume, muted: snapshot.muted };
};

const sameVolume = (a: PlayerVolume, b: PlayerVolume): boolean =>
  a.volume === b.volume && a.muted === b.muted;

const subscribeVolume = (
  controller: PlayerController,
  onChange: (value: PlayerVolume) => void,
): Unsubscribe =>
  controller.on("volume-changed", (payload) =>
    onChange({ volume: payload.volume, muted: payload.muted }),
  );

/**
 * The volume the engine reports, and whether it is muted.
 *
 * The reported value, not the slider's: the controller treats a volume command
 * as a request and follows what the engine says came of it, so a UI that trusted
 * its own last request would show 40% while a device change had put the element
 * back at 100%.
 */
export function usePlayerVolume(controller: PlayerController): PlayerVolume {
  return usePlayerValue(controller, readVolume, subscribeVolume, sameVolume);
}

// --- tracks, queue, buffered, A-B ----------------------------------------

const readTracks = (controller: PlayerController): MediaTracks => controller.getTracks();

const sameIdList = (
  a: readonly { readonly id: string }[],
  b: readonly { readonly id: string }[],
): boolean => a.length === b.length && a.every((entry, idx) => entry.id === b[idx]?.id);

const sameTracks = (a: MediaTracks, b: MediaTracks): boolean =>
  a === b ||
  (sameIdList(a.video, b.video) &&
    sameIdList(a.audio, b.audio) &&
    sameIdList(a.subtitle, b.subtitle) &&
    sameIdList(a.chapters, b.chapters));

const subscribeTracks = (
  controller: PlayerController,
  onChange: (tracks: MediaTracks) => void,
): Unsubscribe => {
  // Track *availability* arrives with the media; the *selection* changes which
  // track is listed as active. Both are subscribed to because a component that
  // lists tracks renders the list and the selection together.
  const offLoaded = controller.on("media-loaded", (payload) => onChange(payload.tracks));
  const offSelection = controller.on("track-changed", () => onChange(controller.getTracks()));
  return () => {
    offLoaded();
    offSelection();
  };
};

/** Audio, subtitle and video tracks in the loaded source. */
export function usePlayerTracks(controller: PlayerController): MediaTracks {
  return usePlayerValue(controller, readTracks, subscribeTracks, sameTracks);
}

const readQueue = (controller: PlayerController): PlaybackQueue => controller.getQueue();
const subscribeQueue = (
  controller: PlayerController,
  onChange: (queue: PlaybackQueue) => void,
): Unsubscribe => {
  const offContents = controller.on("queue-changed", () => onChange(controller.getQueue()));
  const offEntry = controller.on("queue-entry-changed", () => onChange(controller.getQueue()));
  return () => {
    offContents();
    offEntry();
  };
};

/**
 * The queue: its entries, its order, its repeat and shuffle modes.
 *
 * The transport needs this for one question — whether `next` would go anywhere —
 * and asks it through the queue's own `advance` rather than re-deriving the
 * repeat and shuffle rules here.
 */
export function usePlayerQueue(controller: PlayerController): PlaybackQueue {
  return usePlayerValue(controller, readQueue, subscribeQueue);
}

const readBuffered = (controller: PlayerController): readonly BufferedRange[] =>
  controller.getBuffered();

const sameBuffered = (a: readonly BufferedRange[], b: readonly BufferedRange[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((range, idx) => range.start === b[idx]?.start && range.end === b[idx]?.end));

const subscribeBuffered = (
  controller: PlayerController,
  onChange: (ranges: readonly BufferedRange[]) => void,
): Unsubscribe => controller.on("progress", (payload) => onChange(payload.buffered));

/**
 * The buffered spans, for the timeline's shaded region.
 *
 * Subscribing to `progress` rather than `state-changed` is the point: buffered
 * ranges move rarely, and a timeline that re-rendered them at display rate would
 * rebuild an array of absolutely positioned divs sixty times a second for no
 * change at all.
 */
export function usePlayerBuffered(controller: PlayerController): readonly BufferedRange[] {
  return usePlayerValue(controller, readBuffered, subscribeBuffered, sameBuffered);
}

const readAbRepeat = (controller: PlayerController): AbRepeat => controller.getAbRepeat();
const subscribeAbRepeat = (
  controller: PlayerController,
  onChange: (value: AbRepeat) => void,
): Unsubscribe =>
  controller.on("ab-repeat-changed", (payload) => onChange(payload));

/**
 * The A-B section.
 *
 * The controls that *set* it are a menu, and menus belong to the other half of
 * this package; the timeline is the only thing that can *show* it, which is why
 * the read lives here.
 */
export function usePlayerAbRepeat(controller: PlayerController): AbRepeat {
  return usePlayerValue(controller, readAbRepeat, subscribeAbRepeat);
}

// --- capabilities --------------------------------------------------------

const readCapabilities = (controller: PlayerController): EngineCapabilities =>
  controller.getCapabilities();

const sameCapabilities = (a: EngineCapabilities, b: EngineCapabilities): boolean =>
  a.id === b.id &&
  a.frameStep === b.frameStep &&
  a.frameAccurate === b.frameAccurate &&
  a.screenshot === b.screenshot &&
  a.pictureInPicture === b.pictureInPicture &&
  a.fullscreen === b.fullscreen &&
  a.audioTrackSelection === b.audioTrackSelection &&
  a.subtitleTrackSelection === b.subtitleTrackSelection &&
  a.qualitySelection === b.qualitySelection &&
  a.localFileAccess === b.localFileAccess &&
  a.rateRange.min === b.rateRange.min &&
  a.rateRange.max === b.rateRange.max;

const subscribeCapabilities = (
  controller: PlayerController,
  onChange: (value: EngineCapabilities) => void,
): Unsubscribe => {
  const offState = controller.on("state-changed", (payload) => {
    if (payload.reason === "engine-replaced") {
      onChange(controller.getCapabilities());
    }
  });
  const offLoaded = controller.on("media-loaded", () => {
    onChange(controller.getCapabilities());
  });
  return () => {
    offState();
    offLoaded();
  };
};

/**
 * What the currently attached engine can do.
 *
 * Refreshes when `replaceEngine` swaps between audio/video/streaming engines
 * (e.g. an `<audio>` element replaced by a `<video>` element) while avoiding
 * re-renders on ordinary playback ticks.
 */
export function usePlayerCapabilities(controller: PlayerController): EngineCapabilities {
  return usePlayerValue(controller, readCapabilities, subscribeCapabilities, sameCapabilities);
}

// --- the transport bar, as one subscription ------------------------------

export interface TransportState {
  /** The play button currently means "pause". */
  readonly playing: boolean;
  readonly canTogglePlay: boolean;
  readonly canStop: boolean;
  /** `previous` would do something. */
  readonly canRetreat: boolean;
  /** `next` would go somewhere — asked of the queue's own `advance`. */
  readonly canAdvance: boolean;
  /** The player is working on something the user is waiting for. */
  readonly busy: boolean;
  /** The failure to show, when playback is in an error state. */
  readonly error: MediaError | undefined;
  readonly retryable: boolean;
}

const selectTransport = (controller: PlayerController): TransportState => {
  const state = controller.getState();
  return {
    playing: isPlayIntent(state),
    canTogglePlay: canTogglePlay(state),
    canStop: canStop(state),
    canRetreat: canRetreat(state),
    canAdvance: canAdvance(controller.getQueue()),
    busy: isBusy(state),
    error: playbackError(state),
    retryable: isErrorRetryable(state),
  };
};

const sameTransport = (a: TransportState, b: TransportState): boolean =>
  a.playing === b.playing &&
  a.canTogglePlay === b.canTogglePlay &&
  a.canStop === b.canStop &&
  a.canRetreat === b.canRetreat &&
  a.canAdvance === b.canAdvance &&
  a.busy === b.busy &&
  a.error === b.error &&
  a.retryable === b.retryable;

const readTransport = (controller: PlayerController): TransportState => selectTransport(controller);

const subscribeTransport = (
  controller: PlayerController,
  onChange: (value: TransportState) => void,
): Unsubscribe => {
  const report = (): void => onChange(selectTransport(controller));
  const offState = controller.on("state-changed", report);
  const offQueue = controller.on("queue-changed", report);
  return () => {
    offState();
    offQueue();
  };
};

/**
 * Everything the transport bar needs to know, from one subscription.
 *
 * Eight components each subscribing separately would be eight listeners running
 * on every `timeupdate`; this is one, and the field-wise equality is what keeps
 * the sixty-per-second updates from becoming sixty renders. The predicates
 * themselves are in `src/lib/transport.ts`, so a button's enabled state and the
 * rule it is supposed to represent cannot drift apart.
 */
export function useTransportState(controller: PlayerController): TransportState {
  return usePlayerValue(controller, readTransport, subscribeTransport, sameTransport);
}
