/**
 * The playback planner.
 *
 * This module is the concrete implementation of the strategy in the brief:
 *
 *     Media Source → Probe → Can the WebView play it directly?
 *                                  ├─ yes → Direct Play
 *                                  └─ no  → Desktop?
 *                                             ├─ yes → Remuxable? → Remux → play
 *                                             │                     └ no → Transcode
 *                                             └─ no  → report unsupported
 *
 * Two properties matter more than the decision itself:
 *
 *  - **The decision is a value, not a branch.** The planner returns a
 *    `PlaybackPlan` describing what *should* happen. Nothing here performs IO.
 *    That is what lets the UI show "Luma can try: Remux / Transcode / Cancel"
 *    from the brief's error flow, and what makes the whole strategy testable
 *    without a browser or an ffmpeg binary.
 *  - **Direct play is attempted whenever it is not provably impossible.** A
 *    remux costs seconds and disk; a capability record saying `"unknown"` is
 *    not evidence of failure. The brief forbids transcoding everything by
 *    default, and this ordering is where that rule lives.
 */

import type { CapabilityRecord, SupportLevel } from "./capabilities";
import {
  type CodecId,
  type ContainerFormat,
  isAudioCodec,
  isBrowserFriendlyContainer,
  isRemuxableContainer,
  isVideoCodec,
  normaliseCodecId,
  remuxTarget,
} from "./container";
import type { MediaTracks } from "./tracks";

/** What Luma intends to do with a source. */
export type PlaybackStrategy = "direct" | "remux" | "transcode" | "unsupported";

export interface PlaybackPlan {
  readonly strategy: PlaybackStrategy;
  /** The container to remux or transcode into. Absent for direct play. */
  readonly targetContainer?: "mp4" | "webm";
  /**
   * True when the fallback requires the desktop shell. A web build that
   * receives a plan with this set must not attempt it — that is the
   * "This format is not supported by your browser" path from the brief.
   */
  readonly requiresDesktop: boolean;
  /** Why this strategy was chosen, in terms the UI can turn into copy. */
  readonly reason: PlanReason;
  /**
   * The specific codec that could not be handled, when there is one. Drives the
   * "Your current WebView does not expose HEVC decoding" message.
   */
  readonly blocker?: PlanBlocker;
  /** Fallbacks the user may be offered, in preference order. */
  readonly alternatives: readonly PlaybackStrategy[];
}

export type PlanReason =
  /** The runtime should play this as-is. */
  | "container-and-codecs-supported"
  /** Nothing is known about this media yet — attempt direct play and find out. */
  | "unprobed-assume-playable"
  /** A stream manifest; the streaming engine handles the container. */
  | "streaming-manifest"
  /** The container is not one browsers demux, but the codecs can be copied. */
  | "container-not-supported-remuxable"
  /** A codec the runtime cannot decode, but ffmpeg can copy into a new container. */
  | "codec-supported-after-remux"
  /** No direct path exists; ffmpeg must re-encode. */
  | "no-direct-path"
  /** The desktop shell is not present, so no fallback can run. */
  | "fallback-unavailable-on-web";

export interface PlanBlocker {
  readonly codec?: string;
  readonly codecId?: CodecId | "unknown";
  readonly container?: ContainerFormat;
  /** How confident we are. `unknown` support is worth attempting anyway. */
  readonly support: SupportLevel;
  /** A short technical phrase for the error panel, e.g. "HEVC Main 10". */
  readonly detail?: string;
}

export interface PlanInput {
  readonly container: ContainerFormat;
  readonly tracks: MediaTracks;
  readonly capabilities: CapabilityRecord;
  /** True when running inside the Tauri shell, which can run ffmpeg. */
  readonly hasDesktopFallback: boolean;
  /** True for HLS/DASH, which the streaming engine owns. */
  readonly isStream: boolean;
  /**
   * Set when the user has previously chosen a strategy for this item, or has
   * "always transcode" configured. Overrides the computed decision.
   */
  readonly forcedStrategy?: PlaybackStrategy;
}

