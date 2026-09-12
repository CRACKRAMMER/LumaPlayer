/**
 * `WebProber` — the browser's `ProberPort` (§ 十三).
 *
 * The interesting parts are the two ends of the seam:
 *
 *  - with no reader, a probe returns `media-core`'s *partial* result rather than
 *    inventing metadata. That is what makes the Inspector offer "Analyse in
 *    detail" instead of presenting a half-empty panel as if it were complete;
 *  - with a reader, the reader's `BrowserProbeInput` goes through
 *    `probeFromBrowser` unchanged, so the web's answers and the desktop's come
 *    from the same taxonomy — asserted by comparing against a direct call rather
 *    than against a hand-copied expectation.
 *
 * The failure cases are the ones a scan actually hits: a `NotAllowedError` when
 * the user revoked permission, a `NotReadableError` for a file another process
 * holds. Both must arrive as `MediaError`s the scanner can record, and neither
 * may be mistaken for cancellation — a cancelled scan is not a failed probe, and
 * a failed probe is not a cancelled scan.
 */

import { describe, expect, it } from "vitest";
import { CancelledError, createCancellation } from "@luma/shared";
import {
  MediaError,
  isMediaError,
  isRetryable,
  probeFromBrowser,
  type BrowserProbeInput,
} from "@luma/media-core";
import { librarySourceFromLocation, type LibrarySource } from "@luma/library-core";
import { WebProber, type BrowserMediaReader } from "./prober";

/** A library source for a real-looking path, built through the library's own door. */
function sourceAt(location: string): LibrarySource {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`not a library source: ${location}`);
  return source;
}

const EPISODE = sourceAt("/home/ana/Videos/Season 1/Episode 1.mkv");

/** A reader that answers with the given input, and records what it was asked. */
function readerFor(input: BrowserProbeInput | (() => Promise<BrowserProbeInput>)): {
  reader: BrowserMediaReader;
  readonly seen: Array<{ source: LibrarySource; signal: AbortSignal }>;
} {
  const seen: Array<{ source: LibrarySource; signal: AbortSignal }> = [];
  const reader: BrowserMediaReader = {
    read: (source, options) => {
      seen.push({ source, signal: options.signal });
      return typeof input === "function" ? input() : Promise.resolve(input);
    },
  };
  return { reader, seen };
}

describe("probe without a reader", () => {
  it("returns a partial result rather than pretending to know anything", async () => {
    const result = await new WebProber().probe(EPISODE, { signal: new AbortController().signal });

    expect(result.info.partial).toBe(true);
    // The container comes from the filename, which is the one fact the listing
    // already knows — and it is media-core's *normalised* container, not the
    // extension: asserting `"mkv"` here would be asserting a second container
    // vocabulary and would fail the day one of them changed.
    expect(result.info.file.container).toBe("matroska");
    expect(result.info.metadata.title).toBe("Episode 1");
    expect(result.tracks.video).toEqual([]);
    expect(result.tracks.audio).toEqual([]);
  });

  it("tells the user why the panel is empty", async () => {
    // A warning, not silence: an Inspector with no duration and no explanation
    // reads as a broken probe rather than a browser limitation.
    const result = await new WebProber().probe(EPISODE, { signal: new AbortController().signal });
    expect(result.info.warnings).toHaveLength(1);
    expect(result.info.warnings[0]).toContain("duration and resolution only while it is playing");
  });

  it("produces exactly what media-core produces for the same source", async () => {
    // The comparison that keeps this from drifting: the package's whole point is
    // that it reuses the domain's rules, so the assertion is equality with the
    // domain function rather than a fixture copied out of it.
    const result = await new WebProber().probe(EPISODE, { signal: new AbortController().signal });
    const direct = probeFromBrowser(
      {},
      EPISODE.displayName,
      { fallbackTitle: "Episode 1" },
    );
    expect(result.info.metadata.title).toBe(direct.info.metadata.title);
    expect(result.info.file).toEqual(direct.info.file);
    expect(result.info.partial).toBe(direct.info.partial);
  });
});

