import { describe, expect, it } from "vitest";
import { MediaError } from "./errors";
import {
  type FileSystemFileHandleLike,
  type MediaSource,
  blobSource,
  directPlaybackUrl,
  fileHandleSource,
  filePathSource,
  hasDirectUrl,
  isAllowedMediaUrl,
  isLoadableInBrowser,
  isLocalSource,
  isRemoteSource,
  mediaIdentity,
  memorySource,
  playlistEntrySource,
  resolveTarget,
  sourceLocation,
  urlSource,
} from "./source";

/** A minimal `FileSystemFileHandle` stand-in; only `name` is read by the source. */
function handleNamed(name: string): FileSystemFileHandleLike {
  return {
    kind: "file",
    name,
    getFile: () => Promise.resolve(new File([""], name)),
  };
}

describe("filePathSource", () => {
  it("derives an id from the path so every entry point agrees", () => {
    // The same file opened from the library, from a drop and from the OS must
    // resolve to one history entry, or "resume where you left off" breaks.
    const fromPicker = filePathSource("/media/film.mkv", { origin: "picker" });
    const fromDrop = filePathSource("/media/film.mkv", { origin: "drop" });

    expect(fromPicker.id).toBe(fromDrop.id);
    expect(fromPicker.origin).not.toBe(fromDrop.origin);
  });

  it("derives the display name and extension from the path", () => {
    const source = filePathSource("/media/Films/Blade Runner.mkv", { origin: "picker" });

    expect(source.displayName).toBe("Blade Runner.mkv");
    expect(source.extension).toBe("mkv");
    expect(source.scheme).toBe("file");
  });

  it("reads a Windows path's basename", () => {
    const source = filePathSource("C:\\Media\\film.mkv", { origin: "external" });

    expect(source.displayName).toBe("film.mkv");
    expect(source.extension).toBe("mkv");
  });

  it("keeps the optional metadata it was given and omits what it was not", () => {
    const source = filePathSource("/a/b.mkv", { origin: "library", size: 100, libraryId: "lib-1" });

    expect(source.size).toBe(100);
    expect(source.libraryId).toBe("lib-1");
    expect(source).not.toHaveProperty("modifiedAt");
  });
});

describe("urlSource", () => {
  it("classifies https and http", () => {
    expect(urlSource("https://example/film.mp4", { origin: "url" }).scheme).toBe("https");
    expect(urlSource("http://example/film.mp4", { origin: "url" }).scheme).toBe("http");
  });

  it("infers HLS and DASH from the path", () => {
    expect(urlSource("https://example/master.m3u8", { origin: "url" }).stream).toBe("hls");
    expect(urlSource("https://example/manifest.mpd", { origin: "url" }).stream).toBe("dash");
  });

  it("prefers a format query parameter over the path", () => {
    // Format-negotiated endpoints do this, and the parameter is the more
    // specific signal — a `.mp4` path with `format=m3u8` is really HLS.
    expect(urlSource("https://example/watch?id=1&format=hls", { origin: "url" }).stream).toBe(
      "hls",
    );
    expect(urlSource("https://example/film.mp4?format=mpd", { origin: "url" }).stream).toBe("dash");
  });

  it("leaves stream undefined for an ordinary file", () => {
    expect(urlSource("https://example/film.mp4", { origin: "url" }).stream).toBeUndefined();
  });

  it("derives a display name from the last path segment", () => {
    expect(urlSource("https://example/a/b/film.mp4", { origin: "url" }).displayName).toBe(
      "film.mp4",
    );
    expect(urlSource("https://example/", { origin: "url" }).displayName).toBe("example");
  });

  it("decodes a percent-encoded name", () => {
    expect(urlSource("https://example/My%20Film.mp4", { origin: "url" }).displayName).toBe(
      "My Film.mp4",
    );
  });

  it("refuses a javascript: URL rather than labelling it http", () => {
    // §67: never execute javascript:. Classifying it as "http" is how a scheme
    // check gets bypassed downstream, so it is refused at construction.
    expect(() => urlSource("javascript:alert(1)", { origin: "url" })).toThrow(MediaError);

    try {
      urlSource("javascript:alert(1)", { origin: "url" });
    } catch (error) {
      expect(error).toBeInstanceOf(MediaError);
      expect((error as MediaError).kind).toBe("unsupported-format");
      expect((error as MediaError).retryable).toBe(false);
    }
  });

  it("refuses the other schemes that are not media transports", () => {
    for (const url of [
      "data:text/html,<script>x</script>",
      "file:///etc/passwd",
      "vbscript:x",
      "ftp://host/x.mp3",
    ]) {
      expect(() => urlSource(url, { origin: "url" }), url).toThrow(MediaError);
    }
  });

  it("rejects network paths even when a backslash would be normalized by the browser", () => {
    for (const path of ["//host/clip", "/\\host/clip", "\\/host/clip", "\\\\host/clip"]) {
      expect(isAllowedMediaUrl(path)).toBe(false);
      expect(() => urlSource(path, { origin: "url" })).toThrow(MediaError);
    }
  });

  it("accepts a relative URL, which carries no scheme", () => {
    const source = urlSource("media/film.m3u8", { origin: "url" });

    expect(source.scheme).toBe("http");
    expect(source.stream).toBe("hls");
  });

  it("does not mistake a Windows drive letter for a scheme", () => {
    // `C:\Media\x.mp4` matches `^[a-z]+:` and would be refused as scheme "c:".
    expect(isAllowedMediaUrl("C:\\Media\\film.mkv")).toBe(true);
    expect(isAllowedMediaUrl("https://example/x")).toBe(true);
    expect(isAllowedMediaUrl("JavaScript:alert(1)")).toBe(false);
  });
});