/**
 * Decide how to play something.
 *
 * The web case is deliberately asymmetric with the desktop case: on the web,
 * "unsupported" is a final answer and the caller must show the format message
 * from the brief rather than pretending to play. On the desktop, an unsupported
 * codec is a prompt for the remux/transcode fallback.
 */
export function planPlayback(input: PlanInput): PlaybackPlan {
  if (input.forcedStrategy) {
    return forcedPlan(input, input.forcedStrategy);
  }

  if (input.isStream) {
    return {
      strategy: "direct",
      requiresDesktop: false,
      reason: "streaming-manifest",
      alternatives: [],
    };
  }

  const videoCodec = pickPrimaryVideoCodec(input.tracks);
  const audioCodec = pickPrimaryAudioCodec(input.tracks);

  const containerLevel = supportForContainerStrategy(input.container, input.capabilities);
  const videoLevel = videoCodec
    ? supportForCodecStrategy(videoCodec, input.capabilities)
    : "supported";
  const audioLevel = audioCodec
    ? supportForCodecStrategy(audioCodec, input.capabilities)
    : "supported";

  // No tracks at all means an unprobed source: unknown, not unplayable.
  if (!videoCodec && !audioCodec) {
    return {
      strategy: "direct",
      requiresDesktop: false,
      reason: "unprobed-assume-playable",
      alternatives: [],
    };
  }

  // Direct play is attempted whenever it is not *provably* impossible. What
  // rules it out is evidence of failure — a definite `"unsupported"` from the
  // capability record, or a container browsers are structurally unable to
  // demux. `"unknown"` never rules it out: only the attempt settles that, and
  // requiring a positive `"supported"` here would mean a never-measured codec
  // in an MP4 was refused rather than tried.
  // A measured `"supported"` outranks the static list: the list is what is
  // generally true of browsers, the record is what is true of this one.
  const containerUnplayable =
    containerLevel === "unsupported" ||
    (containerLevel !== "supported" && !isBrowserFriendlyContainer(input.container));
  const codecUnplayable = videoLevel === "unsupported" || audioLevel === "unsupported";

  if (!containerUnplayable && !codecUnplayable) {
    return {
      strategy: "direct",
      requiresDesktop: false,
      reason: "container-and-codecs-supported",
      alternatives: [],
    };
  }

  // A definitively-unsupported codec can never be fixed by changing container.
  const blockedCodec =
    videoLevel === "unsupported"
      ? videoCodec
      : audioLevel === "unsupported"
        ? audioCodec
        : undefined;

  const target = remuxTarget(input.container, videoCodec, audioCodec);
  // Only a repackaging step is warranted when the *container* is the obstacle.
  // A container ffmpeg cannot copy out of is not a remux candidate at all.
  const containerIsTheProblem = containerUnplayable && isRemuxableContainer(input.container);

  // Every branch below produces `requiresDesktop: true`, so none of them may be
  // taken without a desktop shell to run the conversion in. Gating here rather
  // than in the caller is what makes the plan honest: a web caller that received
  // a remux plan would have nothing to execute it with, and the brief's
  // "This format is not supported by your browser" is the correct answer there
  // instead. Falling through lands on the final return, which reports
  // `fallback-unavailable-on-web`.
  const canFallBack = input.hasDesktopFallback;

  if (canFallBack && !blockedCodec && containerIsTheProblem && target) {
    // Only the container is the obstacle, and ffmpeg can copy the streams into
    // one the runtime accepts. This is the common MKV case from the brief.
    return fallbackPlan("remux", target, {
      reason: "container-not-supported-remuxable",
      blocker: { container: input.container, support: containerLevel },
    });
  }

  if (canFallBack && blockedCodec) {
    // A codec is unsupported. If the container is also remuxable to a valid
    // target, offer remux first as a cheaper fallback; otherwise transcode
    // directly into a browser-friendly container (even for MP4/MOV/WebM).
    const transcodeTarget = target ?? "mp4";
    return fallbackPlan("transcode", transcodeTarget, {
      reason: target ? "codec-supported-after-remux" : "no-direct-path",
      blocker: {
        codecId: blockedCodec,
        codec: codecLabel(blockedCodec, input.tracks),
        container: input.container,
        support: videoLevel === "unsupported" ? videoLevel : audioLevel,
      },
      alternatives: target ? ["remux", "transcode"] : ["transcode"],
    });
  }

  if (canFallBack) {
    return fallbackPlan("transcode", target ?? "mp4", {
      reason: "no-direct-path",
      blocker: {
        container: input.container,
        support: containerLevel,
      },
    });
  }

  // Nothing can be done here.
  return {
    strategy: "unsupported",
    requiresDesktop: false,
    reason: input.hasDesktopFallback ? "no-direct-path" : "fallback-unavailable-on-web",
    blocker: {
      ...(blockedCodec === undefined
        ? {}
        : { codecId: blockedCodec, codec: codecLabel(blockedCodec, undefined) }),
      container: input.container,
      support: blockedCodec
        ? videoLevel === "unsupported"
          ? videoLevel
          : audioLevel
        : containerLevel,
    },
    alternatives: input.hasDesktopFallback ? ["transcode"] : [],
  };
}

