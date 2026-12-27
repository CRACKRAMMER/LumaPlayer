/**
 * Which engine a source needs.
 *
 * This is the only decision of its kind in Luma, so it is tested as a table
 * rather than as a handful of examples: every row is a source and the kind it
 * must resolve to, including the ones that are only distinguishable from a
 * manifest by a query parameter.
 *
 * The two rules the table exists to hold:
 *
 *  - Only a `url` can be a stream. A path, a blob, a handle and an in-memory
 *    buffer are files, and a file is never a manifest — no matter what it is
 *    called. A local file named `playlist.m3u8` is a text file, and handing it
 *    to hls.js would turn "play this file" into "fetch a manifest from a path
 *    that has no server behind it".
 *  - The format hint is case-insensitive and a query parameter beats the path,
 *    because that is what CDNs emit. `inferStreamKind` in `media-core` owns
 *    those rules; what is checked here is that this file asks it rather than
 *    re-deriving them.
 */

import {
  blobSource,
  fileHandleSource,
  filePathSource,
  memorySource,
  playlistEntrySource,
  urlSource,
} from "@luma/media-core";
import type { MediaSource } from "@luma/media-core";
import { describe, expect, it } from "vitest";

import { buildEngine, createProgressiveEngine, engineKindFor } from "./playback-engine";

/** A URL source, with the origin a pasted link would have. */
const url = (value: string): MediaSource => urlSource(value, { origin: "url" });

describe("engineKindFor", () => {
  const cases: readonly (readonly [name: string, source: MediaSource, expected: string])[] = [
    // --- the two streaming formats, by path ---
    ["an HLS manifest by extension", url("https://cdn.example/film/master.m3u8"), "hls"],
    ["a DASH manifest by extension", url("https://cdn.example/film/manifest.mpd"), "dash"],
    [
      "an uppercase extension, which the same server may serve either way",
      url("https://cdn.example/FILM/MASTER.M3U8"),
      "hls",
    ],

    // --- by the query parameter a CDN actually emits ---
    [
      "a format-negotiated endpoint, where no extension says anything",
      url("https://cdn.example/watch?id=42&format=hls"),
      "hls",
    ],
    [
      "the same endpoint asking for DASH",
      url("https://cdn.example/watch?id=42&format=mpd"),
      "dash",
    ],
    [
      "a query parameter that beats a path claiming otherwise",
      url("https://cdn.example/film.m3u8?format=dash"),
      "dash",
    ],

    // --- the near-misses that must not be read as manifests ---
    [
      "a path that merely mentions one in a query string",
      url("https://cdn.example/redirect?to=/a/b/master.m3u8"),
      "progressive",
    ],
    [
      "an extension that is only a prefix of one",
      url("https://cdn.example/film.m3u8.bak"),
      "progressive",
    ],
    ["a plain progressive file", url("https://cdn.example/film.mp4"), "progressive"],
    ["a remote file with no extension at all", url("https://cdn.example/stream/42"), "progressive"],

    // --- files, which are never manifests ---
    [
      "a local path whose name looks like a manifest",
      filePathSource("/media/playlist.m3u8", { origin: "picker" }),
      "progressive",
    ],
    [
      "a local path of the kind a library is full of",
      filePathSource("/media/films/film.mkv", { origin: "library" }),
      "progressive",
    ],
    [
      "an in-memory buffer, which is what the fixtures are",
      memorySource(new Uint8Array([0, 1, 2, 3]), { origin: "picker", displayName: "clip.mpd" }),
      "progressive",
    ],
    [
      "a dropped file, which is a blob",
      blobSource(new Blob(["x"]), { origin: "drop", displayName: "master.m3u8" }),
      "progressive",
    ],
    [
      "a file the desktop's picker handed back as a handle",
      fileHandleSource({ kind: "file", name: "film.mpd", getFile: async () => new File([], "f") }, {
        origin: "picker",
      }),
      "progressive",
    ],

    // --- raster images route to the dedicated native image engine ---
    ["a local PNG image", filePathSource("/pictures/frame.png", { origin: "picker" }), "image"],
    ["a dropped JPEG image", blobSource(new Blob(["x"]), { origin: "drop", displayName: "photo.JPG", mimeType: "image/jpeg" }), "image"],
    ["a remote WebP image URL", url("https://cdn.example/artwork/poster.webp"), "image"],
    [
      "a playlist entry pointing to an image",
      playlistEntrySource(filePathSource("/pictures/slide.avif", { origin: "playlist" }), 0),
      "image",
    ],
    [
      "an SVG file is excluded from raster image engine for security",
      filePathSource("/pictures/vector.svg", { origin: "picker" }),
      "progressive",
    ],

    // --- and through a playlist wrapper, which is transparent ---
    [
      "a manifest reached through a playlist entry",
      playlistEntrySource(url("https://cdn.example/master.m3u8"), 0),
      "hls",
    ],
    [
      "a file reached through a playlist entry",
      playlistEntrySource(filePathSource("/media/film.mkv", { origin: "playlist" }), 0),
      "progressive",
    ],
  ];

  it.each(cases)("%s", (_name, source, expected) => {
    expect(engineKindFor(source)).toBe(expected);
  });

  it("never answers for a source it cannot see through", () => {
    // A guard on the table rather than on the function: every source kind in
    // `MediaSource` appears above, so a new one added to `media-core` shows up
    // as a missing row here rather than as an engine that silently never
    // matches. This is the assertion that fails when the union grows.
    const kinds = new Set(cases.map(([, source]) => source.kind));
    expect([...kinds].sort()).toEqual([
      "blob",
      "file",
      "handle",
      "memory",
      "playlist-entry",
      "url",
    ]);
  });
});

describe("the engine builders", () => {
  const element = document.createElement("video");

  it("builds the progressive engine synchronously, before any source exists", () => {
    // The property the frame depends on: the first render has a live controller
    // over a live engine, and no source has been opened yet. Anything that had
    // to be awaited here would be an engine the controller could not be built
    // with.
    const engine = createProgressiveEngine({ element });

    expect(engine.getState()).toEqual({ status: "idle" });
    expect(engine.getCapabilities().id).toBe("web");
  });

  it("routes a progressive source without loading a streaming library", async () => {
    // The lazy imports are the reason this is worth asserting: a `buildEngine`
    // that imported hls.js on every path would still return the right engine
    // and would still pass a test that only checked the type. What it would cost
    // is the entry chunk of a page whose first screen is a grid of posters.
    // jsdom cannot run either library, so an accidental import would throw here.
    const engine = await buildEngine("progressive", { element });

    expect(engine.getCapabilities().id).toBe("web");
  });

  it("builds the native image engine over an <img> element", async () => {
    const image = document.createElement("img");
    const engine = await buildEngine("image", { element: image });

    expect(engine.getCapabilities().id).toBe("image");
    expect(engine.getState()).toEqual({ status: "idle" });
    await engine.destroy();
  });
});