describe("blobSource", () => {
  it("uses the file name and size", () => {
    const file = new File(["hello"], "song.mp3", { type: "audio/mpeg", lastModified: 1234 });
    const source = blobSource(file, { origin: "drop" });

    expect(source.name).toBe("song.mp3");
    expect(source.size).toBe(5);
    expect(source.mimeType).toBe("audio/mpeg");
    expect(source.extension).toBe("mp3");
    expect(source.modifiedAt).toBe(1234);
  });

  it("distinguishes two files of the same name with different contents", () => {
    // Replacing a file with a different one of the same name must not inherit
    // the old resume position.
    const first = blobSource(new File(["a"], "film.mkv", { lastModified: 1 }), { origin: "drop" });
    const second = blobSource(new File(["bb"], "film.mkv", { lastModified: 1 }), {
      origin: "drop",
    });

    expect(first.id).not.toBe(second.id);
  });

  it("falls back to a placeholder name for an unnamed blob", () => {
    expect(blobSource(new Blob(["x"]), { origin: "drop" }).name).toBe("Untitled");
    expect(blobSource(new Blob(["x"]), { origin: "drop", displayName: "Clip" }).name).toBe("Clip");
  });
});

describe("fileHandleSource", () => {
  it("takes the name from the handle", () => {
    const source = fileHandleSource(handleNamed("film.mkv"), { origin: "picker" });

    expect(source.kind).toBe("handle");
    expect(source.scheme).toBe("handle");
    expect(source.extension).toBe("mkv");
  });
});

describe("memorySource", () => {
  it("carries the bytes and the byte length", () => {
    const source = memorySource(new Uint8Array([1, 2, 3]), {
      origin: "library",
      displayName: "clip.mp4",
    });

    expect(source.size).toBe(3);
    expect(source.kind).toBe("memory");
    expect(source.extension).toBe("mp4");
  });
});

describe("playlistEntrySource", () => {
  it("keeps its own id while sharing the target's identity", () => {
    // Two rows in the queue for the same file, one history entry.
    const target = filePathSource("/media/song.flac", { origin: "picker" });
    const first = playlistEntrySource(target, 0);
    const second = playlistEntrySource(target, 1);

    expect(first.id).not.toBe(second.id);
    expect(mediaIdentity(first)).toBe(mediaIdentity(second));
    expect(mediaIdentity(first)).toBe(target.id);
  });

  it("prefers an explicit title and falls back to the file name", () => {
    const target = filePathSource("/media/song.flac", { origin: "picker" });

    expect(playlistEntrySource(target, 0, { title: "  Track One  " }).title).toBe("Track One");
    expect(playlistEntrySource(target, 0, { title: "   " }).title).toBe("song.flac");
    expect(playlistEntrySource(target, 0).title).toBe("song.flac");
  });

  it("carries the artist and duration through", () => {
    const target = filePathSource("/media/song.flac", { origin: "picker" });
    const entry = playlistEntrySource(target, 0, { artist: "Someone", durationSeconds: 213 });

    expect(entry.artist).toBe("Someone");
    expect(entry.durationSeconds).toBe(213);
  });

  it("inherits the target's size", () => {
    const target = filePathSource("/media/song.flac", { origin: "picker", size: 42 });
    expect(playlistEntrySource(target, 0).size).toBe(42);
  });
});

