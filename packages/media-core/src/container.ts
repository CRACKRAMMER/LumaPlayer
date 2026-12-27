/**
 * Container and codec vocabulary.
 *
 * This module answers two questions that the playback planner asks constantly:
 * "what is this file?" and "will a WebView play it?". Keeping both answers here
 * — rather than in the planner — means the format list from the brief is
 * stated once and cannot drift between the web and desktop paths.
 */

import { extensionOf } from "@luma/shared";

/** Container formats Luma recognises by extension or by probe. */
export type ContainerFormat =
  | "mp4"
  | "webm"
  | "matroska"
  | "mov"
  | "mpeg-ts"
  | "mpeg-ps"
  | "ogg"
  | "avi"
  | "flv"
  | "asf"
  | "wav"
  | "flac"
  | "mp3"
  | "aac"
  | "ogg-audio"
  | "hls"
  | "dash"
  | "unknown";

/**
 * Normalised codec identifiers.
 *
 * Deliberately a small closed set: any codec not listed is reported by its raw
 * probe name through `codecId` on the track, and treated as "not directly
 * playable" by the planner. Being conservative here means an unknown codec
 * takes the remux/transcode path instead of failing mid-playback.
 */
export type CodecId =
  | "h264"
  | "hevc"
  | "av1"
  | "vp8"
  | "vp9"
  | "mpeg4"
  | "mpeg2video"
  | "theora"
  | "wmv"
  | "aac"
  | "mp3"
  | "opus"
  | "vorbis"
  | "flac"
  | "alac"
  | "pcm"
  | "ac3"
  | "eac3"
  | "dts"
  | "truehd"
  | "wma"
  | "unknown";

export type MediaKind = "video" | "audio" | "image" | "subtitle" | "playlist" | "unknown";

// --- Extension tables ------------------------------------------------------

const CONTAINER_BY_EXTENSION = new Map<string, ContainerFormat>([
  ["mp4", "mp4"],
  ["m4v", "mp4"],
  ["m4a", "mp4"],
  ["m4b", "mp4"],
  ["mov", "mov"],
  ["webm", "webm"],
  ["mkv", "matroska"],
  ["mka", "matroska"],
  ["mks", "matroska"],
  ["ts", "mpeg-ts"],
  ["mts", "mpeg-ts"],
  ["m2ts", "mpeg-ts"],
  ["mpg", "mpeg-ps"],
  ["mpeg", "mpeg-ps"],
  ["vob", "mpeg-ps"],
  ["ogv", "ogg"],
  ["ogm", "ogg"],
  ["oga", "ogg-audio"],
  ["ogg", "ogg-audio"],
  ["opus", "ogg-audio"],
  ["avi", "avi"],
  ["flv", "flv"],
  ["wmv", "asf"],
  ["asf", "asf"],
  ["wma", "asf"],
  ["wav", "wav"],
  ["wave", "wav"],
  ["flac", "flac"],
  ["mp3", "mp3"],
  ["aac", "aac"],
  ["m3u8", "hls"],
  ["m3u", "hls"],
  ["mpd", "dash"],
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mkv",
  "ts",
  "mts",
  "m2ts",
  "mpg",
  "mpeg",
  "vob",
  "ogv",
  "ogm",
  "avi",
  "flv",
  "wmv",
  "asf",
  "3gp",
  "m2v",
]);

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "m4a",
  "m4b",
  "aac",
  "flac",
  "wav",
  "wave",
  "ogg",
  "oga",
  "opus",
  "wma",
  "aiff",
  "aif",
  "ape",
  "wv",
  "mka",
]);

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif", "gif", "bmp"]);

const SUBTITLE_EXTENSIONS = new Set([
  "srt",
  "vtt",
  "ass",
  "ssa",
  "sub",
  "lrc",
  "sbv",
  "ttml",
  "dfxp",
]);

const PLAYLIST_EXTENSIONS = new Set(["m3u", "m3u8", "pls", "xspf"]);

