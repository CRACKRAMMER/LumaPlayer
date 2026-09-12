import { describe, expect, it } from "vitest";
import {
  type CapabilityEnvironment,
  type CapabilityRecord,
  type CanPlayTypeProbe,
  DETECTED_AUDIO_CODECS,
  DETECTED_VIDEO_CODECS,
  UNKNOWN_CAPABILITIES,
  describeCapabilities,
  detectCapabilities,
  isCapabilityRecordStale,
  supportForAudio,
  supportForContainer,
  supportForVideo,
} from "./capabilities";

/** An environment with nothing known, so each test opts into what it needs. */
function environment(overrides: Partial<CapabilityEnvironment> = {}): CapabilityEnvironment {
  return {
    userAgent: "test/1.0",
    isChromium: false,
    isWebKit: false,
    isFirefox: false,
    hasMediaSource: true,
    hasManagedMediaSource: false,
    hasWebRtc: true,
    hasWebAudio: true,
    hasPictureInPicture: true,
    hasFullscreen: true,
    hasMediaSession: true,
    isDesktop: false,
    ...overrides,
  };
}

/** A probe that answers the same for every MIME type. */
function probeAnswering(answer: string): CanPlayTypeProbe {
  return { canPlayType: () => answer };
}

/** A probe that answers only for MIME types matching a pattern. */
function probeMatching(match: RegExp, answer = "probably"): CanPlayTypeProbe {
  return {
    canPlayType: (type: string) => (match.test(type) ? answer : ""),
  };
}

describe("detectCapabilities", () => {
  it("treats an empty answer as a definite no and anything else as not-a-no", () => {
    const withNone = detectCapabilities(probeAnswering(""), environment());
    const withMaybe = detectCapabilities(probeAnswering("maybe"), environment());

    expect(withNone.video["h264"]).toBe("unsupported");
    // "maybe" must never be collapsed to "unsupported": WebKitGTK answers
    // "maybe" for H.264 and then plays it fine.
    expect(withMaybe.video["h264"]).toBe("unknown");
  });

  it("maps 'probably' to supported", () => {
    const record = detectCapabilities(probeAnswering("probably"), environment());

    expect(record.video["h264"]).toBe("supported");
    expect(record.audio["aac"]).toBe("supported");
  });

  it("reports unknown for everything when there is no probe", () => {
    const record = detectCapabilities(undefined, environment());

    expect(record.video["h264"]).toBe("unknown");
    expect(record.audio["opus"]).toBe("unknown");
    expect(record.containers["mp4"]).toBe("unknown");
  });

  it("covers every codec the brief calls out", () => {
    const record = detectCapabilities(undefined, environment());

    for (const codec of DETECTED_VIDEO_CODECS) expect(record.video[codec]).toBeDefined();
    for (const codec of DETECTED_AUDIO_CODECS) expect(record.audio[codec]).toBeDefined();
  });

  it("downgrades HEVC on non-Chromium engines to unknown", () => {
    // WebKitGTK reports a confident "probably" on Linux installs that then fail
    // to decode, so a definite yes is not trustworthy there.
    const record = detectCapabilities(probeAnswering("probably"), environment({ isWebKit: true }));

    expect(record.video["hevc"]).toBe("unknown");
  });

  it("keeps HEVC supported on Chromium", () => {
    const record = detectCapabilities(
      probeAnswering("probably"),
      environment({ isChromium: true }),
    );

    expect(record.video["hevc"]).toBe("supported");
  });

  it("accepts a codec when only one of its MIME candidates is accepted", () => {
    // AV1 in MP4 and AV1 in WebM are separate queries and a runtime may accept
    // only one of them.
    const record = detectCapabilities(probeMatching(/av01/), environment({ isChromium: true }));

    expect(record.video["av1"]).toBe("supported");
  });

  it("survives a probe that throws on an exotic MIME type", () => {
    const throwing: CanPlayTypeProbe = {
      canPlayType: () => {
        throw new TypeError("unsupported type");
      },
    };

    expect(() => detectCapabilities(throwing, environment())).not.toThrow();
    expect(detectCapabilities(throwing, environment()).video["h264"]).toBe("unsupported");
  });

  it("derives API support from features, not from the user agent", () => {
    const record = detectCapabilities(
      undefined,
      environment({ hasMediaSource: false, hasWebAudio: false }),
    );

    expect(record.mediaSource).toBe("unsupported");
    expect(record.webAudio).toBe("unsupported");
    expect(record.pictureInPicture).toBe("supported");
  });

  it("detects native HLS from the engine rather than canPlayType", () => {
    // Several non-Safari engines answer "maybe" to the HLS MIME type while
    // being unable to play a playlist at all.
    const withProbe = detectCapabilities(probeAnswering("maybe"), environment({ isWebKit: true }));
    const withoutProbe = detectCapabilities(
      probeAnswering("maybe"),
      environment({ isChromium: true }),
    );

    expect(withProbe.nativeHls).toBe("supported");
    expect(withoutProbe.nativeHls).toBe("unsupported");
  });

  it("records the user agent and a timestamp so a cached record can go stale", () => {
    const record = detectCapabilities(undefined, environment(), { detectedAt: 1234 });

    expect(record.userAgent).toBe("test/1.0");
    expect(record.detectedAt).toBe(1234);
    expect(record.measured).toBe(false);
  });
});

