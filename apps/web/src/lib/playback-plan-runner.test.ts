import { describe, expect, it, vi } from "vitest";

import {
  filePathSource,
  UNKNOWN_CAPABILITIES,
  urlSource,
  type CapabilityRecord,
  type MediaSource,
  type ProbeResult,
} from "@luma/media-core";
import type { MediaToolsContract } from "@luma/platform";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";

import {
  inspectAndPlan,
  isLikelyAudioSource,
  toMediaToolSourceInput,
} from "./playback-plan-runner";

const CHROMIUM_LIKE_CAPABILITIES: CapabilityRecord = {
  ...UNKNOWN_CAPABILITIES,
  video: { h264: "supported", vp9: "supported", hevc: "unsupported" },
  audio: { aac: "supported", opus: "supported", ac3: "unsupported" },
  containers: { mp4: "supported", webm: "supported", matroska: "unsupported" },
};

function makeProbe(options: {
  readonly container: string;
  readonly videoCodec?: string;
  readonly audioCodec?: string;
}): ProbeResult {
  return {
    info: {
      metadata: { title: "Sample" },
      file: {
        filename: `sample.${options.container}`,
        container: options.container,
        duration: 120,
      },
      partial: false,
      warnings: [],
    },
    tracks: {
      video:
        options.videoCodec === undefined
          ? []
          : [
              {
                id: "v:0",
                type: "video",
                index: 0,
                isDefault: true,
                isForced: false,
                codec: options.videoCodec.toUpperCase(),
                codecId: options.videoCodec,
                dynamicRange: "sdr",
                width: 1920,
                height: 1080,
              },
            ],
      audio:
        options.audioCodec === undefined
          ? []
          : [
              {
                id: "a:0",
                type: "audio",
                index: 1,
                isDefault: true,
                isForced: false,
                codec: options.audioCodec.toUpperCase(),
                codecId: options.audioCodec,
                channels: 2,
              },
            ],
      subtitle: [],
      chapters: [],
    },
  };
}

