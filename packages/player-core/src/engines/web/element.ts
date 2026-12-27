/**
 * The slice of `HTMLMediaElement` the web engine actually uses.
 *
 * ## Why a structural interface rather than the DOM type
 *
 * The vitest `core` project runs in a `node` environment with no DOM, and the
 * engine has to be testable there — with a plain object, not with jsdom. So the
 * engine depends on this interface, and the app passes a real `<video>` or
 * `<audio>` element it owns. Nothing here is a shape the DOM does not have: the
 * element type is a *supertype* of `HTMLMediaElement`, so a real element is
 * assignable to it (asserted in `index.test.ts`, which is the only place that
 * would catch the two drifting apart).
 *
 * The alternative — typing the engine against `HTMLMediaElement` and testing
 * with a `Partial<>` cast — would make every test lie about what it exercises,
 * which is the failure mode the brief warns about when it says the player logic
 * must be testable without a browser.
 *
 * ## What is deliberately not here
 *
 * No `preload`, no `controls`, no `srcObject`, no `captureStream`. An engine
 * that wants those sets them when it builds its element. Listing a member here
 * means every element passed in must have it, which is exactly the constraint
 * the interface is meant to avoid.
 */

import type { BufferedRange } from "../../events";
import { unsupportedOperation } from "../support";

/** `TimeRanges`, structurally. Real elements expose exactly these three members. */
export interface TimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

/** `MediaError` as the element reports it: a numeric code and little else. */
export interface MediaErrorLike {
  readonly code?: number;
  readonly message?: string;
}

/**
 * A `TextTrack`, reduced to what a snapshot needs.
 *
 * `mode` is the one mutable member: selecting a subtitle track in the browser is
 * a mode change rather than a command, so the engine writes it. Everything else
 * is read once and copied out — holding a live `TextTrack` in engine state would
 * keep a media element alive after `destroy()`.
 */
export interface TextTrackLike {
  readonly id?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly language?: string;
  mode: string;
}

/** An `AudioTrack` (Safari and Firefox expose the list; Chromium does not). */
export interface AudioTrackLike {
  readonly id?: string;
  readonly label?: string;
  readonly language?: string;
  enabled: boolean;
}

/** `TextTrackList`/`AudioTrackList`, structurally. */
export interface TrackListLike<T> {
  readonly length: number;
  readonly [index: number]: T | undefined;
}

/**
 * The listener a media element accepts here.
 *
 * Parameter-free on purpose: nothing in the engine reads the event object. Every
 * value it needs — the position, the error, the buffer — comes from the element
 * itself, which is also what keeps the handler working when an event is
 * dispatched by a test double with no `Event` at all.
 */
export type MediaElementListener = () => void;

/** Which element to build when the caller does not supply one. */
export type MediaElementKind = "audio" | "video";

/**
 * `readyState` thresholds, named.
 *
 * `HAVE_CURRENT_DATA` is the one the engine reasons about: below it there is no
 * frame to draw and no position to report, so `captureFrame` must not pretend a
 * screenshot is possible.
 */
export const HAVE_NOTHING = 0;
export const HAVE_METADATA = 1;
export const HAVE_CURRENT_DATA = 2;
export const HAVE_FUTURE_DATA = 3;
export const HAVE_ENOUGH_DATA = 4;

export interface HTMLMediaElementLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  /**
   * Intrinsic video size, in device pixels.
   *
   * Optional because they live on `HTMLVideoElement`, not on
   * `HTMLMediaElement`: an `<audio>` element has neither member at all, and
   * requiring them here would make every audio element — and the Music Mode the
   * brief asks for — unassignable to this interface. Their absence is exactly
   * what `captureFrame` reports as `no-video`.
   */
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  readonly error: MediaErrorLike | null;
  readonly buffered: TimeRangesLike;
  readonly seekable: TimeRangesLike;

  /** Present on every real element; optional so a double need not fake it. */
  readonly textTracks?: TrackListLike<TextTrackLike>;
  readonly audioTracks?: TrackListLike<AudioTrackLike>;

  /**
   * Set by the application, never by the engine.
   *
   * Forcing `anonymous` would make screenshots of cross-origin media work, and
   * would simultaneously break every source that needs credentials — a
   * signed-URL CDN or a private stream. That trade is the application's to make,
   * so the engine leaves it alone and explains the consequence through
   * `describeCaptureFailure()` when a capture comes back empty.
   */
  crossOrigin?: string | null;

  play(): Promise<void>;
  pause(): void;
  load(): void;
  canPlayType(type: string): string;
  removeAttribute(name: string): void;

  addEventListener(type: string, listener: MediaElementListener): void;
  removeEventListener(type: string, listener: MediaElementListener): void;

  /** Video elements only; absent on `<audio>`, which is what PiP support tests. */
  requestPictureInPicture?(): Promise<unknown>;
  /** On `Element` in the DOM; listed here so the engine reaches for one object. */
  requestFullscreen?(): Promise<void>;
  /** Video elements only. Present but `true` means the browser refuses PiP. */
  readonly disablePictureInPicture?: boolean;

  /** Video elements only: the document-level exit is not always on `Element`. */
  exitPictureInPicture?(): Promise<void>;
}