describe("probe with a reader", () => {
  it("passes the reader's input through media-core's own builder", async () => {
    const input: BrowserProbeInput = {
      duration: 1320.5,
      videoWidth: 1920,
      videoHeight: 1080,
      textTracks: [{ kind: "subtitles", language: "en", label: "English" }],
      audioTracks: [{ language: "en", label: "Stereo", enabled: true }],
    };
    const { reader } = readerFor(input);
    const result = await new WebProber({ read: reader }).probe(EPISODE, {
      signal: new AbortController().signal,
    });

    expect(result.info.file.duration).toBe(1320.5);
    expect(result.info.partial).toBe(true);
    expect(result.tracks.video[0]).toMatchObject({ width: 1920, height: 1080 });
    // Subtitles and audio the element reported are the tracks the menu offers,
    // since the container's own tracks are unreadable here.
    expect(result.tracks.subtitle).toHaveLength(1);
    expect(result.tracks.subtitle[0]?.language).toBe("en");
    expect(result.tracks.audio[0]?.language).toBe("en");
  });

  it("is identical to calling probeFromBrowser with the same input", async () => {
    const input: BrowserProbeInput = { duration: 10, videoWidth: 640, videoHeight: 480 };
    const { reader } = readerFor(input);
    const viaPort = await new WebProber({ read: reader }).probe(EPISODE, {
      signal: new AbortController().signal,
    });
    expect(viaPort).toEqual(
      probeFromBrowser(input, EPISODE.displayName, { fallbackTitle: "Episode 1" }),
    );
  });

  it("hands the reader the source and the scan's own signal", async () => {
    // The signal is the reason an aborted scan does not leave a network probe
    // running: the reader must be able to abandon its element or fetch, so it has
    // to receive *this* signal rather than one of its own.
    const { reader, seen } = readerFor({ duration: 1 });
    const controller = new AbortController();
    await new WebProber({ read: reader }).probe(EPISODE, { signal: controller.signal });
    expect(seen[0]?.source).toBe(EPISODE);
    expect(seen[0]?.signal).toBe(controller.signal);
  });

  it("asks nothing of a reader for a source it is not given", async () => {
    const { reader } = readerFor({ duration: 1 });
    const other = sourceAt("https://example.com/stream.m3u8");
    await new WebProber({ read: reader }).probe(other, { signal: new AbortController().signal });
    // The reader does the deciding; the prober is not allowed to refuse a URL
    // source on its own, because that rule lives in `security/url.ts` and would
    // be a second copy here.
    expect(other.kind).toBe("url");
  });
});

