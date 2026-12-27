/**
 * Playback capability detection.
 *
 * The brief is emphatic that a browser and a Tauri WebView must not be assumed
 * to have the same media support, and that this has to be settled in the
 * architecture rather than discovered at runtime by a user seeing a black
 * rectangle. That is what this module is for: it produces a capability record
 * which the planner consults before attempting direct playback, and which the
 * Diagnostics panel displays.
 *
 * Detection has two sources, and they answer different questions:
 *
 *  1. **Advertised support** — `HTMLMediaElement.canPlayType`. This is what the
 *     runtime *claims*. It is authoritative for "definitely not", unreliable
 *     for "probably yes": WebKitGTK on a Linux box without `gstreamer-plugins-
 *     bad` reports `"maybe"` for HEVC and then fails to decode.
 *  2. **Measured support** — actually decoding a tiny sample. The brief asks for
 *     this (§ Media Capability Detection) and it is the only way to catch the
 *     WebKitGTK case above. It is expensive, so it is off by default and turned
 *     on by the Diagnostics screen or a settings toggle.
 *
 * The record models three states rather than a boolean, because "unknown" is a
 * real and common answer and collapsing it to `false` would make Luma refuse to
 * attempt formats that would have worked.
 */

import type { CodecId } from "./container";

export type SupportLevel =
  /** The runtime can decode this. */
  | "supported"
  /** The runtime cannot decode this, and said so. */
  | "unsupported"
  /** The runtime gave an ambiguous answer, or we have not checked yet. */
  | "unknown";

/** The codecs the brief calls out, grouped as the Diagnostics panel shows them. */
export const DETECTED_VIDEO_CODECS: readonly CodecId[] = [
  "h264",
  "vp8",
  "vp9",
  "av1",
  "hevc",
  "mpeg4",
];

export const DETECTED_AUDIO_CODECS: readonly CodecId[] = [
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
  "alac",
  "pcm",
  "ac3",
  "eac3",
];

export const DETECTED_CONTAINERS: readonly string[] = ["mp4", "webm", "matroska", "mov", "mpeg-ts"];

export interface CapabilityRecord {
  readonly video: Readonly<Record<string, SupportLevel>>;
  readonly audio: Readonly<Record<string, SupportLevel>>;
  readonly containers: Readonly<Record<string, SupportLevel>>;
  /** Whether `MediaSource` is usable, i.e. whether MSE-based streaming can work. */
  readonly mediaSource: SupportLevel;
  /** Whether HLS can be played natively (Safari) rather than via a library. */
  readonly nativeHls: SupportLevel;
  /** Whether `MediaSource` accepts HLS segments (a hint that HLS.js is viable). */
  readonly nativeDash: SupportLevel;
  /** Whether `RTCPeerConnection` exists. Gates any future remote-playback engine. */
  readonly webRtc: SupportLevel;
  /** Whether the Web Audio API is available, which the visualisers need. */
  readonly webAudio: SupportLevel;
  /** Whether `document.pictureInPictureEnabled`. */
  readonly pictureInPicture: SupportLevel;
  /** Whether the fullscreen API is available on an arbitrary element. */
  readonly fullscreen: SupportLevel;
  /** Whether `navigator.mediaSession` exists, for OS media controls. */
  readonly mediaSession: SupportLevel;
  /**
   * The user agent the record was taken from. Needed because a stored
   * capability record becomes stale after a WebView upgrade, and the version
   * string is the cheapest way to notice.
   */
  readonly userAgent: string;
  /** When detection ran, ms since epoch. */
  readonly detectedAt: number;
  /** True when at least one codec was settled by actually decoding a sample. */
  readonly measured: boolean;
}

/**
 * Codec → MIME type candidates for `canPlayType`.
 *
 * Several codecs need more than one candidate because the container/parameter
 * string matters: AV1 in an MP4 with `av01.0.05M.08` and AV1 in WebM are
 * separate queries, and a runtime may accept one and not the other.
 */