/** The DOM element that backs a canvas capture. */
export interface CanvasContext2DLike {
  /**
   * `image: unknown` rather than `CanvasImageSource`, because naming that type
   * would require the element to be a real DOM node at compile time and the
   * tests to cast. The engine passes the element and nothing else.
   */
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
}

export interface HTMLCanvasElementLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): CanvasContext2DLike | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
}

export type CanvasFactory = () => HTMLCanvasElementLike;

/**
 * The document, or `undefined` where there is none.
 *
 * `typeof document` is the only safe probe: reading the identifier in Node
 * throws a `ReferenceError` rather than yielding `undefined`, so a bare
 * `document === undefined` check would be the very failure it is guarding
 * against.
 */
export function documentOrUndefined(): Document | undefined {
  return typeof document === "undefined" ? undefined : document;
}

/**
 * Build an element through the platform, or throw where there is no platform.
 *
 * A `MediaError` like everything else this package rejects with, so a caller has
 * exactly one error type to handle — including for the case that is a wiring
 * mistake rather than a playback failure (an engine built in a runtime with no
 * DOM, with neither an element nor a factory supplied). There is nothing to
 * retry: the same call in the same runtime will fail the same way.
 */
export function createPlatformElement(kind: MediaElementKind): HTMLMediaElementLike {
  const doc = documentOrUndefined();
  if (!doc) {
    throw unsupportedOperation(
      "The web playback engine needs a media element: pass one in, or provide a createElement factory.",
      { runtime: "no-document" },
    );
  }
  return kind === "audio" ? doc.createElement("audio") : doc.createElement("video");
}

export function createPlatformCanvas(): HTMLCanvasElementLike {
  const doc = documentOrUndefined();
  if (!doc) {
    throw unsupportedOperation("A screenshot needs a document to draw in.", {
      runtime: "no-document",
    });
  }
  return doc.createElement("canvas");
}

/**
 * Snapshot a track list into plain objects.
 *
 * A `TextTrackList` is live: it mutates as the manifest loads and its entries
 * keep the element alive. `probeFromBrowser` only needs the descriptive fields,
 * so they are copied out immediately and the list is never retained.
 */
export function snapshotTracks<T extends { readonly id?: string }>(
  list: TrackListLike<T> | undefined,
): readonly T[] {
  if (!list) return [];
  const out: T[] = [];
  for (let index = 0; index < list.length; index += 1) {
    const track = list[index];
    if (track !== undefined) out.push(track);
  }
  return out;
}

/**
 * Read a `TimeRanges` into plain spans.
 *
 * Values are filtered rather than trusted: a live stream reports `Infinity` for
 * the end of the last range and an element with no data can report a zero-length
 * or backwards range, and a `NaN` end reaching the timeline draws a bar of width
 * `NaN` that never recovers.
 */
export function bufferedRanges(ranges: TimeRangesLike | undefined): readonly BufferedRange[] {
  if (!ranges || ranges.length <= 0) return [];
  const out: BufferedRange[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    let rawStart: number;
    let rawEnd: number;
    try {
      rawStart = ranges.start(index);
      rawEnd = ranges.end(index);
    } catch {
      break;
    }
    const start = safeRangeValue(rawStart);
    const end = safeRangeValue(rawEnd);
    if (start === undefined || end === undefined || end <= start) continue;
    out.push({ start, end });
  }
  return out;
}

function safeRangeValue(value: number): number | undefined {
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Whether a time falls inside any of the ranges.
 *
 * Used to decide if a seek is possible on a stream with no known end: a plain
 * live stream has nothing seekable, but a live stream with a DVR window does,
 * and refusing to seek in that window would break a feature the browser supports
 * perfectly well.
 */
export function rangesContain(ranges: TimeRangesLike | undefined, time: number): boolean {
  if (!ranges || !Number.isFinite(time)) return false;
  for (let index = 0; index < ranges.length; index += 1) {
    let start: number;
    let end: number;
    try {
      start = ranges.start(index);
      end = ranges.end(index);
    } catch {
      break;
    }
    if (Number.isFinite(start) && Number.isFinite(end) && time >= start && time <= end) return true;
  }
  return false;
}

/**
 * Whether the element claims it can play one of these MIME types itself.
 *
 * `""` is the only reliable "no": browsers return `"maybe"` for containers they
 * have never heard of, so treating anything non-empty as a yes is what the
 * native-HLS fallback needs — it is also what hls.js's own documented fallback
 * does, and the two agree on purpose.
 */
export function canPlayNatively(
  element: HTMLMediaElementLike,
  mimeTypes: readonly string[],
): boolean {
  return mimeTypes.some((type) => element.canPlayType(type) !== "");
}
