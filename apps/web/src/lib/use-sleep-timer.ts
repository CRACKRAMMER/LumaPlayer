import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useToast } from "@luma/ui";
import { useI18n } from "./i18n";
import type { LumaSession, SleepTimerSnapshot } from "./session";

/**
 * Subscribe only to the sleep timer snapshot (1s ticks while running).
 * Use inside PlayerScreen so the AppShell never re-renders every second.
 */
export function useSleepTimerState(session: LumaSession): SleepTimerSnapshot {
  return useSyncExternalStore(
    session.sleepTimer.subscribe,
    session.sleepTimer.getSnapshot,
    session.sleepTimer.getSnapshot,
  );
}

/**
 * Wires sleep timer active state and expiration toasts without forcing the caller
 * to re-render on every 1s countdown tick.
 */
export function useSleepTimerController(session: LumaSession, active: boolean): void {
  const { toast } = useToast();
  const { locale } = useI18n();
  const zh = locale === "zh-CN";

  useEffect(() => {
    session.sleepTimer.setActive(active);
  }, [session, active]);

  useEffect(() => {
    return session.sleepTimer.onExpire((ok) => {
      if (ok) {
        toast({ title: zh ? "定时结束，已暂停播放" : "Sleep timer finished. Playback paused." });
      } else {
        toast({
          title: zh ? "定时暂停失败" : "Sleep timer could not pause playback",
          variant: "danger",
        });
      }
    });
  }, [session, toast, zh]);
}

// Wall-clock deadline survives throttled timers, track changes and route changes.
export function useSleepTimer(session: LumaSession, active: boolean) {
  useSleepTimerController(session, active);
  const { deadline, remaining } = useSleepTimerState(session);

  const start = useCallback(
    (minutes: number) => {
      session.sleepTimer.start(minutes);
    },
    [session],
  );

  return { deadline, remaining, start };
}
export type SleepTimer = ReturnType<typeof useSleepTimer>;