describe("queries", () => {
  const record: CapabilityRecord = {
    ...UNKNOWN_CAPABILITIES,
    video: { h264: "supported", hevc: "unsupported" },
    audio: { aac: "supported" },
    containers: { mp4: "supported" },
  };

  it("reads support from the right table", () => {
    expect(supportForVideo(record, "h264")).toBe("supported");
    expect(supportForVideo(record, "hevc")).toBe("unsupported");
    expect(supportForAudio(record, "aac")).toBe("supported");
    expect(supportForContainer(record, "mp4")).toBe("supported");
  });

  it("reports unknown for anything not measured", () => {
    expect(supportForVideo(record, "av1")).toBe("unknown");
    expect(supportForAudio(record, "flac")).toBe("unknown");
    expect(supportForContainer(record, "matroska")).toBe("unknown");
  });

  it("never treats an empty record as 'cannot play anything'", () => {
    // Every entry is unknown, which the planner reads as "attempt it".
    expect(supportForVideo(UNKNOWN_CAPABILITIES, "h264")).toBe("unknown");
    expect(UNKNOWN_CAPABILITIES.mediaSource).toBe("unknown");
  });

  it("marks a record stale only when the user agent changed", () => {
    const measured: CapabilityRecord = { ...record, userAgent: "test/1.0" };

    expect(isCapabilityRecordStale(measured, "test/1.0")).toBe(false);
    expect(isCapabilityRecordStale(measured, "test/2.0")).toBe(true);
  });

  it("treats a record that never recorded a user agent as stale", () => {
    // `UNKNOWN_CAPABILITIES.userAgent` is the empty string, so a record built
    // from it and cached would be re-detected rather than trusted.
    expect(isCapabilityRecordStale(UNKNOWN_CAPABILITIES, "test/1.0")).toBe(true);
  });
});

describe("describeCapabilities", () => {
  it("produces one row per codec plus the API rows, grouped", () => {
    const rows = describeCapabilities({
      ...UNKNOWN_CAPABILITIES,
      video: { h264: "supported" },
      audio: { aac: "supported" },
      containers: { mp4: "supported" },
    });

    expect(rows.filter((row) => row.group === "Video")).toHaveLength(1);
    expect(rows.filter((row) => row.group === "Audio")).toHaveLength(1);
    expect(rows.filter((row) => row.group === "Container")).toHaveLength(1);
    expect(rows.some((row) => row.label === "Media Source Extensions")).toBe(true);
    // Every row carries a level, so the panel never renders a blank cell.
    expect(rows.every((row) => row.level !== undefined)).toBe(true);
  });
});
