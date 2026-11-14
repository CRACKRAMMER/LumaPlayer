import {
  classifyBytes,
  containerDisplayName,
  containerFromExtension,
  containerFromPath,
  detectCapabilities,
  EMPTY_TRACKS,
  explainUnsupported,
  isAudioOnlyContainer,
  mediaKindFromMimeType,
  mediaKindFromPath,
  planPlayback,
  resolveTarget,
  sourceLocation,
  UNKNOWN_CAPABILITIES,
  type CapabilityRecord,
  type ContainerFormat,
  type MediaSource,
  type MediaTracks,
  type PlaybackPlan,
  type ProbeResult,
  type UnsupportedExplanation,
} from "@luma/media-core";
import type { MediaToolSourceInput, PlatformAdapter } from "@luma/platform";

const AUDIO_EXTENSIONS = new Set([
  "aac",
  "aif",
  "aiff",
  "alac",
  "ape",
  "flac",
  "m4a",
  "m4b",
  "mka",
  "mp3",
  "oga",
  "ogg",
  "opus",
  "wav",
  "wave",
  "wma",
  "wv",
]);

let cachedCapabilities: CapabilityRecord | undefined;

export function detectSessionCapabilities(): CapabilityRecord {
  if (cachedCapabilities !== undefined) return cachedCapabilities;

  try {
    const doc = globalThis.document;
    if (doc === undefined || typeof doc.createElement !== "function") {
      cachedCapabilities = UNKNOWN_CAPABILITIES;
      return cachedCapabilities;
    }
    const video = doc.createElement("video");
    if (typeof video.canPlayType !== "function") {
      cachedCapabilities = UNKNOWN_CAPABILITIES;
      return cachedCapabilities;
    }
    cachedCapabilities = detectCapabilities(video);
    return cachedCapabilities;
  } catch {
    cachedCapabilities = UNKNOWN_CAPABILITIES;
    return cachedCapabilities;
  }
}

export function extensionOf(location: string): string {
  const withoutQuery = location.split(/[?#]/, 1)[0] ?? location;
  const lastSegment = withoutQuery.split(/[/\\]/).pop() ?? withoutQuery;
  const dotIndex = lastSegment.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === lastSegment.length - 1) return "";
  return lastSegment.slice(dotIndex + 1).toLowerCase();
}

export function isLikelyAudioSource(source: MediaSource, probe?: ProbeResult): boolean {
  if (probe !== undefined) {
    if (probe.tracks.video.length === 0 && probe.tracks.audio.length > 0) return true;
    if (probe.tracks.video.length > 0) return false;
  }

  const resolved = resolveTarget(source);
  const location = sourceLocation(resolved);
  const ext = extensionOf(location);
  if (ext !== "" && AUDIO_EXTENSIONS.has(ext)) return true;

  if (mediaKindFromPath(location) === "audio") return true;
  if (isAudioOnlyContainer(containerFromPath(location))) return true;

  if (resolved.kind === "blob" || resolved.kind === "memory") {
    const byMime = mediaKindFromMimeType(resolved.mimeType);
    if (byMime === "audio") return true;
    if (byMime === "video") return false;
  }

  return false;
}

const KNOWN_CONTAINERS: ReadonlySet<string> = new Set<ContainerFormat>([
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
]);

function resolveProbeContainer(raw: string | undefined, fallback: ContainerFormat): ContainerFormat {
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "unknown") return fallback;
  if (normalized.includes(",")) {
    // e.g. ffprobe reports "matroska,webm" for both MKV and WebM; keep byte-sniffed WebM if known.
    if (fallback !== "unknown") return fallback;
    const firstPart = normalized.split(",")[0]?.trim() ?? "";
    if (KNOWN_CONTAINERS.has(firstPart)) return firstPart as ContainerFormat;
    const mapped = containerFromExtension(firstPart);
    return mapped === "unknown" ? fallback : mapped;
  }
  if (KNOWN_CONTAINERS.has(normalized)) return normalized as ContainerFormat;
  const mapped = containerFromExtension(normalized);
  return mapped === "unknown" ? fallback : mapped;
}

export function toMediaToolSourceInput(source: MediaSource): MediaToolSourceInput | undefined {
  const resolved = resolveTarget(source);
  if (resolved.kind === "file") {
    return { path: resolved.path };
  }
  if (resolved.kind === "url") {
    return { url: resolved.url };
  }
  return undefined;
}

async function detectContainerForSource(source: MediaSource): Promise<ContainerFormat> {
  const resolved = resolveTarget(source);

  if (resolved.kind === "blob") {
    try {
      const slice = resolved.blob.slice(0, 4096);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      const classified = classifyBytes(bytes, resolved.extension);
      if (classified.container !== "unknown") return classified.container;
    } catch {
      // Fall back to filename classification below when reading bytes fails.
    }
  } else if (resolved.kind === "memory") {
    const raw =
      resolved.data instanceof Uint8Array ? resolved.data : new Uint8Array(resolved.data);
    const classified = classifyBytes(raw.subarray(0, 4096), resolved.extension);
    if (classified.container !== "unknown") return classified.container;
  }

  const fromLocation = containerFromPath(sourceLocation(resolved));
  if (fromLocation !== "unknown") return fromLocation;
  return containerFromPath(resolved.displayName);
}

export interface InspectionReport {
  readonly container: ContainerFormat;
  readonly containerName: string;
  readonly probe?: ProbeResult;
  readonly plan: PlaybackPlan;
  readonly explanation: UnsupportedExplanation;
  readonly isAudioOnly: boolean;
  readonly mediaToolInput?: MediaToolSourceInput;
}

export async function inspectAndPlan(
  source: MediaSource,
  platform: PlatformAdapter,
  engineTracks?: MediaTracks,
  capabilities?: CapabilityRecord,
): Promise<InspectionReport> {
  const resolved = resolveTarget(source);
  const mediaToolInput = toMediaToolSourceInput(resolved);
  let container = await detectContainerForSource(resolved);

  let probe: ProbeResult | undefined;
  if (platform.mediaTools.probe !== undefined && mediaToolInput !== undefined) {
    try {
      probe = await platform.mediaTools.probe(mediaToolInput, resolved.displayName);
      container = resolveProbeContainer(probe.info.file.container, container);
    } catch {
      probe = undefined;
    }
  }

  const tracks = probe?.tracks ?? engineTracks ?? EMPTY_TRACKS;
  const isStream = resolved.kind === "url" && resolved.stream !== undefined;
  const plan = planPlayback({
    container,
    tracks,
    capabilities: capabilities ?? detectSessionCapabilities(),
    hasDesktopFallback: platform.mediaTools.startTranscode !== undefined,
    isStream,
  });
  const explanation = explainUnsupported(
    plan,
    platform.kind === "desktop" ? "WebView" : "Browser",
  );

  return {
    container,
    containerName: containerDisplayName(container),
    ...(probe === undefined ? {} : { probe }),
    plan,
    explanation,
    isAudioOnly: isLikelyAudioSource(resolved, probe),
    ...(mediaToolInput === undefined ? {} : { mediaToolInput }),
  };
}