describe("resolveTarget", () => {
  it("unwraps nested playlist entries to the real source", () => {
    const target = urlSource("https://example/x.mp4", { origin: "url" });
    const entry = playlistEntrySource(target, 0);
    const nested = playlistEntrySource(entry, 0);

    expect(resolveTarget(entry)).toBe(target);
    expect(resolveTarget(nested)).toBe(target);
  });

  it("returns a source that is not a playlist entry unchanged", () => {
    const source = filePathSource("/a.mkv", { origin: "picker" });
    expect(resolveTarget(source)).toBe(source);
  });
});

describe("source classification", () => {
  const url = urlSource("https://example/x.mp4", { origin: "url" });
  const file = filePathSource("/media/x.mkv", { origin: "picker" });
  const blob = blobSource(new Blob(["x"]), { origin: "drop" });
  const memory = memorySource(new Uint8Array(1), { origin: "library", displayName: "x.mp4" });
  const handle = fileHandleSource(handleNamed("x.mkv"), { origin: "picker" });

  it("separates local sources from remote ones", () => {
    for (const source of [file, blob, memory, handle]) {
      expect(isLocalSource(source), source.kind).toBe(true);
      expect(isRemoteSource(source), source.kind).toBe(false);
    }
    expect(isRemoteSource(url)).toBe(true);
    expect(isLocalSource(url)).toBe(false);
  });

  it("classifies through a playlist wrapper", () => {
    expect(isLocalSource(playlistEntrySource(file, 0))).toBe(true);
    expect(isRemoteSource(playlistEntrySource(url, 0))).toBe(true);
  });

  it("reports only the browser-loadable sources as loadable without a shell", () => {
    // A path or a raw handle needs the desktop shell; a blob or an object URL
    // does not.
    expect(isLoadableInBrowser(url)).toBe(true);
    expect(isLoadableInBrowser(blob)).toBe(true);
    expect(isLoadableInBrowser(memory)).toBe(true);
    expect(isLoadableInBrowser(file)).toBe(false);
    expect(isLoadableInBrowser(handle)).toBe(false);
  });
});

describe("directPlaybackUrl", () => {
  it("hands back the URL when there is one", () => {
    const source = urlSource("https://example/x.mp4", { origin: "url" });
    expect(directPlaybackUrl(source)).toBe("https://example/x.mp4");
    expect(hasDirectUrl(source)).toBe(true);
  });

  it("returns undefined for sources that need preparation first", () => {
    // A blob needs an object URL the engine creates and revokes; a path needs a
    // platform adapter. Callers must handle undefined rather than assume.
    const sources: MediaSource[] = [
      blobSource(new Blob(["x"]), { origin: "drop" }),
      memorySource(new Uint8Array(1), { origin: "library", displayName: "x.mp4" }),
      filePathSource("/media/x.mkv", { origin: "picker" }),
      fileHandleSource(handleNamed("x.mkv"), { origin: "picker" }),
    ];

    for (const source of sources) {
      expect(directPlaybackUrl(source), source.kind).toBeUndefined();
      expect(hasDirectUrl(source), source.kind).toBe(false);
    }
  });

  it("resolves through a playlist entry", () => {
    const source = urlSource("https://example/x.mp4", { origin: "url" });
    expect(directPlaybackUrl(playlistEntrySource(source, 3))).toBe("https://example/x.mp4");
  });
});

describe("sourceLocation", () => {
  it("gives a path for a file and a URL for a URL", () => {
    expect(sourceLocation(filePathSource("/media/x.mkv", { origin: "picker" }))).toBe(
      "/media/x.mkv",
    );
    expect(sourceLocation(urlSource("https://example/x.mp4", { origin: "url" }))).toBe(
      "https://example/x.mp4",
    );
  });

  it("gives a name for a blob or a handle", () => {
    expect(sourceLocation(blobSource(new File(["x"], "a.mp4"), { origin: "drop" }))).toBe("a.mp4");
    expect(sourceLocation(fileHandleSource(handleNamed("b.mkv"), { origin: "picker" }))).toBe(
      "b.mkv",
    );
  });

  it("never throws for any variant", () => {
    const sources: MediaSource[] = [
      filePathSource("/a", { origin: "picker" }),
      urlSource("https://e/x", { origin: "url" }),
      blobSource(new Blob(["x"]), { origin: "drop" }),
      memorySource(new Uint8Array(1), { origin: "library", displayName: "m.mp4" }),
      fileHandleSource(handleNamed("h"), { origin: "picker" }),
      playlistEntrySource(urlSource("https://e/y", { origin: "url" }), 0),
    ];

    for (const source of sources) {
      expect(typeof sourceLocation(source), source.kind).toBe("string");
    }
  });
});
