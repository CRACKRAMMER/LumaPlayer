/**
 * `classifyDrop` and the DOM half of the web drag/drop backend (§ 三十七).
 *
 * A drop is untrusted input — the bytes were chosen by whoever produced the drag,
 * which on a web page can be another origin's content — so the tests that matter
 * here are the refusals:
 *
 *  - a `javascript:` entry in `text/uri-list` must be refused *here*, before any
 *    caller could be tempted to navigate to "the thing the user dragged in";
 *  - an over-long string must be refused rather than truncated, because a
 *    truncated path or URL is a *wrong* path or URL;
 *  - a name that carries a local path must be stripped to its tail, because the
 *    payload's name is what the UI renders and a bug report may quote (§ 88);
 *  - and a refusal is a *value*, never a throw: this runs inside a DOM event,
 *    where an exception is a file that silently does nothing when dropped.
 */

import { describe, expect, it, vi } from "vitest";
import { MAX_PLAYLIST_BYTES } from "@luma/media-core";
import type { DropPayload } from "../contracts/drag-drop";
import { MAX_SUBTITLE_BYTES } from "../security/limits";
import {
  MAX_DROP_TEXT_BYTES,
  WebDragDropAdapter,
  attachDropTarget,
  classifyDrop,
  type DropDataTransferLike,
  type DropFileLike,
  type DropTargetElement,
} from "./drag-drop";

/** A `DataTransfer` with the formats a real one would report. */
function transfer(content: {
  readonly files?: readonly DropFileLike[];
  readonly text?: Readonly<Record<string, string>>;
}): DropDataTransferLike {
  const text = content.text ?? {};
  return {
    files: content.files ?? [],
    types: Object.keys(text),
    getData: (format: string) => text[format] ?? "",
  };
}

/** A file the browser handed over: a real `Blob`, so the reads are real too. */
function dropped(name: string, content: string | Uint8Array = "x"): File {
  // The bytes are copied into an `ArrayBuffer` rather than handed over as a
  // `Uint8Array`: a `Uint8Array<ArrayBufferLike>` may be backed by shared memory,
  // which `BlobPart` refuses — and the copy is what a real drop has already done.
  return new File([typeof content === "string" ? content : content.slice().buffer], name);
}

/** A payload from another process: the shape but not a `Blob`. See `isBlobBacked`. */
function payloadOnly(name: string, size: number): DropFileLike {
  return { name, size, slice: () => new Blob([]) };
}

/** A payload as the app receives it, for the subscriber tests. */
function emptyPayload(target: "window" | "player"): DropPayload {
  return { target, media: [], subtitles: [], playlists: [], rejected: [] };
}

describe("classifyDrop — media", () => {
  it("takes a video from a file, marked as having come from a drop", async () => {
    const payload = await classifyDrop(transfer({ files: [dropped("Episode 1.mkv")] }), "window");

    expect(payload.target).toBe("window");
    expect(payload.rejected).toEqual([]);
    expect(payload.media).toHaveLength(1);
    const picked = payload.media[0];
    expect(picked?.name).toBe("Episode 1.mkv");
    // The origin is what tells history and resume which gesture produced the
    // source, so it is part of the contract rather than bookkeeping.
    expect(picked?.source.origin).toBe("drop");
    expect(picked?.source.kind).toBe("blob");
  });

  it("carries the drop's own target, which the app reads rather than interprets", async () => {
    const payload = await classifyDrop(transfer({ files: [dropped("a.mp3")] }), "player");
    expect(payload.target).toBe("player");
    expect(payload.media[0]?.source.kind).toBe("blob");
  });

  it("refuses an item with no data behind it, rather than yielding an unopenable row", async () => {
    // The desktop's IPC payload is a plain record with no `Blob`: it has the
    // shape of a file and no bytes. A row built from it would fail at playback,
    // with a worse message than this one.
    const payload = await classifyDrop(transfer({ files: [payloadOnly("a.mkv", 10)] }), "window");
    expect(payload.media).toEqual([]);
    expect(payload.rejected).toEqual([
      { name: "a.mkv", reason: "unreadable", detail: "The dropped item carried no data." },
    ]);
  });

  it("refuses a type Luma does not know, and names the extension in the detail", async () => {
    const payload = await classifyDrop(
      transfer({ files: [dropped("budget.xlsx"), dropped("notes.txt")] }),
      "window",
    );
    expect(payload.media).toEqual([]);
    expect(payload.rejected.map((entry) => entry.reason)).toEqual([
      "unsupported-type",
      "unsupported-type",
    ]);
    // A name and a reason, so the app can say "Luma does not know what a .xlsx
    // file is" — never a path (§ 88).
    expect(payload.rejected[0]?.detail).toContain("xlsx");
  });
});

