import { describe, expect, it, vi } from "vitest";

import { filePathSource, urlSource } from "@luma/media-core";
import type { MpvCommand, MpvContract, MpvEvent, MpvSnapshot, MpvViewport } from "@luma/platform";

import {
  createMpvEngine,
  mapMpvTracks,
  MPV_ENGINE_ID,
  parseMpvTrackNumericId,
} from "./mpv-engine";
import { engineKindFor } from "./playback-engine";

function createFakeMpvContract() {
  const listeners = new Set<(event: MpvEvent) => void>();
  const commands: MpvCommand[] = [];
  const viewports: MpvViewport[] = [];
  const loaded: Array<{ source: unknown; autoplay: boolean }> = [];
  const optionsHistory: Array<{ hwdec?: boolean }> = [];
  const fullscreenHistory: boolean[] = [];
  let frameBytes: Uint8Array = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const baseSnapshot: MpvSnapshot = {
    status: "playing",
    position: 0,
    duration: 120,
    bufferedEnd: 30,
    volume: 1,
    muted: false,
    rate: 1,
    width: 1920,
    height: 1080,
    videoCodec: "hevc",
    audioCodec: "eac3",
    fileFormat: "matroska",
    activeAudioId: 1,
    activeSubId: 1,
    activeSecondarySubId: null,
    tracks: [],
    chapters: [],
  };

  const contract: MpvContract = {
    availability: {
      available: true,
      version: "mpv 0.42.0",
      apiVersion: "2.6",
      hwdecSupported: true,
      renderReady: true,
    },
    status: vi.fn(async () => contract.availability),
    snapshot: vi.fn(async () => baseSnapshot),
    load: vi.fn(async (source, autoplay = true) => {
      loaded.push({ source, autoplay });
      return baseSnapshot;
    }),
    command: vi.fn(async (cmd) => {
      commands.push(cmd);
    }),
    setViewport: vi.fn(async (vp) => {
      viewports.push(vp);
    }),
    setVideoTransform: vi.fn(async () => {}),
    setOptions: vi.fn(async (opts) => {
      optionsHistory.push(opts);
    }),
    captureFrame: vi.fn(async () => frameBytes),
    onEvent: vi.fn(async (handler) => {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    }),
    isWindowFullscreen: vi.fn(async () => fullscreenHistory.at(-1) ?? false),
    setWindowFullscreen: vi.fn(async (fs) => {
      fullscreenHistory.push(fs);
    }),
  };

  return {
    contract,
    commands,
    viewports,
    loaded,
    optionsHistory,
    fullscreenHistory,
    setFrameBytes(bytes: Uint8Array) {
      frameBytes = bytes;
    },
    emit(event: MpvEvent) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount: () => listeners.size,
  };
}