describe("playback-plan-runner", () => {
  it("classifies audio-only vs video sources", () => {
    const flac = filePathSource("/music/album.flac", { origin: "library" });
    const mp4 = filePathSource("/videos/clip.mp4", { origin: "library" });
    const urlAudio = urlSource("https://cdn.example.com/audio/song.mp3", { origin: "url" });
    const audioProbe = makeProbe({ container: "mp4", audioCodec: "aac" });

    const album = makeProbe({ container: "flac", audioCodec: "flac", videoCodec: "mjpeg" });
    expect(
      isLikelyAudioSource(flac, {
        ...album,
        tracks: {
          ...album.tracks,
          video: album.tracks.video.map((track) => ({ ...track, isAttachedPicture: true })),
        },
      }),
    ).toBe(true);
    expect(isLikelyAudioSource(flac)).toBe(true);
    expect(isLikelyAudioSource(urlAudio)).toBe(true);
    expect(isLikelyAudioSource(mp4)).toBe(false);
    expect(isLikelyAudioSource(mp4, audioProbe)).toBe(true);
  });

  it("maps only local file paths to desktop tool inputs", () => {
    const file = filePathSource("/media/demo.mkv", { origin: "picker" });
    const url = urlSource("https://example.com/live.m3u8", { origin: "url" });
    const blobSource: MediaSource = {
      kind: "blob",
      scheme: "blob",
      origin: "drop",
      id: "blob:1",
      displayName: "clip.mp4",
      extension: "mp4",
      blob: new Blob(["demo"]),
      name: "clip.mp4",
    };

    expect(toMediaToolSourceInput(file)).toEqual({ path: "/media/demo.mkv" });
    expect(toMediaToolSourceInput(url)).toBeUndefined();
    expect(
      toMediaToolSourceInput(filePathSource("content://media/1", { origin: "picker" })),
    ).toBeUndefined();
    expect(toMediaToolSourceInput(blobSource)).toBeUndefined();
  });

  it("plans direct playback for MP4 on web without desktop tools", async () => {
    const platform = { ...createMemoryPlatformAdapter(), kind: "web" as const };
    const mp4 = filePathSource("/videos/direct.mp4", { origin: "picker" });

    const report = await inspectAndPlan(mp4, platform, undefined, CHROMIUM_LIKE_CAPABILITIES);

    expect(report.container).toBe("mp4");
    expect(report.plan.strategy).toBe("direct");
    expect(report.isAudioOnly).toBe(false);
  });

  it("reports unsupported on web when probed container/codecs require desktop fallback", async () => {
    const platform = { ...createMemoryPlatformAdapter(), kind: "web" as const };
    const mkv = filePathSource("/videos/movie.mkv", { origin: "drop" });
    const probed = makeProbe({ container: "matroska", videoCodec: "h264", audioCodec: "aac" });

    const report = await inspectAndPlan(mkv, platform, probed.tracks, CHROMIUM_LIKE_CAPABILITIES);

    expect(report.container).toBe("matroska");
    expect(report.plan.strategy).toBe("unsupported");
    expect(report.plan.requiresDesktop).toBe(false);
    expect(report.plan.reason).toBe("fallback-unavailable-on-web");
  });

  it("uses desktop ffprobe & transcode capability to produce remux plans when codecs are compatible", async () => {
    const base = createMemoryPlatformAdapter();
    const mediaTools: MediaToolsContract = {
      probeEngine: "ffprobe",
      available: ["ffprobe", "ffmpeg"],
      versions: async () => ({ ffprobe: "7.0", ffmpeg: "7.0" }),
      probe: async () =>
        makeProbe({ container: "matroska", videoCodec: "h264", audioCodec: "aac" }),
      startRemux: async () => {
        throw new Error("not executed in inspection");
      },
      startTranscode: async () => {
        throw new Error("not executed in inspection");
      },
    };
    const desktop = { ...base, kind: "desktop" as const, mediaTools };
    const mkv = filePathSource("/videos/movie.mkv", { origin: "library" });

    const report = await inspectAndPlan(mkv, desktop, undefined, CHROMIUM_LIKE_CAPABILITIES);

    expect(report.container).toBe("matroska");
    expect(report.plan.strategy).toBe("remux");
    expect(report.mediaToolInput).toEqual({ path: "/videos/movie.mkv" });
    expect(report.probe?.tracks.video[0]?.codecId).toBe("h264");

    const withoutFfmpeg = await inspectAndPlan(
      mkv,
      { ...desktop, mediaTools: { ...mediaTools, available: ["ffprobe"] } },
      undefined,
      CHROMIUM_LIKE_CAPABILITIES,
    );
    expect(withoutFfmpeg.plan.strategy).toBe("unsupported");
    expect(withoutFfmpeg.probe?.tracks.video[0]?.codecId).toBe("h264");
    expect(withoutFfmpeg.mediaToolInput).toBeUndefined();
  });

  it("uses engine tracks for network sources without launching a desktop request or suggesting conversion", async () => {
    const sample = makeProbe({ container: "matroska", videoCodec: "h264", audioCodec: "aac" });
    const probe = vi.fn(async () => sample);
    const mediaTools: MediaToolsContract = {
      probeEngine: "ffprobe",
      available: ["ffprobe", "ffmpeg"],
      versions: async () => ({}),
      probe,
      startTranscode: vi.fn(),
    };
    const desktop = { ...createMemoryPlatformAdapter(), kind: "desktop" as const, mediaTools };
    const report = await inspectAndPlan(
      urlSource("https://example.com/clip.mkv", { origin: "url" }),
      desktop,
      sample.tracks,
      CHROMIUM_LIKE_CAPABILITIES,
    );
    expect(probe).not.toHaveBeenCalled();
    expect(report.plan.strategy).toBe("unsupported");
    expect(report.plan.alternatives).toEqual([]);
    expect(report.mediaToolInput).toBeUndefined();
  });
});

it("uses explicit media types for extensionless URLs and ambiguous containers", () => {
  expect(
    isLikelyAudioSource(
      urlSource("https://example.test/stream", { origin: "url", mimeType: "audio/ogg" }),
    ),
  ).toBe(true);
  expect(
    isLikelyAudioSource(
      urlSource("https://example.test/movie.ogg", { origin: "url", mimeType: "video/ogg" }),
    ),
  ).toBe(false);
});