const VIDEO_CANDIDATES: Record<string, readonly string[]> = {
  h264: ['video/mp4; codecs="avc1.42E01E"', 'video/mp4; codecs="avc1.640028"'],
  hevc: [
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'video/mp4; codecs="hev1.1.6.L93.B0"',
    'video/mp4; codecs="hvc1.2.4.L153.B0"',
  ],
  vp8: ['video/webm; codecs="vp8"'],
  vp9: ['video/webm; codecs="vp9"', 'video/mp4; codecs="vp09.00.10.08"'],
  av1: ['video/mp4; codecs="av01.0.05M.08"', 'video/webm; codecs="av01.0.05M.08"'],
  mpeg4: ['video/mp4; codecs="mp4v.20.8"'],
};

const AUDIO_CANDIDATES: Record<string, readonly string[]> = {
  aac: ['audio/mp4; codecs="mp4a.40.2"', "audio/aac"],
  mp3: ['audio/mp4; codecs="mp3"', "audio/mpeg"],
  opus: ['audio/webm; codecs="opus"', 'audio/ogg; codecs="opus"'],
  vorbis: ['audio/webm; codecs="vorbis"', 'audio/ogg; codecs="vorbis"'],
  flac: ["audio/flac", 'audio/ogg; codecs="flac"'],
  alac: ['audio/mp4; codecs="alac"'],
  pcm: ['audio/wav; codecs="1"', "audio/wav", "audio/wave"],
  ac3: ["audio/ac3"],
  eac3: ["audio/eac3"],
};

const CONTAINER_CANDIDATES: Record<string, readonly string[]> = {
  mp4: ["video/mp4", "audio/mp4"],
  webm: ["video/webm", "audio/webm"],
  matroska: ["video/x-matroska"],
  mov: ["video/quicktime"],
  "mpeg-ts": ["video/mp2t"],
};

/** Narrow surface of `HTMLMediaElement` we use, so this module is testable. */
export interface CanPlayTypeProbe {
  canPlayType(type: string): string;
}

/**
 * Build a capability record by asking the runtime what it can play.
 *
 * `probe` is injected rather than reaching for `document` so this runs in a
 * worker, in a test, and in the Rust side of a diagnostic report.
 *
 * `canPlayType` returns `""`, `"maybe"` or `"probably"`. The mapping is
 * deliberate: only `""` counts as a definitive "no". Treating `"maybe"` as
 * unsupported would make Luma refuse to play H.264 on WebKitGTK, which is
 * exactly the false negative the brief warns about.
 */
export function detectCapabilities(
  probe: CanPlayTypeProbe | undefined,
  environment: CapabilityEnvironment = readEnvironment(),
  options: { detectedAt?: number } = {},
): CapabilityRecord {
  const video: Record<string, SupportLevel> = {};
  const audio: Record<string, SupportLevel> = {};
  const containers: Record<string, SupportLevel> = {};

  for (const codec of DETECTED_VIDEO_CODECS) {
    video[codec] = probeCandidates(probe, VIDEO_CANDIDATES[codec]);
  }
  for (const codec of DETECTED_AUDIO_CODECS) {
    audio[codec] = probeCandidates(probe, AUDIO_CANDIDATES[codec]);
  }
  for (const container of DETECTED_CONTAINERS) {
    containers[container] = probeCandidates(probe, CONTAINER_CANDIDATES[container]);
  }

  // HEVC deserves a note: WebKitGTK reports `"maybe"` on many Linux installs
  // that then fail to decode, so a "maybe" is downgraded to "unknown" rather
  // than "supported", which keeps the planner honest about the risk.
  if (video["hevc"] === "supported" && !environment.isChromium) {
    video["hevc"] = "unknown";
  }

  return {
    video,
    audio,
    containers,
    mediaSource: probeMediaSource(environment),
    nativeHls: probeNativeHls(environment),
    nativeDash: probeNativeDash(environment),
    webRtc: fromBoolean(environment.hasWebRtc),
    webAudio: fromBoolean(environment.hasWebAudio),
    pictureInPicture: fromBoolean(environment.hasPictureInPicture),
    fullscreen: fromBoolean(environment.hasFullscreen),
    mediaSession: fromBoolean(environment.hasMediaSession),
    userAgent: environment.userAgent,
    detectedAt: options.detectedAt ?? Date.now(),
    measured: false,
  };
}

