import {
  classifyBytes,
  containerDisplayName,
  containerFromExtension,
  containerFromPath,
  detectCapabilities,
  EMPTY_TRACKS,
  explainUnsupported,
  isAudioOnly,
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
import type { PlatformAdapter } from "@luma/platform";

const IMAGE_EXTENSIONS = new Set([
  "avif",
  "bmp",
  "gif",
  "jpeg",
  "jpg",
  "png",
  "webp",
]);

const IMAGE_MIME_LABELS: Readonly<Record<string, string>> = {
  "image/avif": "AVIF",
  "image/bmp": "BMP",
  "image/gif": "GIF",
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
};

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

export function isLikelyImageSource(source: MediaSource): boolean {
  const resolved = resolveTarget(source);
  const mime = resolved.mimeType?.toLowerCase().split(";")[0]?.trim();
  if (mime === "image/svg+xml") return false;
  if (mime !== undefined && mime.startsWith("image/")) return true;
  if (mime !== undefined && (mime.startsWith("video/") || mime.startsWith("audio/"))) return false;

  const locationExt = extensionOf(sourceLocation(resolved));
  if (locationExt !== "" && IMAGE_EXTENSIONS.has(locationExt)) return true;

  const nameExt = extensionOf(resolved.displayName);
  if (nameExt !== "" && IMAGE_EXTENSIONS.has(nameExt)) return true;

  return false;
}

export function imageFormatLabel(source: MediaSource): string {
  const resolved = resolveTarget(source);
  const mime = resolved.mimeType?.toLowerCase().split(";")[0]?.trim();
  if (mime !== undefined && IMAGE_MIME_LABELS[mime] !== undefined) {
    return IMAGE_MIME_LABELS[mime];
  }
  const ext = extensionOf(sourceLocation(resolved)) || extensionOf(resolved.displayName);
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "JPEG";
    case "png":
      return "PNG";
    case "webp":
      return "WebP";
    case "gif":
      return "GIF";
    case "avif":
      return "AVIF";
    case "bmp":
      return "BMP";
    default:
      return "Image";
  }
}

export function isLikelyAudioSource(source: MediaSource, probe?: ProbeResult): boolean {
  if (isLikelyImageSource(source)) return false;
  if (probe !== undefined) {
    if (!isAudioOnly(probe.tracks)) return false;
    if (probe.tracks.audio.length > 0) return true;
  }

  const resolved = resolveTarget(source);
  const byMime = mediaKindFromMimeType(resolved.mimeType);
  if (byMime === "audio") return true;
  if (byMime === "video" || byMime === "image") return false;

  const location = sourceLocation(resolved);
  const ext = extensionOf(location);
  if (ext !== "" && AUDIO_EXTENSIONS.has(ext)) return true;

  if (mediaKindFromPath(location) === "audio") return true;
  if (isAudioOnlyContainer(containerFromPath(location))) return true;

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
  "asf",
  "wav",
  "flac",
  "mp3",
  "aac",
  "ogg-audio",
  "hls",
  "dash",
  "unknown",
]);

function resolveProbeContainer(
  raw: string | undefined,
  fallback: ContainerFormat,
): ContainerFormat {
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

type LocalMediaInput = { readonly path: string };

// The player already fetches network media. Neither inspection nor artwork
// extraction should start a second request through the desktop tools.
export function toMediaToolSourceInput(source: MediaSource): LocalMediaInput | undefined {
  const resolved = resolveTarget(source);
  if (
    resolved.kind !== "file" ||
    !resolved.path.trim() ||
    /^[a-z][\w+.-]*:\/\//i.test(resolved.path)
  )
    return undefined;
  return { path: resolved.path };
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
    const raw = resolved.data instanceof Uint8Array ? resolved.data : new Uint8Array(resolved.data);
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
  readonly isImage?: boolean;
  readonly mediaToolInput?: LocalMediaInput;
}

export async function inspectAndPlan(
  source: MediaSource,
  platform: PlatformAdapter,
  engineTracks?: MediaTracks,
  capabilities?: CapabilityRecord,
  options?: { readonly nativeMpvActive?: boolean },
): Promise<InspectionReport> {
  const resolved = resolveTarget(source);
  if (isLikelyImageSource(resolved)) {
    const plan: PlaybackPlan = {
      strategy: "direct",
      requiresDesktop: false,
      reason: "container-and-codecs-supported",
      alternatives: [],
    };
    return {
      container: "unknown",
      containerName: imageFormatLabel(resolved),
      plan,
      explanation: explainUnsupported(plan, platform.kind === "desktop" ? "WebView" : "Browser"),
      isAudioOnly: false,
      isImage: true,
    };
  }
  const localInput = toMediaToolSourceInput(resolved);
  const { mediaTools } = platform;
  const mediaToolInput = mediaTools.available.includes("ffmpeg") ? localInput : undefined;
  let container = await detectContainerForSource(resolved);

  let probe: ProbeResult | undefined;
  if (localInput && mediaTools.probe && mediaTools.available.includes("ffprobe")) {
    try {
      probe = await mediaTools.probe(localInput, resolved.displayName);
      container = resolveProbeContainer(probe.info.file.container, container);
    } catch {
      probe = undefined;
    }
  }

  const tracks = probe?.tracks ?? engineTracks ?? EMPTY_TRACKS;
  const isStream = resolved.kind === "url" && resolved.stream !== undefined;
  const plan: PlaybackPlan = options?.nativeMpvActive
    ? {
        strategy: "direct",
        requiresDesktop: false,
        reason: "container-and-codecs-supported",
        alternatives: [],
      }
    : planPlayback({
        container,
        tracks,
        capabilities: capabilities ?? detectSessionCapabilities(),
        hasDesktopFallback: mediaToolInput !== undefined && mediaTools.startTranscode !== undefined,
        isStream,
      });
  const explanation = explainUnsupported(
    plan,
    options?.nativeMpvActive ? "libmpv" : platform.kind === "desktop" ? "WebView" : "Browser",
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
