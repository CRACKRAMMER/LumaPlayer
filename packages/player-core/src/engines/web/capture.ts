/**
 * Frame capture: draw the current frame to a canvas and encode it.
 *
 * ## Why the failure reason is a value rather than a boolean
 *
 * The brief (§ 截图) requires that a screenshot which cannot be taken says why.
 * A bare `undefined` satisfies nobody: the user clicked a button, a file
 * appeared, and it is black — or worse, nothing appeared and nothing was said.
 * So every path returns a `CaptureFailureReason`, and the engine turns it into
 * the sentence the UI shows.
 *
 * ## Why the taint is caught rather than predicted
 *
 * The obvious implementation checks `element.crossOrigin` and refuses early.
 * That is wrong twice: it refuses captures that would have worked (a same-origin
 * source, or a cross-origin one that sends `Access-Control-Allow-Origin` while
 * the attribute is unset), and it still misses the real failure — a `Blob` URL
 * built from a cross-origin response, or a redirect that changes the origin.
 * The canvas reports the taint authoritatively by throwing `SecurityError` from
 * `toBlob`/`getImageData`, so that is what is classified, and a pre-check would
 * only add a way to be wrong.
 *
 * ## What is checked before drawing
 *
 * Readiness and the presence of video are checked first because neither is a
 * taint: a canvas capture of an audio element or of an element that has not
 * decoded its first frame is not a permission problem, and reporting it as one
 * would send the user looking for a CORS header that has nothing to do with it.
 */

import type { CaptureFailureReason } from "../../engine";
import {
  HAVE_CURRENT_DATA,
  type CanvasFactory,
  type HTMLCanvasElementLike,
  type HTMLMediaElementLike,
} from "./element";

/** What the engine asks the canvas to encode. PNG is lossless; WebP is smaller. */
export type CaptureImageType = "image/png" | "image/webp";

export type CaptureOutcome =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly reason: CaptureFailureReason };

/**
 * Capture the frame the element is showing right now.
 *
 * Never throws: every failure is a reason, because a screenshot failing is a
 * normal outcome (a cross-origin CDN, a preview builder running before the first
 * frame) rather than an error the caller should have to catch.
 */
export async function captureElementFrame(
  element: HTMLMediaElementLike,
  canvasFactory: CanvasFactory | undefined,
  imageType: CaptureImageType,
): Promise<CaptureOutcome> {
  // Before the first decoded frame there is literally nothing to draw. Checked
  // before the size test below, because until metadata arrives a video element
  // also reports a size of 0×0 — and "wait a moment" is a different instruction
  // to the user than "this file has no video".
  if (element.readyState < HAVE_CURRENT_DATA) return { ok: false, reason: "not-ready" };

  const width = element.videoWidth ?? 0;
  const height = element.videoHeight ?? 0;
  if (width <= 0 || height <= 0) return { ok: false, reason: "no-video" };

  if (!canvasFactory) return { ok: false, reason: "not-supported" };

  let canvas: HTMLCanvasElementLike;
  try {
    canvas = canvasFactory();
  } catch {
    // A runtime that cannot make a canvas at all cannot capture, whatever the
    // element contains. The factory is app-supplied, so its failure is not
    // something this module can characterise further.
    return { ok: false, reason: "not-supported" };
  }

  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) return { ok: false, reason: "not-supported" };

  try {
    context.drawImage(element, 0, 0, width, height);
    const blob = await encode(canvas, imageType);
    // A null blob means the encoder produced nothing — a canvas too large for
    // the platform's limit, most often. That is not a cross-origin problem and
    // must not be reported as one.
    return blob ? { ok: true, blob } : { ok: false, reason: "not-supported" };
  } catch (error) {
    return { ok: false, reason: isSecurityError(error) ? "cross-origin" : "not-supported" };
  }
}

/**
 * `toBlob` in promise form.
 *
 * It throws synchronously for a tainted canvas rather than reporting through the
 * callback, so the synchronous throw is converted into a rejection here and the
 * single `catch` above classifies both paths.
 */
function encode(canvas: HTMLCanvasElementLike, imageType: CaptureImageType): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), imageType);
  });
}

/**
 * Whether a thrown value is the canvas taint error.
 *
 * Checked by name rather than with `instanceof DOMException`: the value crosses
 * from a canvas into this module, and `DOMException` is not guaranteed to be the
 * same constructor in a test double, a worker or an older WebView. The name is
 * what the specification fixes.
 */
export function isSecurityError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { name?: unknown }).name === "SecurityError";
}