/**
 * The extension table, by kind, for callers that need to *list* it.
 *
 * The four sets above are private because `mediaKindFromExtension` is the only
 * question the rest of media-core asks. But a file dialog has to be handed a
 * filter, and the list of what Luma can open is exactly this table — so it is
 * published here rather than copied into the adapter that needs it. A second
 * copy is how a format gets added to the parser and forgotten in the picker,
 * which presents as "Luma cannot open .avif" while `mediaKindFromPath` returns
 * `"image"` for it, and the two are read by different people.
 *
 * A **function** and not the sets themselves: a caller that received a `Set`
 * could mutate it, and this table is consulted on every classification.
 *
 * `"unknown"` gets the empty list rather than everything: a filter that matched
 * every file is what the absence of a filter already means, and returning the
 * union here would make "unknown" quietly mean "all".
 */
export function extensionsForKind(kind: MediaKind): readonly string[] {
  switch (kind) {
    case "video":
      return [...VIDEO_EXTENSIONS];
    case "audio":
      return [...AUDIO_EXTENSIONS];
    case "image":
      return [...IMAGE_EXTENSIONS];
    case "subtitle":
      return [...SUBTITLE_EXTENSIONS];
    case "playlist":
      return [...PLAYLIST_EXTENSIONS];
    case "unknown":
      return [];
  }
}

/**
 * Extensions that are BOTH a playlist and a media manifest.
 *
 * `.m3u8` is the collision that matters: it is HLS when it contains
 * `#EXT-X-` tags and an extended M3U playlist when it contains plain `#EXTINF`
 * entries with file paths. Guessing wrong sends a local playlist to a streaming
 * engine. The resolver therefore never decides from the extension alone —
 * `classify.byContent` reads the first bytes.
 */
export const AMBIGUOUS_EXTENSIONS = new Set(["m3u8", "m3u"]);

export function containerFromExtension(extension: string): ContainerFormat {
  return CONTAINER_BY_EXTENSION.get(extension.toLowerCase()) ?? "unknown";
}

export function containerFromPath(pathOrName: string): ContainerFormat {
  return containerFromExtension(extensionOf(pathOrName));
}

/** Classify a file by its extension alone. Content sniffing refines this. */
export function mediaKindFromExtension(extension: string): MediaKind {
  const ext = extension.toLowerCase();

  // Ambiguous extensions can only be resolved by reading the file.
  if (AMBIGUOUS_EXTENSIONS.has(ext)) return "playlist";

  if (SUBTITLE_EXTENSIONS.has(ext)) return "subtitle";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (PLAYLIST_EXTENSIONS.has(ext)) return "playlist";
  return "unknown";
}

export function mediaKindFromPath(pathOrName: string): MediaKind {
  return mediaKindFromExtension(extensionOf(pathOrName));
}

export function isSubtitleExtension(extension: string): boolean {
  return SUBTITLE_EXTENSIONS.has(extension.toLowerCase());
}

export function isPlaylistExtension(extension: string): boolean {
  return PLAYLIST_EXTENSIONS.has(extension.toLowerCase());
}

const PLAYLIST_MIME_TYPES = new Set([
  "audio/x-mpegurl",
  "audio/mpegurl",
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "application/mpegurl",
]);

const SUBTITLE_MIME_TYPES = new Set([
  "text/vtt",
  "application/x-subrip",
  "text/srt",
  "application/ttml+xml",
  "text/x-ssa",
  "text/x-ass",
]);

/**
 * Refine a classification using a MIME type, which is more trustworthy than an
 * extension when a picker or a server supplies one.
 */
export function mediaKindFromMimeType(mimeType: string | undefined): MediaKind | undefined {
  if (!mimeType) return undefined;
  const mime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mime === "") return undefined;

  if (SUBTITLE_MIME_TYPES.has(mime)) return "subtitle";
  if (PLAYLIST_MIME_TYPES.has(mime)) return "playlist";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/x-matroska") return "video";
  if (mime === "application/ogg") return "audio";
  return undefined;
}

// --- Content sniffing ------------------------------------------------------

export interface ContentClassification {
  readonly kind: MediaKind;
  /** Container, when the leading bytes or the extension identify one. */
  readonly container: ContainerFormat;
  /** True when leading bytes were available and used. */
  readonly sniffed: boolean;
  /**
   * Set for the `.m3u8` collision: distinguishes an HLS manifest from a
   * playlist of local files, which share an extension.
   */
  readonly isHlsManifest: boolean;
}

