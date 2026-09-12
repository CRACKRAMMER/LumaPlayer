import { describe, expect, it } from "vitest";
import {
  MEDIA_ERROR_KINDS,
  MediaError,
  classifyMediaElementError,
  classifyNetworkError,
  isMediaError,
  isRetryable,
  toMediaError,
  unsupportedFormatError,
} from "./errors";

describe("MediaError", () => {
  it("carries a discriminated kind and a message", () => {
    const error = new MediaError("decode", "The media could not be decoded");

    expect(error.kind).toBe("decode");
    expect(error.message).toBe("The media could not be decoded");
    expect(error.name).toBe("MediaError");
    expect(error).toBeInstanceOf(Error);
  });

  it("derives retryability from the kind", () => {
    expect(new MediaError("network", "offline").retryable).toBe(true);
    expect(new MediaError("unsupported-format", "no codec").retryable).toBe(false);
  });

  it("lets an explicit retryable override the default", () => {
    expect(new MediaError("network", "offline", { retryable: false }).retryable).toBe(false);
    expect(new MediaError("decode", "failed", { retryable: true }).retryable).toBe(true);
  });

  it("keeps the underlying failure as the cause", () => {
    const cause = new TypeError("underlying");
    const error = new MediaError("unknown", "wrapped", { cause });

    expect(error.cause).toBe(cause);
  });

  it("never retries a cancelled operation, whatever the kind says", () => {
    const aborted = new MediaError("aborted", "cancelled", { retryable: true });

    expect(isRetryable(aborted)).toBe(false);
  });

  it("classifies format problems from both kinds that mean one", () => {
    expect(new MediaError("unsupported-format", "x").isFormatProblem).toBe(true);
    expect(new MediaError("decode", "x").isFormatProblem).toBe(true);
    expect(new MediaError("network", "x").isFormatProblem).toBe(false);
  });

  it("round-trips through JSON without losing the diagnostics", () => {
    const error = new MediaError("transcode", "ffmpeg failed", {
      exitCode: 1,
      stderr: "Invalid data found",
      source: "a1b2c3",
      details: { container: "matroska" },
    });
    const json = error.toJSON();

    expect(json).toMatchObject({
      kind: "transcode",
      retryable: false,
      exitCode: 1,
      stderr: "Invalid data found",
      source: "a1b2c3",
      details: { container: "matroska" },
    });
  });

  it("omits absent diagnostics rather than emitting nulls", () => {
    const json = new MediaError("unknown", "x").toJSON();

    expect(json).not.toHaveProperty("exitCode");
    expect(json).not.toHaveProperty("stderr");
    expect(json).not.toHaveProperty("source");
  });
});

describe("isRetryable", () => {
  it("refuses to retry anything that is not a MediaError", () => {
    // A bare throw is not evidence that trying again helps.
    expect(isRetryable(new Error("boom"))).toBe(false);
    expect(isRetryable("boom")).toBe(false);
    expect(isRetryable(undefined)).toBe(false);
  });

  it("retries only the transient kinds", () => {
    expect(isRetryable(new MediaError("network", "x"))).toBe(true);
    expect(isRetryable(new MediaError("stream-server", "x"))).toBe(true);
    expect(isRetryable(new MediaError("unsupported-format", "x"))).toBe(false);
    expect(isRetryable(new MediaError("file-not-found", "x"))).toBe(false);
    expect(isRetryable(new MediaError("decode", "x"))).toBe(false);
  });

  it("has a default for every kind in the taxonomy", () => {
    // A kind with no entry would make `DEFAULT_RETRYABLE[kind]` undefined and
    // silently make the error permanently non-retryable.
    for (const kind of MEDIA_ERROR_KINDS) {
      expect(typeof new MediaError(kind, "x").retryable).toBe("boolean");
    }
  });
});

describe("toMediaError", () => {
  it("passes an existing MediaError through unchanged", () => {
    const original = new MediaError("decode", "original");
    expect(toMediaError(original)).toBe(original);
  });

  it("wraps a plain Error and keeps its message", () => {
    const wrapped = toMediaError(new Error("boom"), "metadata");

    expect(wrapped.kind).toBe("metadata");
    expect(wrapped.message).toBe("boom");
  });

  it("recognises an abort by name, whatever kind was requested", () => {
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";

    expect(toMediaError(abort, "network").kind).toBe("aborted");
  });

  it("wraps a non-Error throw without stringifying it into the message", () => {
    // `String({})` gives "[object Object]", which is worse than a generic line.
    const wrapped = toMediaError({ weird: true }, "unknown", "An unexpected media error occurred");

    expect(wrapped.message).toBe("An unexpected media error occurred");
    expect(wrapped.kind).toBe("unknown");
  });

  it("recognises a MediaError from another realm by instance check", () => {
    expect(isMediaError(new MediaError("unknown", "x"))).toBe(true);
    expect(isMediaError({ kind: "unknown", message: "x" })).toBe(false);
  });
});

describe("classifyMediaElementError", () => {
  it("maps each HTMLMediaElement code onto the taxonomy", () => {
    expect(classifyMediaElementError({ code: 1 }).kind).toBe("aborted");
    expect(classifyMediaElementError({ code: 2 }).kind).toBe("network");
    expect(classifyMediaElementError({ code: 3 }).kind).toBe("decode");
    expect(classifyMediaElementError({ code: 4 }).kind).toBe("unsupported-format");
  });

  it("makes an unsupported source permanent", () => {
    // The desktop fallback flow exists precisely to catch this, so retrying the
    // same element would just fail identically.
    expect(classifyMediaElementError({ code: 4 }).retryable).toBe(false);
  });

  it("carries the element's own message through as a detail", () => {
    const error = classifyMediaElementError({ code: 3, message: "PIPELINE_ERROR_DECODE" });

    expect(error.details).toEqual({ message: "PIPELINE_ERROR_DECODE" });
  });

  it("falls back to unknown for no error and for an unrecognised code", () => {
    expect(classifyMediaElementError(null).kind).toBe("unknown");
    expect(classifyMediaElementError(undefined).kind).toBe("unknown");
    expect(classifyMediaElementError({ code: 99 }).kind).toBe("unknown");
  });

  it("preserves the source it was given", () => {
    expect(classifyMediaElementError({ code: 2 }, "abc123").source).toBe("abc123");
  });
});

describe("classifyNetworkError", () => {
  it("reads a CORS failure as a transport problem", () => {
    // fetch reports CORS as a bare TypeError, indistinguishable from an
    // unreachable host — and the same thing from the user's point of view.
    const error = classifyNetworkError(new TypeError("Failed to fetch"));

    expect(error.kind).toBe("network");
    expect(error.details).toEqual({ reason: "transport" });
  });

  it("recognises an abort before a transport failure", () => {
    const error = classifyNetworkError(new DOMException("aborted", "AbortError"));

    expect(error.kind).toBe("aborted");
  });

  it("defaults to network for anything else on this path", () => {
    expect(classifyNetworkError(new Error("socket hang up")).kind).toBe("network");
  });

  it("passes an existing MediaError through", () => {
    const original = new MediaError("permission", "denied");
    expect(classifyNetworkError(original)).toBe(original);
  });

  it("keeps the underlying error as the cause", () => {
    const cause = new Error("boom");
    expect(classifyNetworkError(cause).cause).toBe(cause);
  });
});

describe("unsupportedFormatError", () => {
  it("is permanent by construction", () => {
    const error = unsupportedFormatError("This format is not supported by your browser");

    expect(error.kind).toBe("unsupported-format");
    expect(error.retryable).toBe(false);
    expect(error.message).toBe("This format is not supported by your browser");
  });
});
