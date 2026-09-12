/**
 * The memory backend's `EnumeratorPort` and `ProberPort` (§ 五十).
 *
 * These two are what make the showcase and the other packages' tests able to run
 * a *real* scan: `LibraryScanner` walks the tree, diffs it against the
 * repository, merges and writes — all of `library-core`'s actual code — with a
 * fake at each end and no mocking of the middle. Everything a scan can go wrong
 * with is expressible:
 *
 *  - **A file that appears, changes or vanishes**: mutate the tree between scans.
 *  - **A probe that fails**: give that location a `failure` fixture. The scanner
 *    stores a fallback item and reports the failure, and a test can assert both.
 *  - **A cancelled walk**: abort the signal. The enumerator throws
 *    `CancelledError` mid-iteration, which is what a cancel button does.
 *  - **The unmounted drive**: remove the root. A walk over a location that has no
 *    node yields *nothing* rather than throwing — the whole point of the
 *    reference implementation's missing-mark rule is that a folder which cannot
 *    be reached must not delete the library, and that case needs to be reachable
 *    from a test.
 *
 * ## Both record what they were asked
 *
 * `walkedRoots` and `probedLocations` exist so a test can assert the thing that
 * actually matters about an incremental scan: that it did *not* re-probe the
 * files that had not changed (§ 二十九). Asserting only on the resulting library
 * would pass just as well against an implementation that re-read everything.
 */

import { CancelledError, extensionOf, titleFromFilename } from "@luma/shared";
import {
  partialResult,
  probeFromFfprobe,
  toMediaError,
  type FfprobeOutput,
  type ProbeOptions,
  type ProbeResult,
} from "@luma/media-core";
import type {
  EnumeratorPort,
  LibrarySource,
  ProberPort,
  ScannedFile,
} from "@luma/library-core";
import { libraryKindOf } from "../internal/media-kind";
import type { MemoryFileTree } from "./library";

export interface MemoryEnumeratorOptions {
  readonly tree: MemoryFileTree;
}

export class MemoryEnumerator implements EnumeratorPort {
  private readonly tree: MemoryFileTree;
  private readonly roots: string[] = [];

  constructor(options: MemoryEnumeratorOptions) {
    this.tree = options.tree;
  }

  /** Every root a walk has been asked for, in order. See the header. */
  get walkedRoots(): readonly string[] {
    return this.roots;
  }

  walk(
    root: string,
    options: { readonly signal: AbortSignal; readonly caseInsensitive: boolean },
  ): AsyncIterable<ScannedFile> {
    this.roots.push(root);
    return this.walkRoot(root, options.signal);
  }

  private async *walkRoot(root: string, signal: AbortSignal): AsyncGenerator<ScannedFile> {
    for (const node of this.tree.filesUnder(root)) {
      // Checked per entry, like the web walk: a cancelled scan must stop within
      // one file, not at the end of the folder.
      if (signal.aborted) throw new CancelledError("The scan was cancelled.");

      const kind = libraryKindOf(node.location);
      // Same rule as the web enumerator, from the same function: a subtitle, a
      // playlist or an `.nfo` beside a film is not a library row, and yielding
      // it would bury the locations the library genuinely cannot store.
      if (kind === undefined) continue;

      yield {
        location: node.location,
        ...(node.size === undefined ? {} : { size: node.size }),
        ...(node.modifiedAt === undefined ? {} : { modifiedAt: node.modifiedAt }),
        kind,
      };
    }
  }
}

/**
 * What a probe of one file should do.
 *
 * `ffprobe` is the useful one: it is media-core's own `FfprobeOutput` shape, so a
 * fixture is mapped into a `ProbeResult` by `probeFromFfprobe` — the same code
 * path a real ffprobe run takes, including every normalisation and every "the
 * tool said something strange" guard. A fixture therefore cannot describe a
 * probe result that media-core could not have produced.
 */
export interface MemoryProbeFixture {
  readonly ffprobe?: FfprobeOutput;
  readonly options?: ProbeOptions;
  /** Make the probe throw, as a real one does for a damaged file. */
  readonly failure?: unknown;
  /** Milliseconds to wait, for a test that needs a scan in flight. */
  readonly delayMs?: number;
}

export interface MemoryProberOptions {
  readonly tree: MemoryFileTree;
  /** Fixtures by exact location. */
  readonly fixtures?: Readonly<Record<string, MemoryProbeFixture>>;
  /** Fixtures by extension, dot included (`".mkv"`), for "every one of these". */
  readonly byExtension?: Readonly<Record<string, MemoryProbeFixture>>;
  /** Used when neither of the above matches. */
  readonly fallback?: MemoryProbeFixture;
}

export class MemoryProber implements ProberPort {
  private readonly tree: MemoryFileTree;
  private readonly fixtures: Readonly<Record<string, MemoryProbeFixture>>;
  private readonly byExtension: Readonly<Record<string, MemoryProbeFixture>>;
  private readonly fallback: MemoryProbeFixture;
  private readonly locations: string[] = [];

