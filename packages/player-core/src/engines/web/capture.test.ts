import { describe, expect, it } from "vitest";
import { CAPTURE_FAILURE_MESSAGES } from "../../engine";
import { captureElementFrame, isSecurityError } from "./capture";
import { HAVE_ENOUGH_DATA, type HTMLMediaElementLike } from "./element";
import {
  FakeCanvas,
  type FakeElementOptions,
  fakeAudioElement,
  fakeVideoElement,
  securityError,
} from "./fake-media-element";

/** A video element that has decoded its first frame, i.e. one that can be drawn. */
function readyVideo(options: FakeElementOptions = {}) {
  const element = fakeVideoElement(options);
  element.readyState = HAVE_ENOUGH_DATA;
  element.videoWidth = 640;
  element.videoHeight = 360;
  return element;
}

async function outcome(element: HTMLMediaElementLike, canvas = new FakeCanvas()) {
  const result = await captureElementFrame(element, () => canvas, "image/png");
  return { result, canvas };
}

describe("captureElementFrame", () => {
  it("returns the encoded frame", async () => {
    const canvas = new FakeCanvas();

    const result = await captureElementFrame(readyVideo(), () => canvas, "image/png");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.blob).toBeInstanceOf(Blob);
  });

  it("sizes the canvas to the video and draws the whole frame", async () => {
    const canvas = new FakeCanvas();

    await captureElementFrame(readyVideo(), () => canvas, "image/png");

    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    expect(canvas.draws).toEqual([[expect.anything(), 0, 0, 640, 360]]);
  });

  it("asks the canvas for the image type it was given", async () => {
    const canvas = new FakeCanvas();

    await captureElementFrame(readyVideo(), () => canvas, "image/webp");

    expect(canvas.requestedTypes).toEqual(["image/webp"]);
  });

  it("refuses before the first frame has decoded", async () => {
    const element = readyVideo();
    element.readyState = 1;

    const { result, canvas } = await outcome(element);

    expect(result).toEqual({ ok: false, reason: "not-ready" });
    expect(canvas.draws).toHaveLength(0);
  });

  it("prefers 'not-ready' over 'no-video' while a video is still 0x0", async () => {
    const element = readyVideo();
    element.readyState = 0;
    element.videoWidth = 0;
    element.videoHeight = 0;

    // Both conditions hold here, and the instruction to the user differs: "wait
    // a moment" against "this file has no video".
    expect((await outcome(element)).result).toEqual({ ok: false, reason: "not-ready" });
  });

  it("reports an audio source as having no video", async () => {
    const element = fakeAudioElement();
    element.readyState = HAVE_ENOUGH_DATA;

    // An audio element has no `videoWidth` member at all.
    expect((await outcome(element)).result).toEqual({ ok: false, reason: "no-video" });
  });

  it("reports a zero-sized video as having no video", async () => {
    const element = readyVideo();
    element.videoWidth = 0;
    element.videoHeight = 0;

    expect((await outcome(element)).result).toEqual({ ok: false, reason: "no-video" });
  });

  it("says so when the runtime cannot take screenshots at all", async () => {
    const result = await captureElementFrame(readyVideo(), undefined, "image/png");

    expect(result).toEqual({ ok: false, reason: "not-supported" });
  });

  it("treats a canvas factory that throws as unsupported, not as a taint", async () => {
    const result = await captureElementFrame(
      readyVideo(),
      () => {
        throw new Error("this runtime has no canvas");
      },
      "image/png",
    );

    expect(result).toEqual({ ok: false, reason: "not-supported" });
  });

  it("treats a missing 2d context as unsupported", async () => {
    const canvas = new FakeCanvas({ context: false });

    expect((await outcome(readyVideo(), canvas)).result).toEqual({
      ok: false,
      reason: "not-supported",
    });
  });

  it("classifies the canvas taint as cross-origin", async () => {
    const canvas = new FakeCanvas({ error: securityError() });

    expect((await outcome(readyVideo(), canvas)).result).toEqual({
      ok: false,
      reason: "cross-origin",
    });
  });

  it("does not blame the origin for an unrelated failure during encoding", async () => {
    const canvas = new FakeCanvas({ error: new Error("out of memory") });

    expect((await outcome(readyVideo(), canvas)).result).toEqual({
      ok: false,
      reason: "not-supported",
    });
  });

  it("does not blame the origin when the encoder produces nothing", async () => {
    const canvas = new FakeCanvas({ blob: null });

    // A canvas past the platform's size limit returns null rather than throwing.
    expect((await outcome(readyVideo(), canvas)).result).toEqual({
      ok: false,
      reason: "not-supported",
    });
  });

  it("has a message for every reason it can produce", () => {
    const reasons = ["cross-origin", "no-video", "not-supported", "not-ready"] as const;

    for (const reason of reasons) {
      expect(CAPTURE_FAILURE_MESSAGES[reason]).not.toBe("");
    }
  });
});

describe("isSecurityError", () => {
  it("recognises the DOM exception a tainted canvas throws", () => {
    expect(isSecurityError(securityError())).toBe(true);
  });

  it("recognises it by name, not by constructor", () => {
    // The value crosses a canvas boundary, and `DOMException` is not guaranteed
    // to be the same constructor in a worker, a WebView or a test double.
    expect(isSecurityError({ name: "SecurityError" })).toBe(true);
    expect(isSecurityError(Object.assign(new Error("x"), { name: "SecurityError" }))).toBe(true);
  });

  it("does not misread another DOM exception as a taint", () => {
    expect(isSecurityError(Object.assign(new Error("x"), { name: "InvalidStateError" }))).toBe(
      false,
    );
  });

  it("survives the values a catch block can actually receive", () => {
    expect(isSecurityError(undefined)).toBe(false);
    expect(isSecurityError(null)).toBe(false);
    expect(isSecurityError("SecurityError")).toBe(false);
    expect(isSecurityError(42)).toBe(false);
  });
});
