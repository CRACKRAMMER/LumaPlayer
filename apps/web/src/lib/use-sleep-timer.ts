import { useEffect, useState } from "react";
import { useToast } from "@luma/ui";
import { useI18n } from "./i18n";
import type { LumaSession } from "./session";

// Wall-clock deadline survives throttled timers, track changes and route changes.
export function useSleepTimer(session: LumaSession, active: boolean) {
  const [deadline, setDeadline] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(0);
  const { toast } = useToast();
  const { locale } = useI18n();
  const zh = locale === "zh-CN";

  function start(minutes: number) {
    setRemaining(minutes * 60);
    setDeadline(minutes ? Date.now() + minutes * 60000 : null);
  }

  useEffect(() => {
    if (!deadline) return;
    let expired = false;
    const update = () => {
      if (expired) return;
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (seconds && active) {
        setRemaining(seconds);
        return;
      }
      expired = true;
      setDeadline(null);
      setRemaining(0);
      if (!active) return;
      void session.player.controller
        .pause()
        .then(() => {
          toast({ title: zh ? "定时结束，已暂停播放" : "Sleep timer finished. Playback paused." });
        })
        .catch(() =>
          toast({
            title: zh ? "定时暂停失败" : "Sleep timer could not pause playback",
            variant: "danger",
          }),
        );
    };
    const tick = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    queueMicrotask(update);
    return () => {
      expired = true;
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", update);
    };
  }, [active, deadline, session, toast, zh]);

  return { deadline, remaining, start };
}
export type SleepTimer = ReturnType<typeof useSleepTimer>;
