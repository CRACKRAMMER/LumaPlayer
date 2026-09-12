import { describe, expect, it, vi } from "vitest";

import {
  Emitter,
  RingBuffer,
  Signal,
  attempt,
  clamp,
  compareNatural,
  contentId,
  createCancellation,
  createDeferred,
  delay,
  extensionOf,
  formatBitrate,
  formatBytes,
  formatChannels,
  formatClock,
  formatDuration,
  formatFrameRate,
  formatSampleRate,
  formatTimeRange,
  isCancelledError,
  isOk,
  languageName,
  mapConcurrent,
  normaliseText,
  parseClock,
  redactPath,
  redactUrl,
  retry,
  snapToFrame,
  stableHash,
  stepFrames,
  titleFromFilename,
  truncate,
  waitFor,
  withTimeout,
  TimeoutError,
  err,
  ok,
} from "./index";

describe("result", () => {
  it("narrows on ok", () => {
    const success = ok(42);
    expect(isOk(success)).toBe(true);
    if (isOk(success)) expect(success.value).toBe(42);
  });

  it("captures thrown errors with attempt", () => {
    const failure = attempt(() => {
      throw new Error("nope");
    });
    expect(failure.ok).toBe(false);
    if (!failure.ok) expect(failure.error).toBeInstanceOf(Error);
  });

  it("constructs an explicit error", () => {
    const failure = err("bad");
    expect(failure.ok).toBe(false);
    if (!failure.ok) expect(failure.error).toBe("bad");
  });
});

describe("formatClock", () => {
  it("omits hours below an hour", () => {
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(0)).toBe("0:00");
  });

  it("includes hours at and above an hour, zero-padded for stable width", () => {
    expect(formatClock(3725)).toBe("01:02:05");
  });

  it("forces hours when asked, so layout does not shift", () => {
    expect(formatClock(65, { forceHours: true })).toBe("00:01:05");
  });

  it("handles a three-hour runtime without precision loss", () => {
    // 3h = 10800s. The brief calls this case out explicitly.
    expect(formatClock(10800)).toBe("03:00:00");
    expect(formatClock(10800.5)).toBe("03:00:00");
    // A hair under three hours must not round up into the wrong hour segment.
    expect(formatClock(10799.999)).toBe("02:59:59");
  });

  it("renders non-finite input as a placeholder rather than NaN", () => {
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe("--:--");
    expect(formatClock(Number.NaN)).toBe("--:--");
  });

  it("marks negative times", () => {
    expect(formatClock(-65)).toBe("-1:05");
  });

  it("appends milliseconds when requested", () => {
    expect(formatClock(65.25, { showMilliseconds: true })).toBe("1:05.250");
  });
});

describe("parseClock", () => {
  it("round-trips with formatClock", () => {
    for (const seconds of [0, 5, 65, 3725, 10800]) {
      expect(parseClock(formatClock(seconds))).toBe(seconds);
    }
  });

  it("rejects malformed input", () => {
    expect(parseClock("")).toBeNull();
    expect(parseClock("abc")).toBeNull();
    expect(parseClock("1:2:3:4")).toBeNull();
    expect(parseClock("::")).toBeNull();
  });

  it("accepts bare seconds", () => {
    expect(parseClock("90")).toBe(90);
  });
});

