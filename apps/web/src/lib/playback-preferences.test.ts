import { afterEach, describe, expect, it } from "vitest";

import { fileHandleSource, filePathSource, urlSource } from "@luma/media-core";
import { DEFAULT_SUBTITLE_LAYER_SETTINGS } from "@luma/media-ui";

import {
  clearPersistedClientState,
  loadPersistedPlaybackSession,
  loadPlaybackPreferences,
  loadSubtitleVisualPreferences,
  mediaSourceFromRef,
  PLAYBACK_SESSION_KEY,
  savePersistedPlaybackSession,
  savePlaybackPreferences,
  saveSubtitleVisualPreferences,
  sourceRefFromMediaSource,
} from "./playback-preferences";

afterEach(() => {
  localStorage.clear();
});

describe("playback-preferences", () => {
  it("persists and clamps playback preferences safely", () => {
    savePlaybackPreferences({
      volume: 1.5,
      muted: true,
      rate: 1.25,
      repeat: "all",
      shuffle: true,
    });

    expect(loadPlaybackPreferences()).toEqual({
      volume: 1,
      muted: true,
      rate: 1.25,
      repeat: "all",
      shuffle: true,
    });
  });

  it("round-trips file, url, and persisted handle source refs while rejecting unsafe schemes", () => {
    const fileRef = sourceRefFromMediaSource(filePathSource("/media/demo.mkv", { origin: "library" }));
    expect(fileRef).toEqual({ kind: "file", location: "/media/demo.mkv" });
    expect(mediaSourceFromRef(fileRef!)?.kind).toBe("file");

    const urlRef = sourceRefFromMediaSource(
      urlSource("https://cdn.example/video.mp4", { origin: "url" }),
    );
    expect(urlRef).toEqual({ kind: "url", location: "https://cdn.example/video.mp4" });
    expect(mediaSourceFromRef(urlRef!)?.kind).toBe("url");

    const handleRef = sourceRefFromMediaSource(
      fileHandleSource(
        { kind: "file", name: "clip.mp4", getFile: async () => new File([], "clip.mp4") },
        { id: "handle:abc123", origin: "picker" },
      ),
    );
    expect(handleRef).toEqual({ kind: "handle", location: "handle:abc123" });
    const rebuiltHandle = mediaSourceFromRef(handleRef!, { title: "clip.mp4" });
    expect(rebuiltHandle?.kind).toBe("handle");
    expect(rebuiltHandle?.id).toBe("handle:abc123");

    expect(
      mediaSourceFromRef({ kind: "url", location: "javascript:alert(1)" }),
    ).toBeUndefined();
  });

  it("bounds persisted playback sessions to 50 entries and strips invalid items", () => {
    const entries = Array.from({ length: 65 }, (_, i) => ({
      ref: { kind: "file" as const, location: `/videos/ep-${i}.mp4` },
      title: `Episode ${i}`,
      kind: "video" as const,
    }));

    savePersistedPlaybackSession({
      entries,
      currentIndex: 99,
      updatedAt: 123456,
    });

    const loaded = loadPersistedPlaybackSession();
    expect(loaded?.entries).toHaveLength(50);
    expect(loaded?.currentIndex).toBe(49);
    expect(loaded?.entries[49]?.title).toBe("Episode 64");

    clearPersistedClientState();
    expect(loadPersistedPlaybackSession()).toBeUndefined();
  });

  it("never shifts playback to a different episode when filtering a legacy queue", () => {
    const entries = [null, "chosen", "next"].map((title) =>
      title ? { title, ref: { kind: "url", location: `https://example.test/${title}.mp4` } } : null,
    );
    localStorage.setItem(PLAYBACK_SESSION_KEY, JSON.stringify({ entries, currentIndex: 1 }));
    const restored = loadPersistedPlaybackSession()!;
    expect(restored.entries[restored.currentIndex]?.title).toBe("chosen");
    localStorage.setItem(PLAYBACK_SESSION_KEY, JSON.stringify({ entries, currentIndex: 0 }));
    expect(loadPersistedPlaybackSession()).toBeUndefined();
  });

  it("keeps the active episode in a long queue and skips unsafe replay addresses", () => {
    const secret = "https://example.test/s.mp4?X-Amz-Signature=private";
    expect(sourceRefFromMediaSource(urlSource(secret, { origin: "url" }))).toBeUndefined();
    expect(sourceRefFromMediaSource(urlSource("https://example.test/s#token", { origin: "url" }))).toBeUndefined();
    expect(sourceRefFromMediaSource(urlSource("https://example.test/watch?id=123", { origin: "url" }))).toBeDefined();
    const entries = Array.from({ length: 75 }, (_, i) => ({
      ref: { kind: "url" as const, location: i === 55 ? secret : `https://example.test/${i}` },
      title: String(i),
      kind: "video" as const,
    }));
    savePersistedPlaybackSession({ entries, currentIndex: 58, updatedAt: 0 });
    const saved = loadPersistedPlaybackSession()!;
    expect(saved.entries[saved.currentIndex]?.title).toBe("58");
    expect(JSON.stringify(saved)).not.toContain("private");
    savePersistedPlaybackSession({ entries, currentIndex: 55, updatedAt: 0 });
    expect(loadPersistedPlaybackSession()).toBeUndefined();
  });

  it("persists subtitle visual styling while resetting transient delayMs and enabled state", () => {
    saveSubtitleVisualPreferences({
      primary: {
        ...DEFAULT_SUBTITLE_LAYER_SETTINGS.primary,
        enabled: false,
        delayMs: 1200,
        fontSize: 6.5,
        color: "#ffff00",
      },
      secondary: {
        ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary,
        enabled: true,
        delayMs: -500,
        fontSize: 4,
      },
    });

    const restored = loadSubtitleVisualPreferences(DEFAULT_SUBTITLE_LAYER_SETTINGS);
    expect(restored.primary.fontSize).toBe(6.5);
    expect(restored.primary.color).toBe("#ffff00");
    expect(restored.primary.delayMs).toBe(0);
    expect(restored.primary.enabled).toBe(DEFAULT_SUBTITLE_LAYER_SETTINGS.primary.enabled);
    expect(restored.secondary.fontSize).toBe(4);
    expect(restored.secondary.delayMs).toBe(0);
    expect(restored.secondary.enabled).toBe(DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary.enabled);
  });
});