function fallbackPlan(
  strategy: "remux" | "transcode",
  targetContainer: "mp4" | "webm",
  extra: {
    reason: PlanReason;
    blocker: PlanBlocker;
    alternatives?: readonly PlaybackStrategy[];
  },
): PlaybackPlan {
  return {
    strategy,
    targetContainer,
    requiresDesktop: true,
    reason: extra.reason,
    blocker: extra.blocker,
    alternatives: extra.alternatives ?? [strategy],
  };
}

function forcedPlan(input: PlanInput, strategy: PlaybackStrategy): PlaybackPlan {
  if (strategy === "direct") {
    return {
      strategy: "direct",
      requiresDesktop: false,
      reason: "container-and-codecs-supported",
      alternatives: [],
    };
  }

  if (strategy === "unsupported") {
    return {
      strategy: "unsupported",
      requiresDesktop: false,
      reason: input.hasDesktopFallback ? "no-direct-path" : "fallback-unavailable-on-web",
      alternatives: [],
    };
  }

  const videoCodec = pickPrimaryVideoCodec(input.tracks);
  const audioCodec = pickPrimaryAudioCodec(input.tracks);
  const target = remuxTarget(input.container, videoCodec, audioCodec) ?? "mp4";

  return {
    strategy,
    targetContainer: target,
    requiresDesktop: true,
    reason: strategy === "remux" ? "container-not-supported-remuxable" : "no-direct-path",
    alternatives: strategy === "remux" ? ["remux", "transcode"] : ["transcode"],
  };
}

// --- Capability lookups ----------------------------------------------------

/**
 * Look a codec up in the capability record.
 *
 * The video and audio tables are disjoint, so picking the right one from the
 * codec's own classification avoids a lookup order that would silently return
 * the video answer for an audio codec that happened to share a name.
 */
function supportForCodecStrategy(codec: CodecId, capabilities: CapabilityRecord): SupportLevel {
  if (codec === "unknown") return "unknown";
  if (isAudioCodec(codec)) return capabilities.audio[codec] ?? "unknown";
  if (isVideoCodec(codec)) return capabilities.video[codec] ?? "unknown";
  return "unknown";
}

function supportForContainerStrategy(
  container: ContainerFormat,
  capabilities: CapabilityRecord,
): SupportLevel {
  const key = container === "mpeg-ps" ? "mpeg-ts" : container;
  return capabilities.containers[key] ?? "unknown";
}

function pickPrimaryVideoCodec(tracks: MediaTracks): CodecId | undefined {
  const track = tracks.video.find((candidate) => candidate.isAttachedPicture !== true);
  return track ? codecIdFromTrack(track.codecId, track.codec) : undefined;
}

function pickPrimaryAudioCodec(tracks: MediaTracks): CodecId | undefined {
  const track = tracks.audio.find((candidate) => candidate.isDefault) ?? tracks.audio[0];
  return track ? codecIdFromTrack(track.codecId, track.codec) : undefined;
}

/**
 * Tracks carry both a raw probe id and a display name; either may be the only
 * one populated depending on which normaliser produced the track. `normaliseCodecId`
 * owns the alias table, so this only decides which of the two fields to read.
 */