/**
 * Classify by leading bytes, falling back to the extension.
 *
 * Reads at most the first 2 KiB, which is enough for every container signature
 * below and for the HLS/playlist distinction. Sniffing is a *refinement*: a
 * short or unreadable prefix degrades to the extension-based answer rather
 * than failing, because a user dragging a file in should not see an error
 * before anything has been attempted.
 */
export function classifyBytes(
  prefix: Uint8Array | undefined,
  extension: string,
): ContentClassification {
  const loweredExt = extension.toLowerCase();
  const extensionKind = mediaKindFromExtension(loweredExt);
  const extensionContainer = containerFromExtension(loweredExt);

  if (!prefix || prefix.byteLength < 6) {
    return {
      kind: extensionKind,
      container: extensionContainer,
      sniffed: false,
      isHlsManifest: false,
    };
  }

  if (looksLikeHlsManifest(prefix)) {
    return { kind: "playlist", container: "hls", sniffed: true, isHlsManifest: true };
  }

  if (looksLikeDashManifest(prefix)) {
    return { kind: "playlist", container: "dash", sniffed: true, isHlsManifest: false };
  }

  if (looksLikeM3uPlaylist(prefix)) {
    return { kind: "playlist", container: extensionContainer, sniffed: true, isHlsManifest: false };
  }

  if (looksLikeWebVtt(prefix)) {
    return { kind: "subtitle", container: "unknown", sniffed: true, isHlsManifest: false };
  }

  if (prefix.byteLength < 12) {
    return {
      kind: extensionKind,
      container: extensionContainer,
      sniffed: false,
      isHlsManifest: false,
    };
  }

  const isoBrand = readIsoBrand(prefix);
  if (isoBrand !== undefined) {
    const isAudioBrand =
      isoBrand === "M4A " ||
      isoBrand === "M4B " ||
      isoBrand === "M4P " ||
      loweredExt === "m4a" ||
      loweredExt === "m4b";
    return {
      kind: isAudioBrand ? "audio" : "video",
      container: isoBrand === "qt  " ? "mov" : "mp4",
      sniffed: true,
      isHlsManifest: false,
    };
  }

  if (matchesSignature(prefix, MATROSKA_SIGNATURE)) {
    // Matroska and WebM share the EBML signature; only the DocType separates
    // them, and the distinction decides whether direct play is attempted.
    const container: ContainerFormat = looksLikeWebm(prefix) ? "webm" : "matroska";
    const kind: MediaKind = loweredExt === "mka" ? "audio" : "video";
    return { kind, container, sniffed: true, isHlsManifest: false };
  }
  if (matchesSignature(prefix, OGG_SIGNATURE)) {
    // "OggS" says nothing about what is inside: Ogg carries Theora video and
    // Ogg is also the container for Ogg Opus and Ogg FLAC. Reporting
    // `ogg-audio` here would be a guess, and `isAudioOnlyContainer` would act
    // on it by sending a Theora video into Music Mode. The container is known;
    // the kind comes from the extension and is otherwise left unknown.
    return { kind: extensionKind, container: "ogg", sniffed: true, isHlsManifest: false };
  }
  if (matchesSignature(prefix, RIFF_SIGNATURE)) {
    const form = readAscii(prefix, 8, 4);
    if (form === "WAVE") {
      return { kind: "audio", container: "wav", sniffed: true, isHlsManifest: false };
    }
    if (form === "AVI ") {
      return { kind: "video", container: "avi", sniffed: true, isHlsManifest: false };
    }
    return {
      kind: extensionKind,
      container: extensionContainer,
      sniffed: false,
      isHlsManifest: false,
    };
  }
  if (matchesSignature(prefix, ASF_SIGNATURE)) {
    const kind: MediaKind = loweredExt === "wma" ? "audio" : "video";
    return { kind, container: "asf", sniffed: true, isHlsManifest: false };
  }
  if (matchesSignature(prefix, FLAC_SIGNATURE)) {
    return { kind: "audio", container: "flac", sniffed: true, isHlsManifest: false };
  }
  if (matchesSignature(prefix, ID3_SIGNATURE)) {
    return { kind: "audio", container: "mp3", sniffed: true, isHlsManifest: false };
  }
  // MPEG-TS is detected by its sync byte pattern, which is repeated at a fixed
  // interval rather than being a magic prefix at offset 0.
  if (looksLikeMpegTs(prefix)) {
    return { kind: "video", container: "mpeg-ts", sniffed: true, isHlsManifest: false };
  }

  return {
    kind: extensionKind,
    container: extensionContainer,
    sniffed: false,
    isHlsManifest: false,
  };
}

