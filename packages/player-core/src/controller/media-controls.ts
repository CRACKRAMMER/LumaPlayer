import type { PlayerController } from "./index";
import { historyCurrent } from "./history";
import { isActive, isLoaded, canSeek, playbackPosition, playbackDuration } from "../state";
import { advance } from "../queue";

// Structural UI adapter. Keep React, rendering and application policy out of the engine.
export function mediaControls(player: PlayerController) {
  function read() {
    // Read lightweight accessors directly instead of `getSnapshot()`, which
    // recomputes tracks/capabilities/qualities on every `time-update` tick.
    const state = player.getState();
    const volume = player.getVolume();
    const muted = player.isMuted();
    const rate = player.getRate();
    const buffered = player.getBuffered();
    const history = player.getHistory();
    const queue = player.getQueue();
    const position = playbackPosition(state);
    return {
      position,
      duration: playbackDuration(state) ?? 0,
      volume,
      muted,
      rate,
      playing:
        state.status === "seeking" || state.status === "buffering"
          ? state.resumeTo === "playing"
          : isActive(state),
      ended: state.status === "ended",
      busy:
        state.status === "loading" || state.status === "buffering" || state.status === "seeking",
      canPlay: isLoaded(state),
      canSeek: canSeek(state),
      canPrevious: isLoaded(state),
      canNext: advance(queue, "user").entry !== undefined,
      buffered:
        buffered.find((range) => range.start <= position && range.end >= position)?.end ?? 0,
      sourceId: historyCurrent(history)?.source.id,
      error: state.status === "error" ? state.error.message : undefined,
    };
  }
  let snapshot = read();
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;
  function refresh(): boolean {
    const next = read();
    if (
      (Object.keys(next) as (keyof typeof next)[]).some(
        (key) => !Object.is(next[key], snapshot[key]),
      )
    ) {
      snapshot = next;
      return true;
    }
    return false;
  }
  return {
    getSnapshot() {
      if (!off) refresh();
      return snapshot;
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      if (!off) {
        off = player.subscribe(() => {
          if (refresh()) {
            listeners.forEach((notify) => notify());
          }
        });
        refresh();
      }
      return () => {
        listeners.delete(fn);
        if (!listeners.size) {
          off?.();
          off = undefined;
        }
      };
    },
    play: () => player.play(),
    pause: () => player.pause(),
    stop: () => player.stop(),
    seek: (seconds: number) => player.seek(seconds),
    setRate: (value: number) => player.setRate(value),
    setVolume: (value: number) => player.setVolume(value),
    setMuted: (value: boolean) => player.setMuted(value),
  };
}
