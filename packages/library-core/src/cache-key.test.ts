/**
 * Cache keys. Two properties are load-bearing and both are invisible in normal
 * use: a key changes when the *bytes* change (not just the path), and a key
 * never carries the user's data into a filename.
 */

import { describe, expect, it } from "vitest";
import { librarySourceFromLocation } from "./media-item";
import {
  DEFAULT_THUMBNAIL_STEP_SECONDS,
  cacheKeyExtension,
  isCacheKey,
  metadataKey,
  parseCacheKey,
  remuxKey,
  sourceFingerprint,
  thumbnailKey,
  timelinePreviewKey,
  waveformKey,
} from "./cache-key";

const MEDIA = "file:ce261b9d";
const OTHER = "file:55b045cc";

/** A source as the scanner builds one, fingerprint included. */
function source(location: string, size?: number, modifiedAt?: number) {
  const built = librarySourceFromLocation(location, {
    origin: "library",
    ...(size === undefined ? {} : { size }),
    ...(modifiedAt === undefined ? {} : { modifiedAt }),
  });
  if (built === undefined) throw new Error(`The test expected ${location} to be a usable source`);
  return built;
}

describe("key shape", () => {
  it("is a filename, never a path", () => {
    // These land in a cache directory on desktop. Anything that can carry a
    // separator, a colon or a leading dot is a path-traversal bug on some
    // platform, so the shape is asserted directly.
    const keys = [
      thumbnailKey(MEDIA, { atSeconds: 12.5, width: 320 }),
      timelinePreviewKey(MEDIA, {
        intervalSeconds: 10,
        tileWidth: 160,
        tileHeight: 90,
        columns: 10,
      }),
      waveformKey(MEDIA, { buckets: 1_000 }),
      metadataKey(MEDIA, { probeVersion: 2 }),
      remuxKey(MEDIA, { container: "mp4", videoCodecId: "h264" }),
    ];

    for (const key of keys) {
      expect(key).toMatch(/^[a-z-]+-[0-9a-f]{8}$/);
      expect(key.startsWith(".")).toBe(false);
      expect(key).not.toContain("/");
      expect(key).not.toContain("\\");
      expect(key).not.toContain(":");
      expect(key.length).toBeLessThan(64);
    }
  });

  it("hides the media identity, so a key cannot leak a path or a URL", () => {
    // A signed URL's query string ends up in filenames that sync clients and
    // diagnostics copy around; the digest is the whole defence.
    const url = "https://cdn.example.com/film.m3u8?token=SECRET-TOKEN-123";
    const key = thumbnailKey(url, { atSeconds: 0, width: 320 });

    expect(key).not.toContain("SECRET-TOKEN-123");
    expect(key).not.toContain("example.com");
    expect(key).not.toContain("cdn");
  });

  it("does not depend on the order the variant is assembled in", () => {
    // Two code paths building the same artefact must share one cache entry;
    // `contentId` canonicalises object keys, and this proves the module uses it.
    const key = metadataKey(MEDIA, { probeVersion: 3 });
    expect(metadataKey(MEDIA, { probeVersion: 3 })).toBe(key);
    expect(thumbnailKey(MEDIA, { atSeconds: 4, width: 320, height: 180 })).toBe(
      thumbnailKey(MEDIA, { height: 180, width: 320, atSeconds: 4 }),
    );
  });
});