// --- Signatures ------------------------------------------------------------

const MATROSKA_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];
const OGG_SIGNATURE = [0x4f, 0x67, 0x67, 0x53];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const ASF_SIGNATURE = [
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
];
const FLAC_SIGNATURE = [0x66, 0x4c, 0x61, 0x43];
const ID3_SIGNATURE = [0x49, 0x44, 0x33];

function matchesSignature(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.byteLength < signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string | undefined {
  if (bytes.byteLength < offset + length) return undefined;
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i] as number);
  }
  return out;
}

/**
 * ISO base media files (MP4/MOV/M4A) start with a `ftyp` box at offset 4.
 * The brand at offset 8 distinguishes QuickTime from ISO media.
 */
function readIsoBrand(bytes: Uint8Array): string | undefined {
  if (readAscii(bytes, 4, 4) !== "ftyp") return undefined;
  return readAscii(bytes, 8, 4);
}

/**
 * EBML files are Matroska *or* WebM; the signature is identical. The DocType
 * element (`0x4282`) appears within the first ~40 bytes of a real file, so a
 * scan of the head distinguishes them. Getting this wrong only affects the
 * container label — both are treated the same by the planner — so a miss falls
 * back to "matroska" rather than failing.
 */
function looksLikeWebm(prefix: Uint8Array): boolean {
  const limit = Math.min(prefix.byteLength - 4, 64);
  for (let i = 0; i < limit; i++) {
    if (prefix[i] !== 0x42 || prefix[i + 1] !== 0x82) continue;
    // DocType is `0x4282`, followed by its size as an EBML variable-length
    // integer, followed by the string. The size is a single byte in every real
    // WebM header (`0x84` = "4 bytes"), but it is a vint by definition and a
    // fixed `i + 4` misreads the string by one byte on the common encoding.
    const size = readVint(prefix, i + 2);
    if (!size) continue;
    const dataStart = i + 2 + size.length;
    const docType = readAscii(prefix, dataStart, Math.min(size.value, 8));
    if (docType !== undefined && docType.startsWith("webm")) return true;
  }
  return false;
}

/**
 * Read an EBML variable-length integer.
 *
 * The number of leading zero bits in the first byte gives the total length;
 * the remaining bits of that byte plus the following bytes give the value.
 * Used only for the DocType header, so the value is capped rather than
 * accumulated into a float.
 */
function readVint(
  bytes: Uint8Array,
  offset: number,
): { value: number; length: number } | undefined {
  const first = bytes[offset];
  if (first === undefined || first === 0) return undefined;

  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.byteLength) return undefined;

  let value = first & (mask - 1);
  for (let i = 1; i < length; i += 1) {
    value = Math.min(value * 256 + (bytes[offset + i] ?? 0), 0xffff);
  }
  return { value, length };
}

/**
 * MPEG-TS: 0x47 sync bytes at 188-byte intervals. Checking three of them makes
 * a false positive on arbitrary binary data vanishingly unlikely.
 */
function looksLikeMpegTs(bytes: Uint8Array): boolean {
  const PACKET_SIZE = 188;
  if (bytes.byteLength < PACKET_SIZE * 2 + 1) return false;
  if (bytes[0] !== 0x47) return false;
  if (bytes[PACKET_SIZE] !== 0x47) return false;
  if (bytes[PACKET_SIZE * 2] !== 0x47) return false;
  return true;
}

function utf8BomOffset(prefix: Uint8Array): number {
  return prefix.byteLength >= 3 &&
    prefix[0] === 0xef &&
    prefix[1] === 0xbb &&
    prefix[2] === 0xbf
    ? 3
    : 0;
}

function readAsciiHead(prefix: Uint8Array, maxBytes: number): string | undefined {
  const start = utf8BomOffset(prefix);
  const available = prefix.byteLength - start;
  if (available <= 0) return undefined;
  return readAscii(prefix, start, Math.min(available, maxBytes));
}