describe("formatDuration", () => {
  it("scales the unit to the value", () => {
    expect(formatDuration(45)).toBe("45 sec");
    expect(formatDuration(300)).toBe("5 min");
    expect(formatDuration(5400)).toBe("1 hr 30 min");
    expect(formatDuration(90000)).toBe("1 day 1 hr");
  });

  it("uses a placeholder for unknown durations", () => {
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatTimeRange", () => {
  it("keeps both sides the same width", () => {
    expect(formatTimeRange(2538, 6480)).toBe("00:42:18 / 01:48:00");
  });

  it("drops hours for short media", () => {
    expect(formatTimeRange(30, 120)).toBe("0:30 / 2:00");
  });
});

describe("frame arithmetic", () => {
  it("snaps to the nearest frame boundary", () => {
    expect(snapToFrame(1.017, 24)).toBeCloseTo(1.0, 5);
    expect(snapToFrame(1.03, 24)).toBeCloseTo(1.0416666, 5);
  });

  it("steps forward and backward by whole frames", () => {
    const start = snapToFrame(10, 24);
    const forward = stepFrames(start, 1, 24);
    const back = stepFrames(forward, -1, 24);
    expect(forward - start).toBeCloseTo(1 / 24, 9);
    expect(back).toBeCloseTo(start, 9);
  });

  it("falls back to a sane rate when the container reports nonsense", () => {
    const withZero = snapToFrame(1.5, 0);
    expect(Number.isFinite(withZero)).toBe(true);
    const withHuge = snapToFrame(1.5, 100000);
    expect(Number.isFinite(withHuge)).toBe(true);
  });

  it("does not drift over a long run of steps", () => {
    let time = snapToFrame(0, 23.976);
    for (let i = 0; i < 1000; i++) time = stepFrames(time, 1, 23.976);
    expect(time).toBeCloseTo(1000 / 23.976, 6);
  });
});

describe("clamp", () => {
  it("clamps and tolerates NaN", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(50, 0, 10)).toBe(10);
    expect(clamp(Number.NaN, 0, 10)).toBe(0);
  });
});

describe("text helpers", () => {
  it("derives a title from a filename", () => {
    expect(titleFromFilename("The.Matrix.1999.1080p.mkv")).toBe("The Matrix 1999 1080p");
    expect(titleFromFilename("/media/a/b/Song_Title.flac")).toBe("Song Title");
  });

  it("strips invisible formatting characters", () => {
    expect(normaliseText("Hello​World")).toBe("HelloWorld");
    // A zero-width joiner must survive: it is meaningful inside emoji sequences.
    expect(normaliseText("a‍b")).toBe("a‍b");
  });

  it("collapses whitespace", () => {
    expect(normaliseText("  a   b  ")).toBe("a b");
  });

  it("extracts extensions", () => {
    expect(extensionOf("movie.MKV")).toBe("mkv");
    expect(extensionOf("archive.tar.gz")).toBe("gz");
    expect(extensionOf("noextension")).toBe("");
    expect(extensionOf(".hidden")).toBe("");
  });

  it("truncates on word boundaries", () => {
    expect(truncate("the quick brown fox", 12)).toBe("the quick…");
    expect(truncate("short", 12)).toBe("short");
  });

  it("sorts names containing numbers naturally", () => {
    const names = ["Episode 10", "Episode 2", "Episode 1"];
    expect([...names].sort(compareNatural)).toEqual(["Episode 1", "Episode 2", "Episode 10"]);
  });
});

describe("display formatters", () => {
  it("formats byte counts", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12_400_000_000)).toBe("12 GB");
  });

  it("formats media attributes", () => {
    expect(formatBitrate(18_400_000)).toBe("18.4 Mbps");
    expect(formatChannels(6)).toBe("5.1");
    expect(formatChannels(2)).toBe("Stereo");
    expect(formatSampleRate(48_000)).toBe("48 kHz");
    expect(formatSampleRate(44_100)).toBe("44.1 kHz");
    expect(formatFrameRate(23.976)).toBe("23.976");
    expect(formatFrameRate(25)).toBe("25");
  });

  it("resolves language codes", () => {
    expect(languageName("ja")).toBe("Japanese");
    expect(languageName("zh-Hant")).toBe("Chinese (Traditional)");
    expect(languageName("xx")).toBe("XX");
    expect(languageName(undefined)).toBeUndefined();
  });
});