describe("classifyDrop — text kinds", () => {
  it("takes a subtitle as text", async () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n";
    const payload = await classifyDrop(transfer({ files: [dropped("Episode 1.vtt", vtt)] }), "player");
    expect(payload.subtitles).toEqual([{ name: "Episode 1.vtt", text: vtt }]);
    expect(payload.media).toEqual([]);
  });

  it("takes a playlist as text", async () => {
    const m3u = "#EXTM3U\n#EXTINF:1,One\na.mkv\n";
    const payload = await classifyDrop(transfer({ files: [dropped("Mix.m3u", m3u)] }), "window");
    expect(payload.playlists).toEqual([{ name: "Mix.m3u", text: m3u }]);
  });

  it("classifies from the bytes, so a .mkv that is really a playlist is a playlist", async () => {
    // `.m3u8` is both a playlist and an HLS manifest, and a file's extension is
    // whatever its author called it. `media-core.classifyBytes` owns that
    // decision; this function only decides which reader to apply to the answer.
    const payload = await classifyDrop(
      transfer({ files: [dropped("Episode 1.mkv", "#EXTM3U\n#EXT-X-VERSION:3\n")] }),
      "window",
    );
    expect(payload.media).toEqual([]);
    expect(payload.playlists).toHaveLength(1);
    expect(payload.playlists[0]?.name).toBe("Episode 1.mkv");
  });

  it("refuses an oversized subtitle instead of truncating it", async () => {
    // The size is a number the source reports; the cap is what holds. A
    // truncated subtitle is a *wrong* subtitle, and the parse would succeed with
    // wrong timing data.
    const payload = await classifyDrop(
      transfer({ files: [payloadOnly("Episode 1.srt", MAX_SUBTITLE_BYTES + 1)] }),
      "window",
    );
    expect(payload.subtitles).toEqual([]);
    expect(payload.rejected).toEqual([
      {
        name: "Episode 1.srt",
        reason: "oversize",
        detail: "The file is larger than Luma will read.",
      },
    ]);
  });

  it("bounds a playlist read by the parser's own limit", async () => {
    // Reading past what `parsePlaylist` accepts would only move the refusal
    // later, and the two limits would then be two numbers called "the playlist
    // limit".
    expect(MAX_PLAYLIST_BYTES).toBeLessThan(MAX_SUBTITLE_BYTES);
    const payload = await classifyDrop(
      transfer({ files: [payloadOnly("Mix.m3u", MAX_PLAYLIST_BYTES + 1)] }),
      "window",
    );
    expect(payload.playlists).toEqual([]);
    expect(payload.rejected[0]?.reason).toBe("oversize");
  });

  it("refuses a file it cannot read rather than dropping it silently", async () => {
    const unreadable: DropFileLike = {
      name: "Episode 1.srt",
      size: 10,
      slice: () => {
        throw new DOMException("Permission denied.", "NotReadableError");
      },
    };
    const payload = await classifyDrop(transfer({ files: [unreadable] }), "window");
    expect(payload.rejected).toEqual([
      { name: "Episode 1.srt", reason: "unreadable", detail: "The file could not be read." },
    ]);
  });
});

