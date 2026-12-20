import { useEffect, useId, useState } from "react";

import { resolveTarget, type MediaSource } from "@luma/media-core";
import { formatTimelineTime, usePlayerState } from "@luma/media-ui";
import { canSeek, playbackDuration, playbackPosition } from "@luma/player-core";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  TextField,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { ClockIcon, PlusIcon, TrashIcon } from "./icons";

// Keep only media identifiers and seconds. Bookmarks survive page navigation
// within one session without keeping the session or file objects alive.
const bookmarks = new WeakMap<LumaSession, Map<string, readonly number[]>>();

export function parseSeekTime(value: string): number | undefined {
  const text = value.trim().replaceAll("：", ":");
  if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(text)) return undefined;
  const seconds = text.split(":").reduce((total, field) => total * 60 + Number(field), 0);
  return seconds <= Number.MAX_SAFE_INTEGER ? seconds : undefined;
}

export function TimeNavigation({ session, source }: { session: LumaSession; source: MediaSource }) {
  const media = resolveTarget(source);
  // A change of track closes the old form, including any in-flight seek errors.
  return <TimeDialog key={media.id} session={session} mediaId={media.id} />;
}

function TimeDialog({ session, mediaId }: { session: LumaSession; mediaId: string }) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const { controller } = session.player;
  const state = usePlayerState(controller);
  const duration = playbackDuration(state) ?? 0;
  const enabled = canSeek(state) && duration > 0;
  const title = zh ? "时间与书签" : "Time & bookmarks";
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState(session);
  const [marks, setMarks] = useState<readonly number[]>(
    () => bookmarks.get(session)?.get(mediaId) ?? [],
  );
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const id = useId();
  const clock = (seconds: number) => formatTimelineTime(seconds, duration);

  if (owner !== session) {
    setOwner(session);
    setMarks(bookmarks.get(session)?.get(mediaId) ?? []);
    changeOpen(false);
  }

  useEffect(() => {
    if (!enabled || open) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        !event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.key.toLowerCase() !== "t"
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      if (
        document.querySelector(
          'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"]',
        )
      )
        return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [enabled, open]);

  function changeOpen(next: boolean) {
    setOpen(next);
    setValue("");
    setError(undefined);
  }

  function save(next: readonly number[]) {
    const map = bookmarks.get(session) ?? new Map<string, readonly number[]>();
    if (next.length === 0) map.delete(mediaId);
    else map.set(mediaId, next);
    bookmarks.set(session, map);
    setMarks(next);
  }

  function addCurrent() {
    const current = controller.getState();
    if (!canSeek(current)) return;
    const second = Math.floor(playbackPosition(current));
    if (!marks.includes(second)) save([...marks, second].sort((a, b) => a - b));
  }

  async function jump(seconds: number | undefined) {
    const current = controller.getState();
    if (!canSeek(current)) return;
    if (seconds === undefined) {
      setError(zh ? "请输入秒数、分:秒或时:分:秒。" : "Enter seconds, mm:ss or hh:mm:ss.");
      return;
    }
    if (seconds > (playbackDuration(current) ?? 0)) {
      setError(
        zh ? `跳转时间不能超过 ${clock(duration)}。` : `Choose a time up to ${clock(duration)}.`,
      );
      return;
    }
    try {
      await controller.seek(seconds);
      changeOpen(false);
    } catch {
      setError(zh ? "无法跳转到此时间，请重试。" : "Could not seek to this time. Try again.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!enabled}
          aria-keyshortcuts="Control+t"
          title={`${title} (Ctrl+T)`}
          className="gap-1.5"
        >
          <ClockIcon className="size-4" />
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md space-y-5">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
            <DialogDescription className="text-sm text-text-muted">
              {zh ? "书签仅在本次使用期间保留。" : "Bookmarks are kept for this session only."}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" size="sm" variant="ghost">
              {t.actions.close}
            </Button>
          </DialogClose>
        </div>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void jump(parseSeekTime(value));
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={id} className="text-sm font-medium">
              {zh ? "跳转到" : "Go to time"}
            </label>
            <span className="text-xs tabular-nums text-text-muted">
              {clock(playbackPosition(state))} / {clock(duration)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <TextField
              id={id}
              autoFocus
              autoComplete="off"
              value={value}
              disabled={!enabled}
              aria-describedby={`${id}-hint`}
              aria-invalid={!!error}
              placeholder="01:23:45"
              className="min-w-0 flex-1 tabular-nums"
              onChange={(e) => {
                setValue(e.target.value);
                setError(undefined);
              }}
            />
            <Button type="submit" disabled={!enabled || !value.trim()}>
              {zh ? "跳转" : "Go"}
            </Button>
          </div>
          <p id={`${id}-hint`} className="text-xs text-text-muted">
            {zh ? "支持秒数、分:秒和时:分:秒" : "Seconds, mm:ss or hh:mm:ss"}
          </p>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </form>
        <section className="space-y-2 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-sm font-medium">{zh ? "书签" : "Bookmarks"}</h3>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={addCurrent}
              disabled={!enabled || marks.includes(Math.floor(playbackPosition(state)))}
              className="gap-1"
            >
              <PlusIcon className="size-4" />
              {zh ? "标记当前位置" : "Bookmark current time"}
            </Button>
          </div>
          {!marks.length ? (
            <p className="py-2 text-sm text-text-muted">
              {zh ? "当前媒体还没有书签" : "No bookmarks for this media yet."}
            </p>
          ) : (
            <ul className="max-h-48 divide-y divide-border overflow-y-auto">
              {marks.map((mark) => (
                <li key={mark} className="flex items-center gap-2 py-1">
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex-1 justify-start gap-2 tabular-nums"
                    disabled={!enabled || mark > duration}
                    onClick={() => void jump(mark)}
                  >
                    <ClockIcon className="size-4 text-text-muted" />
                    {clock(mark)}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${zh ? "删除书签" : "Delete bookmark"} ${clock(mark)}`}
                    onClick={() => save(marks.filter((item) => item !== mark))}
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