function codecIdFromTrack(codecId: string | undefined, codec: string | undefined): CodecId {
  const fromId = normaliseCodecId(codecId);
  return fromId === "unknown" ? normaliseCodecId(codec) : fromId;
}

/**
 * A display label for the blocker, used in the "Codec: HEVC Main 10" line.
 * Combines the codec family with the profile when the track carries one.
 */
function codecLabel(codec: CodecId, tracks: MediaTracks | undefined): string {
  const display = CODEC_LABELS[codec];
  if (!tracks) return display;

  const track = [...tracks.video, ...tracks.audio].find((candidate) => {
    const id = codecIdFromTrack(candidate.codecId, candidate.codec);
    return id === codec;
  });

  const profile = track?.codec;
  if (profile && profile.toLowerCase() !== codec) return profile;
  return display;
}

const CODEC_LABELS: Record<CodecId, string> = {
  h264: "H.264",
  hevc: "HEVC",
  av1: "AV1",
  vp8: "VP8",
  vp9: "VP9",
  mpeg4: "MPEG-4",
  mpeg2video: "MPEG-2",
  theora: "Theora",
  wmv: "WMV",
  aac: "AAC",
  mp3: "MP3",
  opus: "Opus",
  vorbis: "Vorbis",
  flac: "FLAC",
  alac: "ALAC",
  pcm: "PCM",
  ac3: "AC-3",
  eac3: "E-AC-3",
  dts: "DTS",
  truehd: "TrueHD",
  wma: "WMA",
  unknown: "Unknown",
};

// --- UI helpers ------------------------------------------------------------

/**
 * The error copy from the brief's § Error Handling flow.
 *
 * Returned as structured data rather than a formatted string so the UI can lay
 * it out (the brief's example has the codec on its own line) and so the labels
 * can be translated later.
 */
export interface UnsupportedExplanation {
  readonly headline: string;
  readonly codecLine?: string;
  readonly explanation: string;
  readonly actions: readonly UnsupportedAction[];
}

export interface UnsupportedAction {
  readonly strategy: PlaybackStrategy;
  readonly label: string;
}

export function explainUnsupported(
  plan: PlaybackPlan,
  engineName = "WebView",
): UnsupportedExplanation {
  const actions: UnsupportedAction[] = [];

  if (plan.alternatives.includes("remux")) {
    actions.push({ strategy: "remux", label: "Remux" });
  }
  if (plan.alternatives.includes("transcode")) {
    actions.push({ strategy: "transcode", label: "Transcode" });
  }

  const blocker = plan.blocker;
  const codecLine = blocker?.codec
    ? `Codec: ${blocker.codec}`
    : blocker?.container
      ? `Container: ${containerDisplayName(blocker.container)}`
      : undefined;

  if (actions.length === 0) {
    return {
      headline: "This format is not supported by your browser.",
      ...(codecLine === undefined ? {} : { codecLine }),
      explanation:
        "Luma cannot play this file in the browser. Opening it in the desktop app would allow Luma to convert it first.",
      actions,
    };
  }

  const explanation =
    blocker?.codec !== undefined
      ? `Your current ${engineName} does not expose ${blocker.codec} decoding. Luma can convert the file into a format it can play.`
      : `Your current ${engineName} cannot open this container. Luma can repackage it without re-encoding, which is fast and lossless.`;

  return {
    headline: "Unable to play this video directly.",
    ...(codecLine === undefined ? {} : { codecLine }),
    explanation,
    actions,
  };
}

const CONTAINER_DISPLAY_NAMES: Record<ContainerFormat, string> = {
  mp4: "MPEG-4",
  webm: "WebM",
  matroska: "Matroska",
  mov: "QuickTime",
  "mpeg-ts": "MPEG-TS",
  "mpeg-ps": "MPEG-PS",
  ogg: "Ogg",
  avi: "AVI",
  flv: "FLV",
  asf: "ASF / WMV",
  wav: "WAV",
  flac: "FLAC",
  mp3: "MP3",
  aac: "AAC",
  "ogg-audio": "Ogg Audio",
  hls: "HLS",
  dash: "DASH",
  unknown: "Unknown",
};

export function containerDisplayName(container: ContainerFormat): string {
  return CONTAINER_DISPLAY_NAMES[container] ?? container;
}
