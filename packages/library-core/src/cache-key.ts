/**
 * Cache-key policy.
 *
 * Every cached artefact — a thumbnail, a preview sprite sheet, a waveform, a
 * probe result, a remuxed file — is addressed by a key from this module. Two
 * properties matter, and both are easy to get wrong in a way nobody notices
 * until a user reports that the app shows the wrong picture.
 *
 * ## 1. The media id alone is not enough
 *
 * `mediaIdentity` is derived from the source's *location* (`file:<digest of the
 * path>`), deliberately, so that resume and history survive a re-probe. That
 * makes it stable across a re-scan — and also stable across an *edit*. A user
 * who replaces `lecture.mp4` with a corrected render keeps the same media id, so
 * a thumbnail keyed only by it would keep showing a frame of the old file
 * forever. Every key therefore folds in the **fingerprint**: size and
 * modification time, the same pair the scan uses to decide a file changed.
 * `libraryRefreshed` is the exception, and has no key at all.
 *
 * ## 2. Keys are safe to use as filenames
 *
 * The desktop writes these into a cache directory, so the key must not contain
 * `/`, `\`, `:`, or a leading dot, and must not be able to escape the directory
 * on any platform. It must also not *contain* the user's data: a URL's query
 * string regularly carries a signed token, and a key that embedded it would put
 * an access token into a filename, where it ends up in backups, sync clients and
 * any diagnostic that lists a directory. So keys are `<category>-<hex digest>`:
 * the digest is over the variant *and* the identity, and neither the path nor the
 * URL is recoverable from it.
 */

import { contentId } from "@luma/shared";
import { type MediaSource, resolveTarget } from "@luma/media-core";
import type { CacheCategory } from "./cache/accounting";
import type { CodecId, ContainerFormat } from "@luma/media-core";

/**
 * The parts of a source that change when the bytes change.
 *
 * Both are optional because a URL has neither and a scan may not have reported
 * them yet; an absent fingerprint degrades the key to identity-only, which is
 * correct for a remote resource (its content is not ours to fingerprint) and
 * merely less precise for a local file whose scan could not stat it.
 */
export interface CacheFingerprint {
  readonly size?: number;
  readonly modifiedAt?: number;
}

/** Read the fingerprint a source already carries. */
export function sourceFingerprint(source: MediaSource): CacheFingerprint {
  const resolved = resolveTarget(source);
  return {
    ...(resolved.size === undefined ? {} : { size: resolved.size }),
    ...(resolved.modifiedAt === undefined ? {} : { modifiedAt: resolved.modifiedAt }),
  };
}

/** Default quantisation for a time-addressed artefact, in seconds. */
export const DEFAULT_THUMBNAIL_STEP_SECONDS = 1;

export interface ThumbnailKeyOptions {
  readonly atSeconds: number;
  readonly width: number;
  readonly height?: number;
  /** Quantisation of `atSeconds`. Defaults to one second. */
  readonly stepSeconds?: number;
  /**
   * Extra discriminator for anything that changes the pixels without changing
   * the time — a tone-mapping mode for HDR, a rotation applied at generation.
   */
  readonly variant?: string;
  readonly fingerprint?: CacheFingerprint;
}

/**
 * A still frame at a time offset.
 *
 * `atSeconds` is quantised because a scrub supplies a raw float: without it,
 * dragging the timeline generates a distinct key per animation frame, and the
 * cache fills with 200 nearly identical thumbnails of one moment.
 */
export function thumbnailKey(mediaId: string, options: ThumbnailKeyOptions): string {
  const step = positiveOr(options.stepSeconds, DEFAULT_THUMBNAIL_STEP_SECONDS);
  const quantised = Math.max(0, Math.round(finiteOr(options.atSeconds, 0) / step) * step);

  return buildKey("thumbnail", mediaId, options.fingerprint, {
    at: round(quantised),
    width: integer(options.width),
    ...(options.height === undefined ? {} : { height: integer(options.height) }),
    ...(options.variant === undefined ? {} : { variant: options.variant }),
  });
}

export interface TimelinePreviewKeyOptions {
  /** Seconds between sampled frames in the sheet. */
  readonly intervalSeconds: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  /** Tiles per row. Part of the key because it changes the sheet's layout. */
  readonly columns: number;
  readonly fingerprint?: CacheFingerprint;
}