function looksLikeHlsManifest(prefix: Uint8Array): boolean {
  const head = readAsciiHead(prefix, 512);
  return head !== undefined && head.trimStart().startsWith("#EXTM3U") && head.includes("#EXT-X-");
}

function looksLikeM3uPlaylist(prefix: Uint8Array): boolean {
  const head = readAsciiHead(prefix, 512);
  if (head === undefined) return false;
  const trimmed = head.trimStart();
  return trimmed.startsWith("#EXTM3U") || trimmed.startsWith("#EXTINF");
}

function looksLikeDashManifest(prefix: Uint8Array): boolean {
  const head = readAsciiHead(prefix, 1024);
  if (head === undefined) return false;
  const trimmed = head.trimStart();
  // Skip an XML declaration and any comments/whitespace before the root element.
  const withoutDeclaration = trimmed.replace(/^<\?xml[^>]*\?>/, "").trimStart();
  return withoutDeclaration.startsWith("<MPD") || withoutDeclaration.includes("<MPD ");
}

function looksLikeWebVtt(prefix: Uint8Array): boolean {
  const head = readAsciiHead(prefix, 32);
  if (head === undefined) return false;
  return head.trimStart().startsWith("WEBVTT");
}

/** Exposed for the parser tests, and for callers that only hold a prefix. */
export { looksLikeWebm };

// --- Codec classification --------------------------------------------------

const CODEC_ALIASES = new Map<string, CodecId>([
  ["h264", "h264"],
  ["avc", "h264"],
  ["avc1", "h264"],
  ["x264", "h264"],
  ["hevc", "hevc"],
  ["h265", "hevc"],
  ["hvc1", "hevc"],
  ["hev1", "hevc"],
  ["x265", "hevc"],
  ["av1", "av1"],
  ["av01", "av1"],
  ["vp8", "vp8"],
  ["vp9", "vp9"],
  ["vp09", "vp9"],
  ["mpeg4", "mpeg4"],
  ["msmpeg4v3", "mpeg4"],
  ["divx", "mpeg4"],
  ["xvid", "mpeg4"],
  ["mpeg2video", "mpeg2video"],
  ["mpeg1video", "mpeg2video"],
  ["theora", "theora"],
  ["wmv", "wmv"],
  ["wmv1", "wmv"],
  ["wmv2", "wmv"],
  ["wmv3", "wmv"],
  ["vc1", "wmv"],
  ["aac", "aac"],
  ["mp4a", "aac"],
  ["aac_latm", "aac"],
  ["mp3", "mp3"],
  ["mp3float", "mp3"],
  ["opus", "opus"],
  ["vorbis", "vorbis"],
  ["flac", "flac"],
  ["alac", "alac"],
  ["pcm_s16le", "pcm"],
  ["pcm_s24le", "pcm"],
  ["pcm_s32le", "pcm"],
  ["pcm_f32le", "pcm"],
  ["pcm_u8", "pcm"],
  ["pcm_bluray", "pcm"],
  ["ac3", "ac3"],
  ["eac3", "eac3"],
  ["dts", "dts"],
  ["truehd", "truehd"],
  ["mlp", "truehd"],
  ["wma", "wma"],
  ["wmav1", "wma"],
  ["wmav2", "wma"],
  ["wmapro", "wma"],
  ["wmalossless", "wma"],
]);

export function normaliseCodecId(raw: string | undefined): CodecId {
  if (!raw) return "unknown";
  const key = raw.toLowerCase().trim();
  return CODEC_ALIASES.get(key) ?? "unknown";
}

/** Video codecs, in the order the brief lists them. */
export const VIDEO_CODECS: readonly CodecId[] = [
  "h264",
  "vp9",
  "av1",
  "hevc",
  "vp8",
  "mpeg4",
  "mpeg2video",
  "theora",
  "wmv",
];

/** Audio codecs, in the order the brief lists them. */
export const AUDIO_CODECS: readonly CodecId[] = [
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
  "pcm",
  "alac",
  "ac3",
  "eac3",
  "dts",
  "truehd",
  "wma",
];

export function isVideoCodec(codec: CodecId): boolean {
  return VIDEO_CODECS.includes(codec);
}