/** Definite "no" only on an empty string; anything else is at worst unknown. */
function probeCandidates(
  probe: CanPlayTypeProbe | undefined,
  candidates: readonly string[] | undefined,
): SupportLevel {
  if (!probe || !candidates || candidates.length === 0) return "unknown";

  let sawMaybe = false;
  for (const candidate of candidates) {
    let answer: string;
    try {
      answer = probe.canPlayType(candidate);
    } catch {
      // A failed probe gives no evidence that a decoder is missing.
      sawMaybe = true;
      continue;
    }
    if (answer === "probably") return "supported";
    if (answer === "maybe") sawMaybe = true;
  }
  return sawMaybe ? "unknown" : "unsupported";
}

export interface CapabilityEnvironment {
  readonly userAgent: string;
  readonly isChromium: boolean;
  readonly isWebKit: boolean;
  readonly isFirefox: boolean;
  readonly hasMediaSource: boolean;
  readonly hasManagedMediaSource: boolean;
  readonly hasWebRtc: boolean;
  readonly hasWebAudio: boolean;
  readonly hasPictureInPicture: boolean;
  readonly hasFullscreen: boolean;
  readonly hasMediaSession: boolean;
  /** True when running inside a Tauri shell rather than a plain browser. */
  readonly isDesktop: boolean;
}

/**
 * Read the runtime environment.
 *
 * Feature detection is used for the APIs, but the *engine* is identified from
 * the user agent, because there is no feature that distinguishes Chromium's
 * HEVC support from WebKitGTK's. This is the one place a user-agent check is
 * justified, and it is isolated here for that reason.
 */