describe("classifyDrop — links", () => {
  it("refuses a javascript: entry instead of handing it to a caller", async () => {
    // The case this whole path exists for. On a page, "the thing the user
    // dragged in" is content from another origin, and navigating to a
    // `javascript:` URL executes its script in Luma's own origin.
    const payload = await classifyDrop(
      transfer({ text: { "text/uri-list": "javascript:alert(1)\r\n" } }),
      "window",
    );
    expect(payload.text).toBeUndefined();
    expect(payload.rejected).toHaveLength(1);
    expect(payload.rejected[0]?.reason).toBe("blocked-scheme");
    expect(payload.rejected[0]?.detail).toBe("Luma opens http and https links only.");
    // `SecurityRefusal`'s own rule reaches here: the entry is refused by the same
    // guard `openExternal` and the OS launch arguments use, so there is no
    // second, weaker parser for dragged links.
  });

  it("accepts an http or https entry, and passes the first one on as the drop's text", async () => {
    const payload = await classifyDrop(
      transfer({
        text: {
          "text/uri-list": "# a comment\r\n\r\nhttps://example.com/a.m3u8\r\nhttps://example.com/b\r\n",
        },
      }),
      "window",
    );
    expect(payload.text).toBe("https://example.com/a.m3u8");
    expect(payload.rejected).toEqual([]);
  });

  it("reports a blocked scheme even when text/plain wins, rather than hiding it", async () => {
    // A plausible-looking plain text must not bury the fact that the drop also
    // carried a `javascript:` link: the app decides what to do with both, and it
    // cannot decide about something it was not told.
    const payload = await classifyDrop(
      transfer({
        text: { "text/uri-list": "javascript:alert(1)\r\n", "text/plain": "Episode 1.mkv" },
      }),
      "window",
    );
    expect(payload.text).toBe("Episode 1.mkv");
    expect(payload.rejected.map((entry) => entry.reason)).toEqual(["blocked-scheme"]);
  });

  it("prefers text/plain, which is what a file manager or a selection produces", async () => {
    const payload = await classifyDrop(
      transfer({ text: { "text/uri-list": "https://example.com/x", "text/plain": "/movies/a.mkv" } }),
      "window",
    );
    expect(payload.text).toBe("/movies/a.mkv");
  });

  it("refuses an over-long string rather than truncating it", async () => {
    // There is no `Blob.size` to consult first — `getData` returns the finished
    // string — so the cap *is* the check. A truncated URL is a wrong URL, and a
    // truncated path is a wrong path.
    const oversized = "a".repeat(MAX_DROP_TEXT_BYTES + 1);
    const payload = await classifyDrop(transfer({ text: { "text/plain": oversized } }), "window");
    expect(payload.text).toBeUndefined();
    expect(payload.rejected.map((entry) => entry.reason)).toEqual(["oversize"]);

    // One byte under: a cap that refused everything near it would be a different
    // bug, so the boundary is asserted from both sides.
    const atTheLimit = await classifyDrop(
      transfer({ text: { "text/plain": "a".repeat(MAX_DROP_TEXT_BYTES) } }),
      "window",
    );
    expect(atTheLimit.text).toHaveLength(MAX_DROP_TEXT_BYTES);
  });

  it("counts bytes rather than characters, because the limit is what the tab holds", async () => {
    // A string of multi-byte characters is longer than its `.length` says.
    const multiByte = "é".repeat(MAX_DROP_TEXT_BYTES / 2 + 1);
    expect(multiByte.length).toBeLessThanOrEqual(MAX_DROP_TEXT_BYTES);
    const payload = await classifyDrop(transfer({ text: { "text/plain": multiByte } }), "window");
    expect(payload.text).toBeUndefined();
  });

  it("does not ask for a format the transfer says it does not have", async () => {
    // `getData` on an absent format returns `""`, which is indistinguishable
    // from an empty drop — the `types` check is what keeps "the user dropped
    // nothing" apart from "the user dropped an empty string".
    const asked: string[] = [];
    const dataTransfer: DropDataTransferLike = {
      files: [],
      types: [],
      getData: (format: string) => {
        asked.push(format);
        return "https://example.com/x";
      },
    };
    const payload = await classifyDrop(dataTransfer, "window");
    expect(payload.text).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("refuses a bare path in the uri-list, which would be resolved against the app's origin", async () => {
    const payload = await classifyDrop(transfer({ text: { "text/uri-list": "index.html" } }), "window");
    expect(payload.text).toBeUndefined();
    expect(payload.rejected[0]?.reason).toBe("blocked-scheme");
  });

  it("refuses a URL with embedded credentials, and does not carry them into the payload", async () => {
    const payload = await classifyDrop(
      transfer({ text: { "text/uri-list": "https://ana:hunter2@example.com/x" } }),
      "window",
    );
    expect(payload.text).toBeUndefined();
    expect(payload.rejected[0]?.reason).toBe("blocked-scheme");
    // § 88: the rejection carries the redacted location, so the password is not
    // in the payload a screen renders or a report quotes.
    expect(JSON.stringify(payload)).not.toContain("hunter2");
    expect(JSON.stringify(payload)).not.toContain("ana");
  });
});

describe("classifyDrop — names", () => {
  it("strips a path out of a name, which is what the UI renders and a report quotes", async () => {
    // A real `File.name` is already a bare filename, but the structural type
    // admits anything and a drop is untrusted input: a payload carrying an
    // absolute path in `name` would put a local path into a field § 88 forbids.
    const payload = await classifyDrop(
      transfer({
        files: [
          payloadOnly("/home/ana/Private/holiday.mkv", 1),
          payloadOnly("C:\\Users\\ana\\a.mkv", 1),
        ],
      }),
      "window",
    );
    expect(payload.rejected.map((entry) => entry.name)).toEqual(["holiday.mkv", "a.mkv"]);
    expect(JSON.stringify(payload)).not.toContain("/home/ana");
    expect(JSON.stringify(payload)).not.toContain("Users");
  });

  it("falls back to a redacted name when there is no tail to take", async () => {
    // A name that is only a directory (`/home/ana/private/`) has no tail, so the
    // redaction is what keeps the path out of the payload.
    const nameless = await classifyDrop(
      transfer({ files: [{ size: 1, slice: () => new Blob([]), name: "/home/ana/private/" }] }),
      "window",
    );
    expect(nameless.rejected[0]?.name).not.toContain("ana");
    expect(nameless.rejected[0]?.name).not.toContain("private");
  });

  it("never throws, whatever the payload contains", async () => {
    // A throw inside a drop handler is a file that does nothing when dropped,
    // with nothing shown to the user — so every refusal is a value.
    const broken: DropFileLike = {
      name: "/",
      size: 0,
      slice: () => {
        throw new Error("boom");
      },
    };
    await expect(classifyDrop(transfer({ files: [broken] }), "window")).resolves.toBeDefined();
    await expect(
      classifyDrop(transfer({ files: [{ name: "x" } as unknown as DropFileLike] }), "window"),
    ).resolves.toBeDefined();
  });
});

// --- The DOM half ----------------------------------------------------------

/** An element that records its listeners, so the lifecycle can be asserted. */
function fakeElement(): DropTargetElement & {
  readonly listeners: Map<string, (event: unknown) => void>;
  removed: number;
} {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    listeners,
    removed: 0,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type, listener) {
      this.removed += 1;
      if (listeners.get(type) === listener) listeners.delete(type);
    },
  };
}

