/**
 * `MemoryEnumerator` and `MemoryProber` — the two ports a scan runs on (§ 五十).
 *
 * These are what let every other package's tests (and the showcase) run a real
 * scan: `LibraryScanner`, the diff, the merge and the writes are all of
 * `library-core`'s actual code, with a fake at each end and nothing mocked in the
 * middle. So the assertions here are about the *fake's honesty*:
 *
 *  - the enumerator yields exactly what a real walk would — library kinds only,
 *    with the fingerprint the diff reads — and stops within one file of a
 *    cancellation;
 *  - the prober goes through `media-core`'s own `probeFromFfprobe`, so a fixture
 *    cannot describe a probe result media-core could not have produced;
 *  - both record what they were asked, which is how an incremental-scan test
 *    proves nothing was re-probed rather than merely asserting the end state.
 */

import { describe, expect, it } from "vitest";
import { CancelledError } from "@luma/shared";
import { isMediaError, isRetryable } from "@luma/media-core";
import { librarySourceFromLocation, type LibrarySource, type ScannedFile } from "@luma/library-core";
import { MemoryFileTree } from "./library";
import { MemoryEnumerator, MemoryProber, videoFixture } from "./scan";

const NEVER = new AbortController().signal;

function sourceAt(location: string): LibrarySource {
  const source = librarySourceFromLocation(location, { origin: "library" });
  if (source === undefined) throw new Error(`not a library source: ${location}`);
  return source;
}

async function collect(iterable: AsyncIterable<ScannedFile>): Promise<readonly ScannedFile[]> {
  const found: ScannedFile[] = [];
  for await (const entry of iterable) found.push(entry);
  return found;
}