/** A preview sprite sheet (the contact sheet the timeline hover shows). */
export function timelinePreviewKey(mediaId: string, options: TimelinePreviewKeyOptions): string {
  return buildKey("timeline-preview", mediaId, options.fingerprint, {
    interval: round(positiveOr(options.intervalSeconds, 10)),
    tileWidth: integer(options.tileWidth),
    tileHeight: integer(options.tileHeight),
    columns: integer(options.columns),
  });
}

export interface WaveformKeyOptions {
  /** Number of peak buckets. A different bucket count is a different file. */
  readonly buckets: number;
  readonly channels?: number;
  readonly fingerprint?: CacheFingerprint;
}

export function waveformKey(mediaId: string, options: WaveformKeyOptions): string {
  return buildKey("waveform", mediaId, options.fingerprint, {
    buckets: integer(options.buckets),
    channels: integer(options.channels ?? 1),
  });
}

export interface MetadataKeyOptions {
  readonly fingerprint?: CacheFingerprint;
  /** Probe version, so a normaliser change invalidates what it produced. */
  readonly probeVersion?: number;
}

/** A cached probe result. Expensive to regenerate, tiny to store. */
export function metadataKey(mediaId: string, options: MetadataKeyOptions = {}): string {
  return buildKey("metadata", mediaId, options.fingerprint, {
    ...(options.probeVersion === undefined ? {} : { probeVersion: integer(options.probeVersion) }),
  });
}

export interface RemuxKeyOptions {
  readonly container: ContainerFormat | "mp4" | "webm";
  readonly videoCodecId?: CodecId;
  readonly audioCodecId?: CodecId;
  /** A partial remux is a different artefact from a whole-file one. */
  readonly startSeconds?: number;
  readonly durationSeconds?: number;
  readonly fingerprint?: CacheFingerprint;
}

/**
 * A converted file kept so a second play needs no conversion.
 *
 * The codecs and the target container are part of the key because a capability
 * change (a browser update that adds HEVC) changes what the planner asks for and
 * must not be served a file produced for the old answer.
 */
export function remuxKey(mediaId: string, options: RemuxKeyOptions): string {
  return buildKey("remux-output", mediaId, options.fingerprint, {
    container: options.container,
    ...(options.videoCodecId === undefined ? {} : { video: options.videoCodecId }),
    ...(options.audioCodecId === undefined ? {} : { audio: options.audioCodecId }),
    ...(options.startSeconds === undefined
      ? {}
      : { start: round(finiteOr(options.startSeconds, 0)) }),
    ...(options.durationSeconds === undefined
      ? {}
      : { duration: round(finiteOr(options.durationSeconds, 0)) }),
  });
}

// --- Key shape -------------------------------------------------------------

/**
 * Built from `contentId`, which canonicalises object keys before hashing, so a
 * variant object assembled in a different order produces the same key. Two code
 * paths building the same artefact must not produce two cache entries.
 */
function buildKey(
  category: CacheCategory,
  mediaId: string,
  fingerprint: CacheFingerprint | undefined,
  variant: Readonly<Record<string, unknown>>,
): string {
  const digest = contentId({
    category,
    mediaId,
    variant,
    size: fingerprint?.size ?? null,
    modifiedAt: fingerprint?.modifiedAt ?? null,
  });
  return `${category}-${digest}`;
}

const KEY_PATTERN = /^(thumbnail|timeline-preview|waveform|metadata|remux-output)-([0-9a-f]{8})$/;

/** The category a key belongs to, without loading whatever it indexes. */
export function parseCacheKey(
  key: string,
): { category: CacheCategory; digest: string } | undefined {
  const match = KEY_PATTERN.exec(key);
  if (!match?.[1] || !match[2]) return undefined;
  return { category: match[1] as CacheCategory, digest: match[2] };
}

/**
 * Whether a name is one of ours.
 *
 * Used by the cleanup path before deleting from a cache directory: a directory
 * listing can contain something the user or another tool put there, and a
 * sweeper that deletes everything it finds is a data-loss bug waiting for a
 * misconfigured directory.
 */
export function isCacheKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

/** The file extension a category's artefacts carry, for the platform layer. */
export function cacheKeyExtension(category: CacheCategory): string {
  switch (category) {
    case "thumbnail":
    case "timeline-preview":
      return "webp";
    case "waveform":
      return "bin";
    case "metadata":
      return "json";
    case "remux-output":
      return "mp4";
  }
}

function integer(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** Two decimals: enough to keep 23.976 and 24 fps apart, short enough to hash. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}