describe("attachDropTarget", () => {
  it("prevents the browser's own handling of a drag, which is load-bearing", () => {
    // Without `preventDefault()` on `dragover` the element is not a drop target,
    // no `drop` event fires, and the browser navigates to the file — away from
    // the app.
    const element = fakeElement();
    attachDropTarget(element, "window", () => undefined);

    const event = { preventDefault: vi.fn(), dataTransfer: { dropEffect: "none" } };
    element.listeners.get("dragover")?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.dataTransfer.dropEffect).toBe("copy");
  });

  it("delivers a classified payload to the sink", async () => {
    const element = fakeElement();
    const delivered: string[] = [];
    attachDropTarget(element, "player", (payload) => delivered.push(payload.target));

    element.listeners.get("drop")?.({
      preventDefault: () => undefined,
      dataTransfer: transfer({ files: [dropped("Episode 1.mkv")] }),
    });
    // The classification is async — reading the file's prefix — and nothing
    // awaits the event, so the assertion waits for it to land.
    await vi.waitFor(() => expect(delivered).toEqual(["player"]));
  });

  it("survives a drop with no dataTransfer, which a synthetic event produces", () => {
    const element = fakeElement();
    attachDropTarget(element, "window", () => undefined);
    expect(() => element.listeners.get("drop")?.({ preventDefault: () => undefined })).not.toThrow();
    expect(() => element.listeners.get("drop")?.({})).not.toThrow();
  });

  it("returns a detach that removes both listeners", () => {
    const element = fakeElement();
    const detach = attachDropTarget(element, "window", () => undefined);
    expect([...element.listeners.keys()].sort()).toEqual(["dragover", "drop"]);

    detach();
    expect(element.listeners.size).toBe(0);
    expect(element.removed).toBe(2);
  });
});

