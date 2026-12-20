import { useCallback, useSyncExternalStore } from "react";
import { playbackPosition, type PlayerController } from "@luma/player-core";

/**
 * Read the authoritative clock after a seek, including when paused. Browsers
 * may send the last timeupdate before seeked. A queued update can also carry
 * the previous position. The primitive snapshot needs no mutable cache.
 */
export function useCurrentTime(controller: PlayerController | undefined): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!controller) return () => {};
      const offs = [
        controller.on("time-update", notify),
        controller.on("seeked", notify),
        controller.on("media-loaded", notify),
        controller.on("source-changed", notify),
      ];
      return () => {
        for (const off of offs) off();
      };
    },
    [controller],
  );
  const getTime = () => (controller ? playbackPosition(controller.getState()) : 0);
  return useSyncExternalStore(subscribe, getTime, () => 0);
}