  constructor(options: MemoryProberOptions) {
    this.tree = options.tree;
    this.fixtures = options.fixtures ?? {};
    this.byExtension = options.byExtension ?? {};
    this.fallback = options.fallback ?? { options: {} };
  }

  /** Every location a probe has been asked for, in order. See the header. */
  get probedLocations(): readonly string[] {
    return this.locations;
  }

  async probe(
    source: LibrarySource,
    options: { readonly signal: AbortSignal },
  ): Promise<ProbeResult> {
    // `LibrarySource` is a path *or* a URL — a tree may hold either — and the
    // fixture is keyed by whichever the source actually is, so a URL entry needs
    // no second lookup table.
    const location = source.kind === "file" ? source.path : source.url;
    this.locations.push(location);

    if (options.signal.aborted) throw new CancelledError("The probe was cancelled.");

    const fixture = this.fixtureFor(location);
    if (fixture.delayMs !== undefined && fixture.delayMs > 0) {
      await wait(fixture.delayMs, options.signal);
    }

    const filename = source.displayName;
    // `titleFromFilename`, not the display name: this is the same fallback
    // `partialResult` applies by default and the same one `web/prober.ts` passes,
    // and a backend that skipped it would show "Episode 1.mkv" in the grid where
    // the browser shows "Episode 1" — a difference no caller could explain, in
    // the one field every screen renders.
    const partial = { fallbackTitle: titleFromFilename(filename), ...fixture.options };

    if (fixture.failure !== undefined) {
      // Classified rather than re-thrown raw, exactly as the web prober does, so
      // the scan's failure record is in media-core's taxonomy either way.
      throw toMediaError(fixture.failure, "metadata", `The probe of ${filename} failed.`);
    }

    if (fixture.ffprobe === undefined) {
      return withFileFacts(partialResult(filename, partial), source);
    }
    // The display name is passed separately, not read out of the fixture:
    // ffprobe's own `filename` field holds the *path* Luma handed it, and the
    // caller is the one that knows the name a user should see (§ 88).
    return withFileFacts(probeFromFfprobe(fixture.ffprobe, filename, partial), source);
  }

  /** The fixture for a location: exact, then by extension, then the fallback. */
  private fixtureFor(location: string): MemoryProbeFixture {
    const exact = this.fixtures[location];
    if (exact !== undefined) return exact;
    const byExtension = this.byExtension[`.${extensionOf(location)}`];
    if (byExtension !== undefined) return byExtension;
    return this.fallback;
  }
}

/**
 * Add the file facts a real probe reports alongside the media facts.
 *
 * `size` and `modifiedAt` are the scan's fingerprint, and `factsFromProbe` reads
 * them off the *probe result* rather than off the walk — deliberately, because
 * "a probe that could not read a size must not erase the one the scan recorded".
 * A prober that reports neither therefore leaves every item looking like a file
 * that has never been read, and `scan-diff.ts` re-probes the entire folder on
 * every scan, forever. That is the property this backend exists to let a test
 * check, so dropping them here would make the fake unable to demonstrate the one
 * thing it is for.
 *
 * Both are already on the `LibrarySource`, which the scanner builds from its own
 * walk, and both are what a real prober would report: ffprobe's `format.size` is
 * the file's size, and the desktop's prober stats the path for the rest. A
 * fixture that reported its own wins, matching `factsFromProbe`'s precedence.
 */
function withFileFacts(result: ProbeResult, source: LibrarySource): ProbeResult {
  const size = result.info.file.size ?? source.size;
  const modifiedAt = result.info.file.modifiedAt ?? source.modifiedAt;
  if (size === undefined && modifiedAt === undefined) return result;

  return {
    ...result,
    info: {
      ...result.info,
      file: {
        ...result.info.file,
        ...(size === undefined ? {} : { size }),
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
      },
    },
  };
}

/**
 * A one-video-stream, one-audio-stream ffprobe fixture.
 *
 * The tiniest thing `probeFromFfprobe` will turn into a result with a duration, a
 * resolution and a bitrate, which is what most tests and the showcase need.
 * Anything more specific — three subtitle tracks, a chapter list, an unusual
 * codec — is a fixture written by hand, because that is a test saying something
 * the helper cannot guess.
 */
export function videoFixture(options: {
  readonly durationSeconds?: number;
  readonly width?: number;
  readonly height?: number;
  readonly videoCodec?: string;
  readonly audioCodec?: string;
} = {}): FfprobeOutput {
  const duration = options.durationSeconds ?? 5400;
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  return {
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: options.videoCodec ?? "h264",
        width,
        height,
        duration: String(duration),
      },
      {
        index: 1,
        codec_type: "audio",
        codec_name: options.audioCodec ?? "aac",
        channels: 2,
        duration: String(duration),
      },
    ],
    format: { duration: String(duration), format_name: "matroska,webm" },
  };
}

/** Wait, but stop waiting the moment the scan is cancelled. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new CancelledError("The probe was cancelled."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