describe("WebDragDropAdapter", () => {
  it("delivers to every subscriber, and isolates one that throws", () => {
    // A subscriber that throws must not stop the others: the user would see a
    // drop that visibly does nothing, which is the failure this isolation
    // exists to prevent. It is *reported* rather than swallowed, so the test
    // watches the runtime's own error channel.
    const reported: unknown[] = [];
    vi.stubGlobal("reportError", (error: unknown) => reported.push(error));
    const adapter = new WebDragDropAdapter();
    const seen: string[] = [];
    const boom = new Error("subscriber failed");

    try {
      adapter.subscribe(() => {
        throw boom;
      });
      adapter.subscribe((payload) => seen.push(payload.target));
      adapter.emit(emptyPayload("window"));

      expect(seen).toEqual(["window"]);
      expect(reported).toEqual([boom]);
    } finally {
      adapter.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("unsubscribes idempotently, so a strict-mode double cleanup is a no-op", () => {
    const adapter = new WebDragDropAdapter();
    const seen: string[] = [];
    const unsubscribe = adapter.subscribe((payload) => seen.push(payload.target));

    unsubscribe();
    unsubscribe();
    adapter.emit(emptyPayload("window"));
    expect(seen).toEqual([]);

    // The reason idempotence matters: a *later* subscription holding the same
    // function must survive the first one's second cleanup, or a remount
    // silently loses its handler.
    const later = adapter.subscribe((payload) => seen.push(payload.target));
    unsubscribe();
    adapter.emit(emptyPayload("window"));
    expect(seen).toEqual(["window"]);

    later();
    adapter.emit(emptyPayload("player"));
    expect(seen).toEqual(["window"]);
    adapter.dispose();
  });

  it("re-attaching releases the previous binding, and dispose releases everything", () => {
    const first = fakeElement();
    const second = fakeElement();
    const adapter = new WebDragDropAdapter();

    adapter.attach(first, "window");
    expect(first.listeners.size).toBe(2);

    adapter.attach(second, "window");
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(2);

    adapter.dispose();
    expect(second.listeners.size).toBe(0);
    // Idempotent, like every teardown path in this package: a strict-mode
    // effect runs its cleanup twice and the second call must not throw.
    expect(() => adapter.dispose()).not.toThrow();
    expect(() => adapter.attach(undefined, "window")()).not.toThrow();
  });
});