export function isAudioCodec(codec: CodecId): boolean {
  return AUDIO_CODECS.includes(codec);
}

/**
 * Containers a Chromium- or WebKit-based WebView will typically open directly.
 *
 * AVI, FLV and MPEG-PS are absent on purpose: browsers do not demux them, so
 * they always need remuxing rather than a doomed direct-play attempt.
 */
/**
 * Containers a browser can be handed directly, via `<video>`, `<audio>` or MSE.
 *
 * The audio-only containers belong here as much as MP4 does: `<audio>` plays
 * MP3, FLAC, WAV and Ogg Opus natively in every engine Luma targets. Omitting
 * them made the planner classify every MP3 as "a container browsers cannot
 * demux" and, with no desktop shell to remux in, refuse to play it.
 *
 * `ogg` is deliberately absent: it is the container for Ogg Theora video as
 * well as Ogg audio, and the audio forms have their own `ogg-audio` entry. It
 * stays remuxable so the Theora case goes down the fallback path.
 */
const BROWSER_FRIENDLY_CONTAINERS = new Set<ContainerFormat>([
  "mp4",
  "webm",
  "mov",
  "hls",
  "dash",
  "mp3",
  "flac",
  "wav",
  "aac",
  "ogg-audio",
]);

export function isBrowserFriendlyContainer(container: ContainerFormat): boolean {
  return BROWSER_FRIENDLY_CONTAINERS.has(container);
}

/**
 * Containers that ffmpeg can remux into a browser-friendly one without
 * re-encoding, which is the second tier of the playback strategy.
 *
 * Matroska and MPEG-TS are the important entries: the brief lists MKV and TS
 * as first-class formats, and in practice both hold H.264/AAC/Opus streams that
 * remux losslessly into MP4 or WebM.
 */
const REMUXABLE_CONTAINERS = new Set<ContainerFormat>([
  "matroska",
  "mpeg-ts",
  "mpeg-ps",
  "avi",
  "flv",
  "ogg",
]);

export function isRemuxableContainer(container: ContainerFormat): boolean {
  return REMUXABLE_CONTAINERS.has(container);
}

/** Containers that hold audio with no video stream possibility. */
const AUDIO_ONLY_CONTAINERS = new Set<ContainerFormat>(["mp3", "flac", "wav", "aac", "ogg-audio"]);

export function isAudioOnlyContainer(container: ContainerFormat): boolean {
  return AUDIO_ONLY_CONTAINERS.has(container);
}

/**
 * The remux target for a container, or `undefined` when remuxing cannot help.
 *
 * Opus and Vorbis audio cannot go into MP4 in every runtime, so a Matroska file
 * carrying them is remuxed to WebM instead — that is the whole reason this
 * function takes the audio codec as well as the container.
 */
export function remuxTarget(
  container: ContainerFormat,
  videoCodec: CodecId | undefined,
  audioCodec: CodecId | undefined,
): "mp4" | "webm" | undefined {
  if (!isRemuxableContainer(container)) return undefined;

  // No video: remux to whichever audio container matches the codec family.
  if (!videoCodec) {
    if (audioCodec === "opus" || audioCodec === "vorbis") return "webm";
    if (
      audioCodec === "mp3" ||
      audioCodec === "aac" ||
      audioCodec === "flac" ||
      audioCodec === "alac"
    ) {
      return "mp4";
    }
    return undefined;
  }

  // VP8/VP9/AV1 belong in WebM; H.264 and HEVC belong in MP4.
  if (videoCodec === "vp8" || videoCodec === "vp9" || videoCodec === "av1") {
    // WebM only permits Opus and Vorbis audio.
    if (audioCodec === undefined || audioCodec === "opus" || audioCodec === "vorbis") return "webm";
    return undefined;
  }

  if (videoCodec === "h264" || videoCodec === "hevc") {
    if (
      audioCodec === undefined ||
      audioCodec === "aac" ||
      audioCodec === "mp3" ||
      audioCodec === "ac3" ||
      audioCodec === "eac3" ||
      audioCodec === "alac" ||
      audioCodec === "flac"
    ) {
      return "mp4";
    }
    return undefined;
  }
  return undefined;
}
