import { describe, expect, it } from "vitest";
import {
  type CapabilityRecord,
  DETECTED_AUDIO_CODECS,
  DETECTED_CONTAINERS,
  DETECTED_VIDEO_CODECS,
  type SupportLevel,
  UNKNOWN_CAPABILITIES,
} from "./capabilities";
import type { ContainerFormat } from "./container";
import {
  containerDisplayName,
  explainUnsupported,
  planPlayback,
  type PlanInput,
} from "./playback-plan";
import { EMPTY_TRACKS, type MediaTracks, makeTrackId, type VideoTrack } from "./tracks";

function videoTrack(codecId: string, codec = codecId.toUpperCase()): VideoTrack {
  return {
    id: makeTrackId("video", 0, codecId),
    type: "video",
    index: 0,
    isDefault: true,
    isForced: false,
    codecId,
    codec,
    dynamicRange: "sdr",
  };
}

function tracksOf(
  videoCodecs: readonly string[],
  audioCodecs: readonly string[] = [],
): MediaTracks {
  return {
    video: videoCodecs.map((codec, index) => ({ ...videoTrack(codec), index })),
    audio: audioCodecs.map((codec, index) => ({
      id: makeTrackId("audio", index, codec),
      type: "audio" as const,
      index,
      isDefault: index === 0,
      isForced: false,
      codecId: codec,
    })),
    subtitle: [],
    chapters: [],
  };
}

/**
 * A capability record of the shape `detectCapabilities` actually produces:
 * every codec it probes is present with a definite answer, so anything not
 * named here is `unsupported` rather than absent.
 *
 * That distinction is the whole point of these tests — "the engine said no"
 * and "nobody asked the engine" lead the planner to different strategies.
 */
function supporting(
  video: readonly string[],
  audio: readonly string[],
  containers: readonly string[],
): CapabilityRecord {
  // The union matters for containers: `detectCapabilities` only probes the
  // five it lists, but a record may legitimately carry an answer for others
  // ("flac"), and a codec named by a test must not silently come back absent.
  const answered = <T extends string>(
    probed: readonly T[],
    yes: readonly string[],
  ): Record<string, SupportLevel> => {
    const keys = [...new Set<string>([...probed, ...yes])];
    return Object.fromEntries(
      keys.map((key) => [key, yes.includes(key) ? "supported" : "unsupported"]),
    );
  };

  return {
    ...UNKNOWN_CAPABILITIES,
    video: answered(DETECTED_VIDEO_CODECS, video),
    audio: answered(DETECTED_AUDIO_CODECS, audio),
    containers: answered(DETECTED_CONTAINERS, containers),
  };
}

function input(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    container: "mp4",
    tracks: tracksOf(["h264"], ["aac"]),
    capabilities: supporting(["h264"], ["aac"], ["mp4"]),
    hasDesktopFallback: false,
    isStream: false,
    ...overrides,
  };
}

describe("planPlayback — direct play", () => {
  it("direct plays when the container and codecs are supported", () => {
    const plan = planPlayback(input());

    expect(plan.strategy).toBe("direct");
    expect(plan.requiresDesktop).toBe(false);
    expect(plan.alternatives).toEqual([]);
  });

  it("direct plays an unprobed source rather than refusing it", () => {
    // No tracks means the probe has not run, which is not evidence of failure.
    const plan = planPlayback(input({ tracks: EMPTY_TRACKS }));

    expect(plan.strategy).toBe("direct");
    expect(plan.reason).toBe("unprobed-assume-playable");
  });

  it("recommends transcode for WMV/ASF videos on desktop and unsupported on web", () => {
    const desktopPlan = planPlayback(
      input({
        container: "asf",
        tracks: tracksOf(["wmv3"], ["wmav2"]),
        hasDesktopFallback: true,
      }),
    );
    expect(desktopPlan.strategy).toBe("transcode");
    expect(desktopPlan.targetContainer).toBe("mp4");
    expect(containerDisplayName("asf")).toBe("ASF / WMV");

    const webPlan = planPlayback(
      input({
        container: "asf",
        tracks: tracksOf(["wmv3"], ["wmav2"]),
        hasDesktopFallback: false,
      }),
    );
    expect(webPlan.strategy).toBe("unsupported");
  });

  it("direct plays an unmeasured codec rather than reading 'unknown' as a refusal", () => {
    const plan = planPlayback(
      input({
        capabilities: UNKNOWN_CAPABILITIES,
        container: "mp4",
        tracks: tracksOf(["hevc"], ["opus"]),
      }),
    );

    // Nothing was ever measured, so nothing is provably impossible. Refusing
    // here would mean the very first play on a fresh install failed for every
    // file whose codec the detector does not probe.
    expect(plan.strategy).toBe("direct");
  });

  it("still refuses a container browsers cannot demux, even unmeasured", () => {
    const plan = planPlayback(
      input({
        capabilities: UNKNOWN_CAPABILITIES,
        container: "matroska",
        tracks: tracksOf(["hevc"]),
      }),
    );

    // Unlike a codec, "browsers do not demux Matroska" is a structural fact
    // rather than a measurement, so it stands on its own — and with no desktop
    // shell there is nothing to fall back to.
    expect(plan.strategy).toBe("unsupported");
    expect(plan.reason).toBe("fallback-unavailable-on-web");
  });

  it("hands a stream manifest to the streaming engine", () => {
    const plan = planPlayback(input({ isStream: true, container: "hls" }));

    expect(plan.strategy).toBe("direct");
    expect(plan.reason).toBe("streaming-manifest");
  });

  it("ignores an attached cover-art stream when choosing the video codec", () => {
    // A FLAC with embedded art has a video stream that is not video.
    const tracks: MediaTracks = {
      ...EMPTY_TRACKS,
      video: [{ ...videoTrack("mjpeg"), isAttachedPicture: true }],
      audio: [
        { id: "a", type: "audio", index: 0, isDefault: true, isForced: false, codecId: "flac" },
      ],
    };
    const plan = planPlayback(
      input({
        container: "flac",
        tracks,
        capabilities: supporting([], ["flac"], ["flac"]),
      }),
    );

    expect(plan.strategy).toBe("direct");
    expect(plan.blocker).toBeUndefined();
  });
});