describe("emitter", () => {
  it("dispatches to listeners", () => {
    const emitter = new Emitter<{ ping: number }>();
    const seen: number[] = [];
    emitter.on("ping", (n) => seen.push(n));
    emitter.emit("ping", 1);
    emitter.emit("ping", 2);
    expect(seen).toEqual([1, 2]);
  });

  it("stops delivering after unsubscribe, including mid-dispatch", () => {
    const emitter = new Emitter<{ ping: number }>();
    const seen: string[] = [];

    // Registered first, so it runs first and unsubscribes the one behind it.
    let offSecond = () => {};
    emitter.on("ping", () => {
      seen.push("first");
      // Removing a listener that has not run yet must skip it for this dispatch.
      offSecond();
    });
    offSecond = emitter.on("ping", () => seen.push("second"));

    emitter.emit("ping", 1);
    expect(seen).toEqual(["first"]);

    // A later dispatch must not resurrect it either.
    emitter.emit("ping", 2);
    expect(seen).toEqual(["first", "first"]);
  });

  it("isolates a throwing listener from the rest", () => {
    const errors: unknown[] = [];
    const emitter = new Emitter<{ ping: number }>({
      onListenerError: (error) => errors.push(error),
    });
    const seen: string[] = [];
    emitter.on("ping", () => {
      throw new Error("boom");
    });
    emitter.on("ping", () => seen.push("after"));
    emitter.emit("ping", 1);

    expect(seen).toEqual(["after"]);
    expect(errors).toHaveLength(1);
  });

  it("fires once handlers exactly once", () => {
    const emitter = new Emitter<{ ping: number }>();
    const spy = vi.fn();
    emitter.once("ping", spy);
    emitter.emit("ping", 1);
    emitter.emit("ping", 2);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("coalesces rapid emissions into one dispatch with the latest payload", async () => {
    const emitter = new Emitter<{ tick: number }>();
    const spy = vi.fn();
    emitter.on("tick", spy);

    emitter.emitCoalesced("tick", 1);
    emitter.emitCoalesced("tick", 2);
    emitter.emitCoalesced("tick", 3);
    await Promise.resolve();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(3);
  });

  it("reports listener counts and clears them", () => {
    const emitter = new Emitter<{ ping: number }>();
    emitter.on("ping", () => {});
    expect(emitter.listenerCount("ping")).toBe(1);
    emitter.removeAllListeners();
    expect(emitter.listenerCount("ping")).toBe(0);
  });
});

describe("signal", () => {
  it("notifies subscribers and skips no-op writes", () => {
    const signal = new Signal(1);
    const spy = vi.fn();
    signal.subscribe(spy);
    signal.set(1);
    expect(spy).not.toHaveBeenCalled();
    signal.set(2);
    expect(spy).toHaveBeenCalledWith(2);
    expect(signal.value).toBe(2);
  });

  it("supports an immediate first delivery", () => {
    const signal = new Signal("a");
    const spy = vi.fn();
    signal.subscribe(spy, { immediate: true });
    expect(spy).toHaveBeenCalledWith("a");
  });
});

describe("ring buffer", () => {
  it("rejects an invalid capacity", () => {
    expect(() => new RingBuffer(0)).toThrow(RangeError);
  });

  it("retains the most recent samples once full", () => {
    const buffer = new RingBuffer(3);
    buffer.pushAll([1, 2, 3, 4, 5]);
    expect(buffer.length).toBe(3);
    expect(buffer.toArray()).toEqual(new Float32Array([3, 4, 5]));
    expect(buffer.last).toBe(5);
  });

  it("reads by age and out of range safely", () => {
    const buffer = new RingBuffer(4);
    buffer.pushAll([10, 20, 30]);
    expect(buffer.at(0)).toBe(10);
    expect(buffer.at(2)).toBe(30);
    expect(buffer.at(3)).toBeUndefined();
    expect(buffer.at(-1)).toBeUndefined();
  });

  it("computes max and mean", () => {
    const buffer = new RingBuffer(4);
    buffer.pushAll([2, 4, 6]);
    expect(buffer.max()).toBe(6);
    expect(buffer.mean()).toBe(4);
  });

  it("clears without reallocating", () => {
    const buffer = new RingBuffer(2);
    buffer.pushAll([1, 2]);
    buffer.clear();
    expect(buffer.length).toBe(0);
    expect(buffer.max()).toBeUndefined();
    buffer.push(9);
    expect(buffer.toArray()).toEqual(new Float32Array([9]));
  });
});

describe("async primitives", () => {
  it("resolves a deferred", async () => {
    const deferred = createDeferred<number>();
    deferred.resolve(7);
    await expect(deferred.promise).resolves.toBe(7);
  });

  it("rejects on timeout", async () => {
    const never = new Promise<void>(() => {});
    await expect(withTimeout(never, 5)).rejects.toBeInstanceOf(TimeoutError);
  });

  it("reports cancellation rather than timeout when cancelled first", async () => {
    const cancellation = createCancellation("user stopped");
    const never = new Promise<void>(() => {});
    const pending = withTimeout(never, 1000, cancellation);
    cancellation.cancel("user stopped");

    await expect(pending).rejects.toSatisfy(isCancelledError);
  });

  it("runs cancel hooks exactly once, even for a late cancel", () => {
    const cancellation = createCancellation();
    const spy = vi.fn();
    cancellation.onCancel(spy);
    cancellation.onCancel(spy);
    cancellation.cancel();
    cancellation.cancel();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(cancellation.cancelled).toBe(true);
  });

  it("runs a cancel hook registered after cancellation", () => {
    const cancellation = createCancellation();
    cancellation.cancel();
    const spy = vi.fn();
    cancellation.onCancel(spy);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("waits for a predicate to become true", async () => {
    let ready = false;
    setTimeout(() => {
      ready = true;
    }, 5);
    await expect(waitFor(() => ready, { timeoutMs: 500 })).resolves.toBe(true);
  });

  it("gives up when the deadline passes", async () => {
    await expect(waitFor(() => false, { timeoutMs: 20 })).resolves.toBe(false);
  });

  it("resolves delay to false when cancelled", async () => {
    const cancellation = createCancellation();
    const pending = delay(1000, cancellation);
    cancellation.cancel();
    await expect(pending).resolves.toBe(false);
  });

  it("retries transient failures and stops at the attempt cap", async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error("transient");
        },
        { attempts: 3, shouldRetry: () => true, baseDelayMs: 1 },
      ),
    ).rejects.toThrow("transient");
    expect(calls).toBe(3);
  });

  it("does not retry a permanent failure", async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error("unsupported codec");
        },
        {
          attempts: 5,
          baseDelayMs: 1,
          shouldRetry: (error) => !String(error).includes("unsupported"),
        },
      ),
    ).rejects.toThrow("unsupported codec");
    expect(calls).toBe(1);
  });

  it("maps concurrently while preserving order", async () => {
    const results = await mapConcurrent([5, 1, 3], 2, async (n) => {
      await delay(n);
      return n * 2;
    });
    expect(results).toEqual([10, 2, 6]);
  });

  it("propagates cancellation out of a concurrent map", async () => {
    const cancellation = createCancellation();
    const pending = mapConcurrent(
      [1, 2, 3, 4],
      1,
      async () => {
        cancellation.cancel("stop");
        await delay(1);
        return 1;
      },
      cancellation,
    );
    await expect(pending).rejects.toSatisfy(isCancelledError);
  });
});

