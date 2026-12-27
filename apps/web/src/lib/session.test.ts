import { urlSource } from "@luma/media-core";
import type { MediaControlCommand } from "@luma/platform";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";
import { afterEach, expect, it, vi } from "vitest";
import {
  loadPersistedPlaybackSession,
  PLAYBACK_SESSION_KEY,
  savePersistedPlaybackSession,
} from "./playback-preferences";
import { createSession } from "./session";

afterEach(() => {
  vi.restoreAllMocks();
});

it("updates system metadata on load and retires the media keys for an empty queue", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const base = createMemoryPlatformAdapter();
  const clear = vi.fn(async () => {});
  const setNowPlaying = vi.fn(async () => {});
  const unsubscribe = vi.fn();
  let press = (_: MediaControlCommand): void => {};
  const mediaControls = {
    clear,
    setNowPlaying,
    setPlaybackState: vi.fn(async () => {}),
    onCommand(handler: (command: MediaControlCommand) => void) {
      press = handler;
      return unsubscribe;
    },
  };
  const session = createSession({
    platform: { ...base, system: { ...base.system, mediaControls } },
  });
  try {
    const source = urlSource("https://example.test/film.mp4", { origin: "url" });
    await session.player.open(source, { autoplay: false });
    const element = session.player.element;
    expect(play).not.toHaveBeenCalled();
    expect(setNowPlaying).toHaveBeenLastCalledWith({ title: source.displayName });
    Object.defineProperty(element, "duration", { value: 120, configurable: true });
    element.dispatchEvent(new Event("loadedmetadata"));
    expect(setNowPlaying).toHaveBeenLastCalledWith({
      title: source.displayName,
      durationSeconds: 120,
      positionSeconds: 0,
    });
    press("play");
    expect(play).toHaveBeenCalledTimes(1);
    press("next");
    expect(play).toHaveBeenCalledTimes(1);
    session.player.controller.clearQueue();
    expect(clear).toHaveBeenCalledTimes(1);
    press("play");
    expect(play).toHaveBeenCalledTimes(1);
  } finally {
    await session.dispose();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("does not save a last-played address while history is off or after clearing", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const session = createSession({ platform: { ...createMemoryPlatformAdapter(), kind: "web" } });
  try {
    const url = urlSource("https://example.test/ordinary.mp4", { origin: "url" });
    await session.player.open(url, { autoplay: false });
    await vi.waitFor(() => expect(loadPersistedPlaybackSession()).toBeDefined());
    await session.library.setHistoryEnabled(false);
    expect(loadPersistedPlaybackSession()).toBeUndefined();
    await session.player.open(urlSource("https://example.test/new.mp4", { origin: "url" }), { autoplay: false });
    await session.recordOpened(url);
    expect(await session.library.history()).toEqual([]);
    expect(loadPersistedPlaybackSession()).toBeUndefined();
    await session.library.setHistoryEnabled(true);
    const signed = urlSource("https://example.test/file.mp4?token=private", { origin: "url" });
    await session.player.open(signed, { autoplay: false });
    await session.recordOpened(signed);
    expect(await session.library.history()).toEqual([]);
    expect(await session.library.item(signed.id)).toBeUndefined();
    expect(loadPersistedPlaybackSession()).toBeUndefined();
    await session.player.open(url, { autoplay: false });
    await session.clearAllData();
    expect(loadPersistedPlaybackSession()).toBeUndefined();
    expect(session.player.controller.getQueue().entries).toHaveLength(0);
  } finally {
    await session.dispose();
    localStorage.removeItem(PLAYBACK_SESSION_KEY);
  }
});

it("skips an expired WebView file without replacing it with the next queued track", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const session = createSession({
    platform: {
      ...createMemoryPlatformAdapter(),
      kind: "web",
      localFolders: {
        persistsHandles: true,
        ready: async () => {},
        accessState: async () => "missing",
        requestAccess: async () => false,
        resolveFile: async () => undefined,
        forget: async () => {},
        fileHandleAccessState: async () => "granted",
        resolveFileHandle: async () => undefined,
      },
    },
  });
  const entries = [
    { title: "expired", kind: "video", ref: { kind: "handle", location: "handle:expired" } },
    { title: "chosen", kind: "video", ref: { kind: "url", location: "https://example.test/a.mp4" } },
    { title: "next", kind: "video", ref: { kind: "url", location: "https://example.test/b.mp4" } },
  ] as const;
  try {
    savePersistedPlaybackSession({ entries, currentIndex: 0, updatedAt: 1 });
    expect(await session.restoreLastSession()).toBe(false);
    expect(session.player.controller.getQueue().entries).toHaveLength(0);
    savePersistedPlaybackSession({ entries, currentIndex: 1, updatedAt: 2 });
    expect(await session.restoreLastSession()).toBe(true);
    const queue = session.player.controller.getQueue();
    expect(queue.entries.map((entry) => entry.title)).toEqual(["chosen", "next"]);
    expect(queue.currentId).toBe(queue.entries[0]?.id);
  } finally {
    await session.dispose();
    localStorage.removeItem(PLAYBACK_SESSION_KEY);
  }
});