describe("MemoryEnumerator", () => {
  it("yields the library files under the root, at any depth", async () => {
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Cover.jpg", { size: 2048, modifiedAt: 7 });
    tree.addPath("/videos/Season 1/Episode 1.mkv", { size: 4096, modifiedAt: 1000 });
    tree.addPath("/videos/Season 1/Episode 2.mkv", { size: 8192, modifiedAt: 2000 });

    const found = await collect(new MemoryEnumerator({ tree }).walk("/videos", {
      signal: NEVER,
      caseInsensitive: false,
    }));
    expect(found).toEqual([
      { location: "/videos/Cover.jpg", size: 2048, modifiedAt: 7, kind: "image" },
      { location: "/videos/Season 1/Episode 1.mkv", size: 4096, modifiedAt: 1000, kind: "video" },
      { location: "/videos/Season 1/Episode 2.mkv", size: 8192, modifiedAt: 2000, kind: "video" },
    ]);
  });

  it("skips what the library cannot store, by the same rule the web walk uses", async () => {
    // A subtitle, a playlist and an `.nfo` beside a film. Yielded, they would
    // appear in the diff's skipped list and bury the locations that genuinely
    // could not be stored.
    const tree = new MemoryFileTree();
    tree.addPath("/videos/Episode 1.mkv");
    tree.addPath("/videos/Episode 1.srt");
    tree.addPath("/videos/Episode 1.mkv.part");
    tree.addPath("/videos/Mix.m3u");
    tree.addPath("/videos/notes.nfo");

    const found = await collect(new MemoryEnumerator({ tree }).walk("/videos", {
      signal: NEVER,
      caseInsensitive: false,
    }));
    expect(found.map((entry) => entry.location)).toEqual(["/videos/Episode 1.mkv"]);
  });

  it("yields nothing for a root that is not there, rather than throwing", async () => {
    // The unmounted drive. Throwing would make the scanner read "this folder
    // cannot be reached" as a failed job; yielding nothing lets it reach the
    // end of the walk and apply the missing-mark rule, which is the behaviour
    // the whole rule exists for.
    const tree = new MemoryFileTree();
    expect(
      await collect(
        new MemoryEnumerator({ tree }).walk("/videos", { signal: NEVER, caseInsensitive: false }),
      ),
    ).toEqual([]);
  });

  it("stops within one file of the signal being aborted", async () => {
    const tree = new MemoryFileTree();
    for (let index = 0; index < 20; index += 1) tree.addPath(`/videos/f${index}.mkv`);

    const controller = new AbortController();
    const found: ScannedFile[] = [];
    await expect(
      (async () => {
        for await (const entry of new MemoryEnumerator({ tree }).walk("/videos", {
          signal: controller.signal,
          caseInsensitive: false,
        })) {
          found.push(entry);
          if (found.length === 3) controller.abort();
        }
      })(),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(found).toHaveLength(3);
  });

  it("records every root it was walked from, so an incremental test can assert it", async () => {
    const tree = new MemoryFileTree();
    const enumerator = new MemoryEnumerator({ tree });
    await collect(enumerator.walk("/videos", { signal: NEVER, caseInsensitive: false }));
    await collect(enumerator.walk("/films", { signal: NEVER, caseInsensitive: false }));
    expect(enumerator.walkedRoots).toEqual(["/videos", "/films"]);
  });
});

describe("MemoryProber", () => {
  it("turns an ffprobe fixture into a result through media-core's own mapper", async () => {
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "/videos/Episode 1.mkv": { ffprobe: videoFixture({ durationSeconds: 1320.5 }) } },
    });
    const result = await prober.probe(sourceAt("/videos/Episode 1.mkv"), { signal: NEVER });

    expect(result.info.file.duration).toBe(1320.5);
    // The labels are media-core's, not ffprobe's: `h264` and `aac` arrive from the
    // tool and leave normalised ("H.264"), which is the spelling every screen in
    // Luma shows. Asserting the raw name here would pin the wrong vocabulary.
    expect(result.tracks.video[0]).toMatchObject({ width: 1920, height: 1080, codec: "H.264" });
    expect(result.tracks.audio[0]?.codec).toBe("AAC");
    // Complete, not partial: an ffprobe fixture is a full probe, and marking it
    // partial would make every fixture-driven screen offer "Analyse in detail".
    expect(result.info.partial).toBe(false);
    expect(result.info.metadata.title).toBe("Episode 1");
  });

  it("titles a file from its name, the same way the browser backend does", async () => {
    // Two things at once, both about the one field every screen renders:
    //
    //  - the title fallback is `titleFromFilename` ("Episode 1"), not the raw
    //    display name ("Episode 1.mkv"), which is what `partialResult` does by
    //    default and what `web/prober.ts` passes. A backend that skipped it would
    //    show a different title for the same file depending on the platform.
    //  - ffprobe's output describes the *path* Luma handed it, and a library row
    //    showing a local path is § 88's leak in the one place a user always reads.
    //    `probeFromFfprobe` therefore takes the display name as a separate
    //    argument; the path in the tool's own tags must not reach the row.
    const fixture = videoFixture();
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: {
        "/videos/Episode 1.mkv": {
          ffprobe: {
            ...fixture,
            format: {
              ...fixture.format,
              tags: { filename: "/home/ana/Private/Episode 1.mkv" },
            },
          },
        },
      },
    });
    const result = await prober.probe(sourceAt("/videos/Episode 1.mkv"), { signal: NEVER });
    expect(result.info.metadata.title).toBe("Episode 1");
    expect(result.info.file.filename).toBe("Episode 1.mkv");
    expect(JSON.stringify(result.info)).not.toContain("/home/ana");
  });

  it("reports the file's size and timestamp, which are the scan fingerprint", async () => {
    // The defect this pins was found by the scanner integration test, and its
    // consequence is the whole incremental-scan story: `factsFromProbe` reads
    // `size`/`modifiedAt` off the *probe result*, so a prober that reports
    // neither leaves every item looking like a file that has never been read —
    // and `scan-diff.ts` then re-probes the entire folder on every scan, forever.
    // Both values are on the `LibrarySource`, which the scanner built from its
    // own walk, and both are what a real prober reports.
    const walkSource = librarySourceFromLocation("/videos/Episode 1.mkv", {
      origin: "library",
      size: 4096,
      modifiedAt: 1000,
    });
    if (walkSource === undefined) throw new Error("the fixture is not a library source");
    const prober = new MemoryProber({ tree: new MemoryFileTree() });

    const partial = await prober.probe(walkSource, { signal: NEVER });
    expect(partial.info.file.size).toBe(4096);
    expect(partial.info.file.modifiedAt).toBe(1000);

    // And the same through a full ffprobe fixture, since a real ffprobe reports
    // `format.size` — a fixture that does not is a fixture, not a disagreement.
    const withProbe = await new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "/videos/Episode 1.mkv": { ffprobe: videoFixture() } },
    }).probe(walkSource, { signal: NEVER });
    expect(withProbe.info.file.size).toBe(4096);
    expect(withProbe.info.file.modifiedAt).toBe(1000);
  });

  it("keeps a size the probe reported rather than overwriting it from the walk", async () => {
    // Precedence matters as much as presence: `factsFromProbe` prefers the
    // probe's number over the walk's, so the fake has to agree with it or a
    // fixture-written size would be silently replaced.
    const walkSource = librarySourceFromLocation("/videos/Episode 1.mkv", {
      origin: "library",
      size: 4096,
    });
    if (walkSource === undefined) throw new Error("the fixture is not a library source");
    const fixture = videoFixture();
    const result = await new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: {
        "/videos/Episode 1.mkv": {
          ffprobe: { ...fixture, format: { ...fixture.format, size: 99 } },
        },
      },
    }).probe(walkSource, { signal: NEVER });
    expect(result.info.file.size).toBe(99);
  });

  it("falls back to a partial result when there is nothing to say", async () => {
    const result = await new MemoryProber({ tree: new MemoryFileTree() }).probe(
      sourceAt("/videos/Episode 1.mkv"),
      { signal: NEVER },
    );
    expect(result.info.partial).toBe(true);
    expect(result.info.file.container).toBe("matroska");
    expect(result.tracks.video).toEqual([]);
  });

  it("prefers an exact fixture over an extension one, and an extension over the fallback", async () => {
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "/videos/special.mkv": { ffprobe: videoFixture({ durationSeconds: 1 }) } },
      byExtension: { ".mkv": { ffprobe: videoFixture({ durationSeconds: 2 }) } },
      fallback: { ffprobe: videoFixture({ durationSeconds: 3 }) },
    });

    const exact = await prober.probe(sourceAt("/videos/special.mkv"), { signal: NEVER });
    const byExtension = await prober.probe(sourceAt("/videos/other.mkv"), { signal: NEVER });
    const fallback = await prober.probe(sourceAt("/videos/other.mp4"), { signal: NEVER });
    expect([exact.info.file.duration, byExtension.info.file.duration, fallback.info.file.duration]).toEqual([
      1, 2, 3,
    ]);
  });

  it("keys a URL source by its URL, so a remote folder needs no second table", async () => {
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "https://example.com/stream.m3u8": { ffprobe: videoFixture({ durationSeconds: 9 }) } },
    });
    const result = await prober.probe(sourceAt("https://example.com/stream.m3u8"), { signal: NEVER });
    expect(result.info.file.duration).toBe(9);
    expect(prober.probedLocations).toEqual(["https://example.com/stream.m3u8"]);
  });

  it("classifies a failure fixture into media-core's taxonomy", async () => {
    // How "a damaged file" is expressed. The scan stores a fallback item and
    // reports the failure; a raw throw would leave the failure record outside
    // the taxonomy every other failure in Luma uses.
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "/videos/broken.mkv": { failure: new Error("ffprobe exited 1") } },
    });
    let failure: unknown;
    try {
      await prober.probe(sourceAt("/videos/broken.mkv"), { signal: NEVER });
    } catch (error) {
      failure = error;
    }
    expect(isMediaError(failure)).toBe(true);
    expect((failure as { kind: string }).kind).toBe("metadata");
    expect(isRetryable(failure)).toBe(false);
  });

  it("refuses to start when the scan is already cancelled, and records the ask", async () => {
    const prober = new MemoryProber({ tree: new MemoryFileTree() });
    const controller = new AbortController();
    controller.abort();

    await expect(
      prober.probe(sourceAt("/videos/a.mkv"), { signal: controller.signal }),
    ).rejects.toBeInstanceOf(CancelledError);
    // Recorded before the check, deliberately: `probedLocations` answers "which
    // files did the scan try", which is the question an incremental test asks.
    expect(prober.probedLocations).toEqual(["/videos/a.mkv"]);
  });

  it("stops waiting out a delay the moment the scan is cancelled", async () => {
    // `delayMs` is how a test gets a scan in flight — long enough to cancel it.
    // The wait has to honour the signal, or the "cancel a running scan" test
    // would finish the probe first and assert against a completed scan.
    const prober = new MemoryProber({
      tree: new MemoryFileTree(),
      fixtures: { "/videos/slow.mkv": { delayMs: 5_000 } },
    });
    const controller = new AbortController();
    const pending = prober.probe(sourceAt("/videos/slow.mkv"), { signal: controller.signal });
    // A macrotask, so the delay has certainly started before the abort.
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(CancelledError);
  });

  it("records every location it was asked about", async () => {
    const prober = new MemoryProber({ tree: new MemoryFileTree() });
    await prober.probe(sourceAt("/videos/a.mkv"), { signal: NEVER });
    await prober.probe(sourceAt("/videos/b.mkv"), { signal: NEVER });
    expect(prober.probedLocations).toEqual(["/videos/a.mkv", "/videos/b.mkv"]);
  });
});