describe("planPlayback — remux", () => {
  it("offers a remux when only the container is the obstacle", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["h264"], ["aac"]),
        capabilities: supporting(["h264"], ["aac"], ["mp4"]),
        hasDesktopFallback: true,
      }),
    );

    expect(plan.strategy).toBe("remux");
    expect(plan.targetContainer).toBe("mp4");
    expect(plan.requiresDesktop).toBe(true);
    expect(plan.reason).toBe("container-not-supported-remuxable");
    expect(plan.alternatives).toContain("remux");
  });

  it("remuxes to WebM when the codecs cannot go into MP4", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["vp9"], ["opus"]),
        capabilities: supporting(["vp9"], ["opus"], ["webm"]),
        hasDesktopFallback: true,
      }),
    );

    expect(plan.strategy).toBe("remux");
    expect(plan.targetContainer).toBe("webm");
  });

  it("marks the plan as needing the desktop shell", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        capabilities: supporting(["h264"], ["aac"], ["mp4"]),
        hasDesktopFallback: true,
      }),
    );

    expect(plan.requiresDesktop).toBe(true);
  });
});

describe("planPlayback — transcode", () => {
  it("transcodes when a codec is definitively unsupported and ffmpeg is available", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["hevc"], ["aac"]),
        capabilities: supporting([], ["aac"], ["mp4"]),
        hasDesktopFallback: true,
      }),
    );

    expect(plan.strategy).toBe("transcode");
    expect(plan.requiresDesktop).toBe(true);
    expect(plan.blocker?.codecId).toBe("hevc");
    // A remux is still offered first because it may turn out to be enough.
    expect(plan.alternatives).toEqual(["remux", "transcode"]);
  });

  it("reports unsupported on the web when a codec cannot be decoded", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["hevc"], ["aac"]),
        capabilities: supporting([], ["aac"], ["mp4"]),
        hasDesktopFallback: false,
      }),
    );

    // The web has no ffmpeg, so this is the "not supported by your browser"
    // path rather than a plan the caller cannot execute.
    expect(plan.strategy).toBe("unsupported");
    expect(plan.alternatives).toEqual([]);
    expect(plan.reason).toBe("fallback-unavailable-on-web");
  });
});

describe("planPlayback — forced strategy", () => {
  it("honours an explicit direct play even when the record says otherwise", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        capabilities: supporting([], [], []),
        forcedStrategy: "direct",
      }),
    );

    expect(plan.strategy).toBe("direct");
  });

  it("honours an explicit transcode and picks a target", () => {
    const plan = planPlayback(input({ forcedStrategy: "transcode" }));

    expect(plan.strategy).toBe("transcode");
    expect(plan.targetContainer).toBe("mp4");
    expect(plan.requiresDesktop).toBe(true);
  });

  it("honours an explicit unsupported", () => {
    expect(planPlayback(input({ forcedStrategy: "unsupported" })).strategy).toBe("unsupported");
  });
});

describe("explainUnsupported", () => {
  it("offers actions when a fallback exists", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["hevc"]),
        capabilities: supporting([], ["aac"], ["mp4"]),
        hasDesktopFallback: true,
      }),
    );
    const explanation = explainUnsupported(plan, "WebKitGTK");

    expect(explanation.actions.map((action) => action.strategy)).toEqual(["remux", "transcode"]);
    expect(explanation.explanation).toContain("WebKitGTK");
    expect(explanation.codecLine).toContain("HEVC");
  });

  it("explains there is no way forward when there is none", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        tracks: tracksOf(["hevc"]),
        capabilities: supporting([], [], []),
        hasDesktopFallback: false,
      }),
    );
    const explanation = explainUnsupported(plan);

    expect(explanation.actions).toEqual([]);
    expect(explanation.headline).toContain("not supported by your browser");
  });

  it("names the container when the container is the blocker", () => {
    const plan = planPlayback(
      input({
        container: "matroska",
        capabilities: supporting(["h264"], ["aac"], ["mp4"]),
        hasDesktopFallback: true,
      }),
    );

    expect(explainUnsupported(plan).codecLine).toBe("Container: Matroska");
  });
});

describe("containerDisplayName", () => {
  it("has a display name for every container", () => {
    const containers: ContainerFormat[] = [
      "mp4",
      "webm",
      "matroska",
      "mov",
      "mpeg-ts",
      "mpeg-ps",
      "ogg",
      "avi",
      "flv",
      "wav",
      "flac",
      "mp3",
      "aac",
      "ogg-audio",
      "hls",
      "dash",
      "unknown",
    ];

    for (const container of containers) {
      const name = containerDisplayName(container);
      expect(name).toBeTruthy();
      expect(name).not.toBe(container === "unknown" ? "" : container);
    }
  });
});