export function readEnvironment(): CapabilityEnvironment {
  const globalRef = globalThis as unknown as {
    navigator?: { userAgent?: string; mediaSession?: unknown };
    MediaSource?: unknown;
    ManagedMediaSource?: unknown;
    RTCPeerConnection?: unknown;
    webkitRTCPeerConnection?: unknown;
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
    document?: {
      pictureInPictureEnabled?: boolean;
      fullscreenEnabled?: boolean;
      webkitFullscreenEnabled?: boolean;
    };
  };

  const userAgent = globalRef.navigator?.userAgent ?? "";
  // Tauri injects this marker; it is more reliable than sniffing the UA for a
  // WebView identifier, which differs per platform.
  const isDesktop =
    typeof (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== "undefined";

  // Order matters: Edge and Opera both include "Chrome" in their UA.
  const isChromium =
    /\b(Chrome|Chromium|Edg|OPR)\//.test(userAgent) && !/\bFirefox\//.test(userAgent);
  const isFirefox = /\bFirefox\//.test(userAgent);
  const isWebKit = /AppleWebKit/.test(userAgent) && !isChromium && !isFirefox;

  const documentRef = globalRef.document;

  return {
    userAgent,
    isChromium,
    isWebKit,
    isFirefox,
    hasMediaSource: typeof globalRef.MediaSource !== "undefined",
    hasManagedMediaSource: typeof globalRef.ManagedMediaSource !== "undefined",
    hasWebRtc:
      typeof globalRef.RTCPeerConnection !== "undefined" ||
      typeof globalRef.webkitRTCPeerConnection !== "undefined",
    hasWebAudio:
      typeof globalRef.AudioContext !== "undefined" ||
      typeof globalRef.webkitAudioContext !== "undefined",
    hasPictureInPicture: documentRef?.pictureInPictureEnabled === true,
    hasFullscreen:
      documentRef?.fullscreenEnabled === true || documentRef?.webkitFullscreenEnabled === true,
    hasMediaSession: typeof globalRef.navigator?.mediaSession !== "undefined",
    isDesktop,
  };
}

function probeMediaSource(environment: CapabilityEnvironment): SupportLevel {
  if (environment.hasMediaSource || environment.hasManagedMediaSource) return "supported";
  return "unsupported";
}

/**
 * Safari plays HLS natively; every other engine needs a library. Detected from
 * the engine rather than from `canPlayType("application/vnd.apple.mpegurl")`,
 * which several non-Safari engines answer `"maybe"` to while being unable to
 * actually play a playlist.
 */
function probeNativeHls(environment: CapabilityEnvironment): SupportLevel {
  return environment.isWebKit ? "supported" : "unsupported";
}

/** No mainstream engine plays DASH natively; the record says so rather than guessing. */
function probeNativeDash(environment: CapabilityEnvironment): SupportLevel {
  return environment.hasMediaSource ? "unknown" : "unsupported";
}

function fromBoolean(value: boolean): SupportLevel {
  return value ? "supported" : "unsupported";
}

// --- Queries ---------------------------------------------------------------

export function supportForVideo(
  record: CapabilityRecord,
  codec: CodecId | "unknown",
): SupportLevel {
  return record.video[codec] ?? "unknown";
}

export function supportForAudio(
  record: CapabilityRecord,
  codec: CodecId | "unknown",
): SupportLevel {
  return record.audio[codec] ?? "unknown";
}

export function supportForContainer(record: CapabilityRecord, container: string): SupportLevel {
  return record.containers[container] ?? "unknown";
}

/**
 * A capability record with nothing known. Used before detection has run, and as
 * the value a worker or a test starts from. It must never be treated as "cannot
 * play anything" — every entry is `unknown`, so the planner still attempts
 * direct play.
 */
export const UNKNOWN_CAPABILITIES: CapabilityRecord = {
  video: {},
  audio: {},
  containers: {},
  mediaSource: "unknown",
  nativeHls: "unknown",
  nativeDash: "unknown",
  webRtc: "unknown",
  webAudio: "unknown",
  pictureInPicture: "unknown",
  fullscreen: "unknown",
  mediaSession: "unknown",
  userAgent: "",
  detectedAt: 0,
  measured: false,
};

/**
 * A record is stale when the user agent has changed — i.e. the WebView was
 * upgraded — which is the only realistic way a cached record goes wrong.
 */
export function isCapabilityRecordStale(
  record: CapabilityRecord,
  currentUserAgent: string,
): boolean {
  return record.userAgent !== currentUserAgent;
}

/** Human-readable rows for the Diagnostics panel. */
export function describeCapabilities(record: CapabilityRecord): readonly CapabilityRow[] {
  const rows: CapabilityRow[] = [];

  for (const [codec, level] of Object.entries(record.video)) {
    rows.push({ group: "Video", label: codec.toUpperCase(), level });
  }
  for (const [codec, level] of Object.entries(record.audio)) {
    rows.push({ group: "Audio", label: codec.toUpperCase(), level });
  }
  for (const [container, level] of Object.entries(record.containers)) {
    rows.push({ group: "Container", label: container, level });
  }

  rows.push({ group: "API", label: "Media Source Extensions", level: record.mediaSource });
  rows.push({ group: "API", label: "Native HLS", level: record.nativeHls });
  rows.push({ group: "API", label: "Web Audio", level: record.webAudio });
  rows.push({ group: "API", label: "Picture in Picture", level: record.pictureInPicture });
  rows.push({ group: "API", label: "Fullscreen", level: record.fullscreen });
  rows.push({ group: "API", label: "Media Session", level: record.mediaSession });

  return rows;
}

export interface CapabilityRow {
  readonly group: string;
  readonly label: string;
  readonly level: SupportLevel;
}