describe("thumbnailKey", () => {
  it("quantises the time, so a scrub does not cache one frame per animation frame", () => {
    const step = DEFAULT_THUMBNAIL_STEP_SECONDS;
    expect(thumbnailKey(MEDIA, { atSeconds: 1.1, width: 320 })).toBe(
      thumbnailKey(MEDIA, { atSeconds: 1.4, width: 320 }),
    );
    expect(thumbnailKey(MEDIA, { atSeconds: 1.1, width: 320 })).not.toBe(
      thumbnailKey(MEDIA, { atSeconds: 2.1, width: 320 }),
    );
    expect(step).toBe(1);
  });

  it("honours a coarser step, which is what a filmstrip asks for", () => {
    // Quantisation rounds to the nearest multiple, so a ten-second step makes
    // 10s of every twenty-second window one entry.
    const a = thumbnailKey(MEDIA, { atSeconds: 12, width: 320, stepSeconds: 10 });
    const b = thumbnailKey(MEDIA, { atSeconds: 14, width: 320, stepSeconds: 10 });
    const c = thumbnailKey(MEDIA, { atSeconds: 16, width: 320, stepSeconds: 10 });

    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("never produces a negative time, even for a scrub past the start", () => {
    expect(thumbnailKey(MEDIA, { atSeconds: -30, width: 320 })).toBe(
      thumbnailKey(MEDIA, { atSeconds: 0, width: 320 }),
    );
  });

  it("falls back rather than hashing a broken option", () => {
    // These arrive from a UI that has not laid out yet; a `NaN` in the key
    // would produce an entry no later call can ever find again.
    expect(thumbnailKey(MEDIA, { atSeconds: Number.NaN, width: 320 })).toBe(
      thumbnailKey(MEDIA, { atSeconds: 0, width: 320 }),
    );
    expect(thumbnailKey(MEDIA, { atSeconds: 5, width: 320, stepSeconds: 0 })).toBe(
      thumbnailKey(MEDIA, { atSeconds: 5, width: 320 }),
    );
    expect(thumbnailKey(MEDIA, { atSeconds: 5, width: Number.NaN, height: 180.7 })).toBe(
      thumbnailKey(MEDIA, { atSeconds: 5, width: 0, height: 180 }),
    );
  });

  it("separates the size and the variant, because they change the pixels", () => {
    const base = thumbnailKey(MEDIA, { atSeconds: 5, width: 320 });
    expect(thumbnailKey(MEDIA, { atSeconds: 5, width: 640 })).not.toBe(base);
    expect(thumbnailKey(MEDIA, { atSeconds: 5, width: 320, height: 180 })).not.toBe(base);
    expect(thumbnailKey(MEDIA, { atSeconds: 5, width: 320, variant: "hdr-tone-map" })).not.toBe(
      base,
    );
    expect(thumbnailKey(OTHER, { atSeconds: 5, width: 320 })).not.toBe(base);
  });
});

describe("fingerprints", () => {
  it("changes the key when the bytes change, which the media id cannot express", () => {
    // The bug this prevents: a user replaces `lecture.mp4` with a corrected
    // render, keeps the same path, and the old thumbnail is shown forever.
    const before = thumbnailKey(MEDIA, {
      atSeconds: 5,
      width: 320,
      fingerprint: { size: 1_000, modifiedAt: 500 },
    });
    const resized = thumbnailKey(MEDIA, {
      atSeconds: 5,
      width: 320,
      fingerprint: { size: 1_004, modifiedAt: 500 },
    });
    const rewritten = thumbnailKey(MEDIA, {
      atSeconds: 5,
      width: 320,
      fingerprint: { size: 1_000, modifiedAt: 501 },
    });

    expect(resized).not.toBe(before);
    expect(rewritten).not.toBe(before);
    expect(
      thumbnailKey(MEDIA, {
        atSeconds: 5,
        width: 320,
        fingerprint: { size: 1_000, modifiedAt: 500 },
      }),
    ).toBe(before);
  });

  it("degrade to the identity alone when there is nothing to fingerprint", () => {
    // A URL has no size and no mtime; that must not be the same as a *zero*
    // fingerprint, which would collide with an empty file.
    const none = metadataKey(MEDIA);
    expect(metadataKey(MEDIA, {})).toBe(none);
    expect(metadataKey(MEDIA, { fingerprint: {} })).toBe(none);
    expect(none).not.toBe(metadataKey(MEDIA, { fingerprint: { size: 0 } }));
    expect(metadataKey(MEDIA, { fingerprint: { size: 0 } })).not.toBe(
      metadataKey(MEDIA, { fingerprint: { modifiedAt: 0 } }),
    );
  });

  it("reads the fingerprint off a source, so a caller does not re-derive it", () => {
    expect(sourceFingerprint(source("/media/a.mkv", 2_048, 900))).toEqual({
      size: 2_048,
      modifiedAt: 900,
    });
    expect(sourceFingerprint(source("/media/a.mkv"))).toEqual({});
  });

  it("unwraps a playlist entry, whose own size is not the file's", () => {
    const inner = source("/media/a.mkv", 2_048, 900);
    const wrapped = {
      kind: "playlist-entry" as const,
      origin: "playlist" as const,
      id: "pli:x",
      displayName: "a.mkv",
      extension: "mkv",
      target: inner,
      index: 0,
      title: "A",
    };
    expect(sourceFingerprint(wrapped)).toEqual({ size: 2_048, modifiedAt: 900 });
  });
});

describe("the other categories", () => {
  it("keys a preview sheet by the layout, since the layout is the file", () => {
    const base = timelinePreviewKey(MEDIA, {
      intervalSeconds: 10,
      tileWidth: 160,
      tileHeight: 90,
      columns: 10,
    });
    expect(
      timelinePreviewKey(MEDIA, {
        intervalSeconds: 10,
        tileWidth: 160,
        tileHeight: 90,
        columns: 8,
      }),
    ).not.toBe(base);
    expect(
      timelinePreviewKey(MEDIA, {
        intervalSeconds: 5,
        tileWidth: 160,
        tileHeight: 90,
        columns: 10,
      }),
    ).not.toBe(base);
    // A broken interval falls back to ten seconds rather than to a zero-second
    // sheet, which would be an infinite loop at generation time.
    expect(
      timelinePreviewKey(MEDIA, {
        intervalSeconds: 0,
        tileWidth: 160,
        tileHeight: 90,
        columns: 10,
      }),
    ).toBe(base);
  });

  it("keys a waveform by the bucket count and the channel count", () => {
    const base = waveformKey(MEDIA, { buckets: 1_000 });
    expect(waveformKey(MEDIA, { buckets: 1_001 })).not.toBe(base);
    expect(waveformKey(MEDIA, { buckets: 1_000, channels: 2 })).not.toBe(base);
    expect(waveformKey(MEDIA, { buckets: 999.6 })).not.toBe(base);
  });

  it("keys a remux by everything that changes the output file", () => {
    const base = remuxKey(MEDIA, { container: "mp4", videoCodecId: "h264", audioCodecId: "aac" });

    expect(
      remuxKey(MEDIA, { container: "webm", videoCodecId: "h264", audioCodecId: "aac" }),
    ).not.toBe(base);
    expect(
      remuxKey(MEDIA, { container: "mp4", videoCodecId: "hevc", audioCodecId: "aac" }),
    ).not.toBe(base);
    expect(
      remuxKey(MEDIA, { container: "mp4", videoCodecId: "h264", audioCodecId: "opus" }),
    ).not.toBe(base);
    // A capability change (a browser that learns HEVC) must not be served the
    // file produced for the old answer — that is what the codec ids are for.
    expect(remuxKey(MEDIA, { container: "mp4", videoCodecId: "h264", audioCodecId: "aac" })).toBe(
      base,
    );

    // A partial remux is a different artefact from a whole-file one.
    expect(remuxKey(MEDIA, { container: "mp4", startSeconds: 60, durationSeconds: 30 })).not.toBe(
      remuxKey(MEDIA, { container: "mp4", startSeconds: 60, durationSeconds: 60 }),
    );
    expect(remuxKey(MEDIA, { container: "mp4", startSeconds: 60 })).not.toBe(
      remuxKey(MEDIA, { container: "mp4", startSeconds: 61 }),
    );
  });

  it("keys a probe result by the probe version, so a normaliser change invalidates it", () => {
    // Bumping the version is how a normaliser change throws away what the old
    // one wrote; a version-less caller gets its own slot rather than v1's.
    expect(metadataKey(MEDIA, { probeVersion: 2 })).not.toBe(
      metadataKey(MEDIA, { probeVersion: 1 }),
    );
    expect(metadataKey(MEDIA, { probeVersion: 2 })).toBe(metadataKey(MEDIA, { probeVersion: 2 }));
    expect(metadataKey(MEDIA, { probeVersion: 2 })).not.toBe(metadataKey(MEDIA));
  });
});

describe("parseCacheKey / isCacheKey", () => {
  it("recovers the category without loading what it indexes", () => {
    const key = waveformKey(MEDIA, { buckets: 500 });
    const parsed = parseCacheKey(key);

    expect(parsed?.category).toBe("waveform");
    expect(parsed?.digest.length).toBe(8);
    expect(key.endsWith(parsed?.digest ?? "")).toBe(true);
  });

  it("refuses anything that is not one of ours", () => {
    // A sweeper deletes what it recognises; a directory listing can contain
    // something the user put there.
    expect(isCacheKey("movie.mkv")).toBe(false);
    expect(isCacheKey("thumbnail-ZZZZZZZZ")).toBe(false);
    expect(isCacheKey("thumbnail-ce261b9d")).toBe(true);
    expect(isCacheKey("thumbnail-ce261b9d.mkv")).toBe(false);
    expect(isCacheKey("../thumbnail-ce261b9d")).toBe(false);
    expect(isCacheKey("")).toBe(false);
    expect(parseCacheKey("movie.mkv")).toBeUndefined();
    expect(parseCacheKey("poster-ce261b9d")).toBeUndefined();
  });
});

describe("cacheKeyExtension", () => {
  it("names a real extension for every category, with no default arm to forget", () => {
    // Exhaustive by type: adding a category without an extension here is a
    // compile error rather than an `undefined` filename.
    expect(cacheKeyExtension("thumbnail")).toBe("webp");
    expect(cacheKeyExtension("timeline-preview")).toBe("webp");
    expect(cacheKeyExtension("waveform")).toBe("bin");
    expect(cacheKeyExtension("metadata")).toBe("json");
    expect(cacheKeyExtension("remux-output")).toBe("mp4");
  });
});