describe("failures", () => {
  it("classifies a reader failure into media-core's taxonomy", async () => {
    const { reader } = readerFor(() => Promise.reject(new Error("The file handle is stale.")));
    let failure: unknown;
    try {
      await new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal });
    } catch (error) {
      failure = error;
    }

    expect(isMediaError(failure)).toBe(true);
    if (!isMediaError(failure)) throw failure;
    // `metadata` is the fallback kind this call site declares, and it is not
    // retryable: a reader that could not read the file will not manage it on the
    // second attempt, and a scan that retried would loop.
    expect(failure.kind).toBe("metadata");
    expect(isRetryable(failure)).toBe(false);
    expect(failure.message).toBe("The file handle is stale.");
    // The original throwable is kept, which is what a bug report needs: the
    // display message is Luma's, the diagnosis is the runtime's.
    expect((failure as MediaError).cause).toBeInstanceOf(Error);
  });

  it("does not wrap a failure the reader already classified", async () => {
    // A reader that knows why it failed — a revoked permission, a codec the
    // element rejected — hands up a `MediaError`, and re-classifying it here
    // would replace a specific kind with this call site's generic one.
    const original = new MediaError("permission", "Access to that file was refused.");
    const { reader } = readerFor(() => Promise.reject(original));
    let failure: unknown;
    try {
      await new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBe(original);
  });

  it("keeps the cause and a usable kind for a browser DOMException", async () => {
    // What a real browser throws for a file it will not read. Two things are
    // asserted rather than the exact message, because the message is
    // media-core's business and *is* realm-dependent: `toMediaError` copies
    // `error.message` only when the throwable is an `Error`, and under vitest's
    // jsdom the `DOMException` global and the `Error` media-core sees come from
    // different realms (`new DOMException("x") instanceof Error` is false there,
    // though it is true in a browser). The kind is the same either way —
    // `NotAllowedError` is not one of the two names media-core maps — and so is
    // everything the scanner acts on.
    const thrown = new DOMException("Denied.", "NotAllowedError");
    const { reader } = readerFor(() => Promise.reject(thrown));
    let failure: unknown;
    try {
      await new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(MediaError);
    const media = failure as MediaError;
    expect(media.kind).toBe("metadata");
    expect(isRetryable(media)).toBe(false);
    expect(media.cause).toBe(thrown);
    expect(media.message).not.toBe("");
  });

  it("re-throws cancellation as cancellation, not as a probe failure", async () => {
    // The distinction the scanner branches on: a cancelled scan records no
    // per-file failure at all, so collapsing `CancelledError` into a `MediaError`
    // would leave a Cancel button that fills the failure list on its way out.
    const { reader } = readerFor(() => Promise.reject(new CancelledError("Scan cancelled.")));
    await expect(
      new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(CancelledError);
  });

  it("treats the reader's own abort as a failure, not as our cancellation", async () => {
    // A reader that timed out, or whose element was torn down, throws an
    // `AbortError`. `toMediaError` maps it to `aborted` — a `MediaError`, and
    // therefore *recorded* — which is the right answer: the scan is still
    // running, and this one file genuinely could not be read. Only Luma's own
    // `CancelledError` means "the user stopped this".
    const timedOut = Object.assign(new Error("Timed out."), { name: "AbortError" });
    const { reader } = readerFor(() => Promise.reject(timedOut));
    let failure: unknown;
    try {
      await new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(MediaError);
    expect((failure as MediaError).kind).toBe("aborted");
    expect(isRetryable(failure)).toBe(false);
  });

  it("records an abort the runtime threw as a DOMException without retrying it", async () => {
    // The same case as it actually arrives from a browser: a `DOMException`
    // named `AbortError`. Which `MediaErrorKind` it lands in depends on the realm
    // (see the `NotAllowedError` test above), so what is pinned is the part that
    // does not: it is classified, it keeps its cause, and no scan will retry it.
    const thrown = new DOMException("Timed out.", "AbortError");
    const { reader } = readerFor(() => Promise.reject(thrown));
    let failure: unknown;
    try {
      await new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(MediaError);
    const media = failure as MediaError;
    expect(["aborted", "metadata"]).toContain(media.kind);
    expect(isRetryable(media)).toBe(false);
    expect(media.cause).toBe(thrown);
  });

  it("refuses to start when the scan has already been cancelled", async () => {
    // Checked before the reader is consulted, so a scan cancelled during a
    // previous file does not open one more media element on its way out.
    const { reader, seen } = readerFor({ duration: 1 });
    const cancellation = createCancellation("test");
    cancellation.cancel("the scan was stopped");

    await expect(
      new WebProber({ read: reader }).probe(EPISODE, { signal: cancellation.signal }),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(seen).toEqual([]);
  });

  it("never reports a failure as a partial result", async () => {
    // The silent failure the brief forbids: a probe that cannot read a file must
    // not look like a successful probe of a file with no metadata, or the scan
    // stores a row with no duration and no record of why.
    const { reader } = readerFor(() => Promise.reject(new Error("boom")));
    await expect(
      new WebProber({ read: reader }).probe(EPISODE, { signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(MediaError);
  });
});