describe("identifiers", () => {
  it("produces a stable short digest", () => {
    const value = contentId({ a: 1 });
    expect(value).toMatch(/^[0-9a-f]{8}$/);
  });

  it("is order-stable over object keys", () => {
    expect(contentId({ a: 1, b: 2 })).toBe(contentId({ b: 2, a: 1 }));
  });

  it("distinguishes different values", () => {
    expect(contentId({ a: 1 })).not.toBe(contentId({ a: 2 }));
  });

  it("marks cycles instead of overflowing the stack", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic["self"] = cyclic;
    expect(() => contentId(cyclic)).not.toThrow();
  });
});

describe("logging redaction", () => {
  it("hashes paths while keeping the extension", () => {
    const redacted = redactPath("/home/ana/Private/holiday.mp4");
    expect(redacted).toBe(`media#${stableHash("/home/ana/Private/holiday.mp4")}.mp4`);
    expect(redacted).not.toContain("holiday");
    expect(redacted).not.toContain("/home/ana");
  });

  it("handles paths without an extension", () => {
    expect(redactPath("/media/MOVIE")).toMatch(/^media#[0-9a-f]{8}$/);
  });

  it("is stable for the same path", () => {
    expect(redactPath("/a/b.mkv")).toBe(redactPath("/a/b.mkv"));
  });

  it("strips credentials and query from URLs", () => {
    const redacted = redactUrl("https://user:pass@example.com/video.m3u8?token=secret");
    expect(redacted).not.toContain("pass");
    expect(redacted).not.toContain("secret");
    expect(redacted).toContain("example.com");
  });

  it("survives an unparseable URL", () => {
    expect(redactUrl("not a url")).toBe("invalid-url");
  });
});