describe("MpvPlaybackEngine", () => {
  it("routes desktop files and streams to mpv while keeping images on ImagePlaybackEngine", () => {
    const mkv = filePathSource("/media/anime-10bit.mkv", { origin: "picker" });
    const hls = urlSource("https://example.com/live/master.m3u8", { origin: "url" });
    const png = filePathSource("/media/shot.png", { origin: "picker" });

    expect(engineKindFor(mkv, { mpvAvailable: true, desktopEngine: "mpv" })).toBe("mpv");
    expect(engineKindFor(hls, { mpvAvailable: true, desktopEngine: "mpv" })).toBe("mpv");
    expect(engineKindFor(png, { mpvAvailable: true, desktopEngine: "mpv" })).toBe("image");
    expect(engineKindFor(mkv, { mpvAvailable: true, desktopEngine: "webview" })).toBe("progressive");
    expect(engineKindFor(hls, { mpvAvailable: false, desktopEngine: "mpv" })).toBe("hls");
  });

  it("parses mpv track IDs and maps container tracks, bitmap subtitles, and chapters", () => {
    expect(parseMpvTrackNumericId("mpv-audio:2")).toBe(2);
    expect(parseMpvTrackNumericId("mpv-sub:4")).toBe(4);
    expect(parseMpvTrackNumericId("3")).toBe(3);
    expect(parseMpvTrackNumericId(null)).toBeNull();
    expect(parseMpvTrackNumericId("external:abc")).toBeNull();

    const mapped = mapMpvTracks(
      [
        {
          id: 1,
          trackType: "video",
          codec: "hevc",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
          width: 3840,
          height: 2160,
          fps: 23.976,
        },
        {
          id: 2,
          trackType: "audio",
          title: "Japanese 5.1",
          lang: "jpn",
          codec: "eac3",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
          channels: 6,
          sampleRate: 48000,
        },
        {
          id: 3,
          trackType: "sub",
          title: "Chinese ASS",
          lang: "zho",
          codec: "ass",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
        },
        {
          id: 4,
          trackType: "sub",
          title: "Blu-ray PGS",
          lang: "eng",
          codec: "hdmv_pgs_subtitle",
          selected: false,
          default: false,
          forced: false,
          external: false,
          image: false,
        },
      ],
      [
        { id: "ch-0", title: "Opening", startTime: 0, endTime: 90 },
        { id: "ch-1", title: "Episode", startTime: 90 },
      ],
      1420,
    );

    expect(mapped.video).toHaveLength(1);
    expect(mapped.video[0]?.width).toBe(3840);
    expect(mapped.audio[0]?.id).toBe("mpv-audio:2");
    expect(mapped.subtitle).toHaveLength(2);
    expect(mapped.subtitle[0]).toMatchObject({ id: "mpv-sub:3", isBitmap: false, isNative: true });
    expect(mapped.subtitle[1]).toMatchObject({ id: "mpv-sub:4", isBitmap: true, isNative: true });
    expect(mapped.chapters).toEqual([
      { id: "ch-0", index: 0, title: "Opening", startTime: 0, endTime: 90 },
      { id: "ch-1", index: 1, title: "Episode", startTime: 90, endTime: 1420 },
    ]);
  });

  it("loads local media, processes events, controls playback, captures PNG, and cleans up", async () => {
    const fake = createFakeMpvContract();
    const engine = createMpvEngine({ mpv: fake.contract });
    const receivedEvents: string[] = [];
    engine.subscribe((event) => {
      receivedEvents.push(event.type);
    });

    expect(engine.getCapabilities().id).toBe(MPV_ENGINE_ID);
    expect(engine.getCapabilities().frameStep).toBe("supported");
    expect(engine.getCapabilities().screenshot).toBe("supported");

    const mkv = filePathSource("/media/demo.mkv", { origin: "picker" });
    await engine.load(mkv, { autoplay: true, volume: 0.75, rate: 1.25 });
    expect(fake.loaded).toEqual([{ source: { path: "/media/demo.mkv" }, autoplay: true }]);
    expect(fake.optionsHistory.length).toBeGreaterThanOrEqual(1);

    fake.emit({
      type: "media-loaded",
      duration: 180,
      width: 1920,
      height: 1080,
      videoCodec: "hevc",
      audioCodec: "ac3",
      fileFormat: "matroska",
      activeAudioId: 1,
      activeSubId: 2,
      tracks: [
        {
          id: 1,
          trackType: "video",
          codec: "hevc",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
          width: 1920,
          height: 1080,
        },
        {
          id: 1,
          trackType: "audio",
          codec: "ac3",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
        },
        {
          id: 2,
          trackType: "sub",
          codec: "ass",
          selected: true,
          default: true,
          forced: false,
          external: false,
          image: false,
        },
      ],
      chapters: [],
    });

    expect(engine.getState()).toMatchObject({ status: "playing", duration: 180 });
    expect(receivedEvents).toContain("media-loaded");

    await engine.pause();
    expect(engine.getState().status).toBe("paused");
    await engine.seek(42);
    expect(engine.getState()).toMatchObject({ status: "paused", position: 42 });
    await engine.stepFrames(1);
    await engine.selectAudioTrack("mpv-audio:1");
    await engine.selectSubtitleTrack(null);
    await engine.enterFullscreen();
    await engine.exitFullscreen();
    expect(fake.fullscreenHistory).toEqual([true, false]);

    const shot = await engine.captureFrame();
    expect(shot).toBeInstanceOf(Blob);
    expect(shot?.type).toBe("image/png");

    fake.emit({ type: "time-update", position: 45, duration: 180, bufferedEnd: 90 });
    expect(engine.getBuffered()).toEqual([{ start: 45, end: 90 }]);

    await engine.destroy();
    expect(fake.listenerCount()).toBe(0);
    expect(fake.commands.at(-1)).toEqual({ action: "stop" });
    expect(fake.viewports.at(-1)?.visible).toBe(false);
  });

  it("translates mpv runtime errors into MediaError events", async () => {
    const fake = createFakeMpvContract();
    const engine = createMpvEngine({ mpv: fake.contract });
    const errors: string[] = [];
    engine.subscribe((event) => {
      if (event.type === "error") errors.push(event.payload.error.message);
    });

    await engine.load(urlSource("https://example.com/broken.mkv", { origin: "url" }));
    fake.emit({ type: "error", message: "loading failed", code: -13 });

    expect(engine.getState().status).toBe("error");
    expect(errors).toEqual(["loading failed"]);

    await engine.destroy();
  });

  it("replays after EOF and ignores late events from the unloaded item", async () => {
    const fake = createFakeMpvContract();
    const engine = createMpvEngine({ mpv: fake.contract });
    const ended = vi.fn();
    engine.subscribe((event) => {
      if (event.type === "ended") ended();
    });
    await engine.load(filePathSource("/music/one.mp3", { origin: "picker" }));
    fake.emit({ type: "media-loaded", duration: 20, tracks: [], chapters: [] });
    fake.emit({ type: "ended" });
    fake.emit({ type: "ended" });
    fake.emit({ type: "error", code: -1, message: "late failure" });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(engine.getState().status).toBe("ended");
    await engine.seek(0);
    await engine.play();
    expect(fake.loaded).toHaveLength(2);
    expect(fake.commands).not.toContainEqual({ action: "seek", seconds: 0 });
    fake.emit({ type: "media-loaded", duration: 20, tracks: [], chapters: [] });
    expect(engine.getState().status).toBe("playing");
    await engine.destroy();
  });

  it("does not reopen after stop while waiting for the event listener", async () => {
    const fake = createFakeMpvContract();
    const engine = createMpvEngine({ mpv: fake.contract });
    const loading = engine.load(filePathSource("/music/two.mp3", { origin: "picker" }));
    await engine.stop();
    await loading;
    expect(fake.loaded).toHaveLength(0);
    await engine.destroy();
  });

  it("surfaces an unavailable event bridge instead of silently hanging on load", async () => {
    const fake = createFakeMpvContract();
    vi.mocked(fake.contract.onEvent).mockRejectedValueOnce(new Error("offline"));
    const engine = createMpvEngine({ mpv: fake.contract });
    await expect(engine.load(filePathSource("/music/two.mp3", { origin: "picker" }))).rejects.toThrow();
    expect(engine.getState().status).toBe("error");
    expect(fake.loaded).toHaveLength(0);
    await engine.destroy();
  });

  it("restores transport after a failed seek", async () => {
    const fake = createFakeMpvContract();
    const engine = createMpvEngine({ mpv: fake.contract });
    await engine.load(filePathSource("/music/two.mp3", { origin: "picker" }));
    fake.emit({ type: "media-loaded", duration: 15, tracks: [], chapters: [] });
    fake.emit({ type: "time-update", position: 3, duration: 15 });
    vi.mocked(fake.contract.command).mockRejectedValueOnce(new Error("not seekable"));
    await expect(engine.seek(8)).rejects.toThrow("not seekable");
    expect(engine.getState()).toMatchObject({ status: "playing", position: 3 });
    await engine.destroy();
  });
});
