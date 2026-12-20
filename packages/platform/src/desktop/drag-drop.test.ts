/**
 * What the desktop `DragDropContract` has to get right, in this order of
 * importance:
 *
 *  1. **`target` is always `"window"`.** Tauri intercepts an OS file drag before
 *     the WebView sees it, so no hit-test was ever performed and the shell's
 *     event cannot say where the files landed. Reporting `"player"` from a guess
 *     would be the adapter inventing a fact the app is supposed to decide from.
 *  2. **A document is read, and read with the right limit.** A dropped `.srt` is
 *     not playable media and is not an unsupported file — § 三十七 names it
 *     supported — so it is read through `read_text_source` using the id Rust
 *     minted, under the *subtitle* limit rather than the playlist one. Sending
 *     the wrong limit would let a 15 MiB playlist through where the parser
 *     accepts less, or refuse a legitimate subtitle.
 *  3. **A refusal is in the payload, never thrown.** A drop handler runs inside
 *     an event callback, where a throw goes nowhere a user can see and the drop
 *     simply appears to do nothing. `rejected` exists so the app can say which
 *     file and why.
 *
 * ## What is not exercised, and what is therefore not asserted
 *
 * The OS drag itself. jsdom has no `DataTransfer` carrying real files, and Tauri
 * never delivers one to the WebView anyway — the file list comes from Rust. So
 * the boundary under test is `luma://opened` with its payload, and everything
 * down to the native drag detection in `src-tauri` is unverified by this file.
 * It is recorded as NOT VERIFIED in `docs/KNOWN_LIMITATIONS.md`; a green run here says
 * the classification and the reads are right, not that dragging a file onto the
 * window works.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopDragDropAdapter } from "./drag-drop";
import { answer, FakeShell, refuse } from "./testing/bridge";
import type { DropPayload } from "../contracts/drag-drop";
import { MAX_SUBTITLE_BYTES } from "../security/limits";
import { MAX_PLAYLIST_BYTES } from "@luma/media-core";

/** One `OpenedMedia` as Rust sends it. */
function opened(name: string, path = `/mnt/films/${name}`, size = 1024) {
  return { id: `file:${name}`, path, name, size };
}

/**
 * A subscribed adapter, its shell, and everything it delivered.
 *
 * The subscription is settled before the test emits, because the shell listener
 * is attached asynchronously — see `FakeShell.settle`.
 */
async function dropping(
  shell: FakeShell,
): Promise<{ adapter: DesktopDragDropAdapter; received: DropPayload[] }> {
  const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });
  const received: DropPayload[] = [];
  adapter.subscribe((payload) => received.push(payload));
  await shell.settle();
  return { adapter, received };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a drop of playable files", () => {
  it("classifies by kind and keeps the file's name and size", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Holiday.mkv", "/mnt/films/Holiday.mkv", 4_000_000_000)]);
    await shell.settle();

    expect(received).toHaveLength(1);
    expect(received[0]?.media).toHaveLength(1);
    expect(received[0]?.media[0]).toMatchObject({ name: "Holiday.mkv", size: 4_000_000_000 });
    expect(received[0]?.media[0]?.source).toMatchObject({
      kind: "file",
      origin: "drop",
      path: "/mnt/films/Holiday.mkv",
    });
    // Nothing to read for a video, so the text command was never reached.
    expect(shell.callsTo("read_text_source")).toHaveLength(0);
  });

  it("puts audio and images with the media, not with the documents", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [
      opened("Concert.flac"),
      opened("Cover.jpg"),
      opened("Trailer.webm"),
    ]);
    await shell.settle();

    expect(received[0]?.media.map((file) => file.name)).toEqual([
      "Concert.flac",
      "Cover.jpg",
      "Trailer.webm",
    ]);
    expect(received[0]?.subtitles).toEqual([]);
    expect(received[0]?.playlists).toEqual([]);
  });

  it("reports `window`, because that is the only thing the shell knows", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Holiday.mkv")]);
    await shell.settle();

    expect(received[0]?.target).toBe("window");
  });

  it("omits `text`, rather than reporting an empty drop of it", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Holiday.mkv")]);
    await shell.settle();

    // An invented `""` would make "no text was dropped" indistinguishable from
    // "text was dropped and it was empty" — and the shell's event has no
    // clipboard flavours at all, so it is always the former.
    expect(received[0] === undefined || "text" in received[0]).toBe(false);
  });
});

describe("a drop of documents", () => {
  it("reads a subtitle by the id Rust minted, under the subtitle limit", async () => {
    const shell = new FakeShell().answersWith("read_text_source", {
      name: "Holiday.srt",
      text: "1\n00:00:01,000 --> 00:00:02,000\nHello\n",
    });
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Holiday.srt")]);
    await shell.settle();

    expect(shell.lastRequest("read_text_source")).toEqual({
      source: { id: "file:Holiday.srt" },
      maxBytes: MAX_SUBTITLE_BYTES,
    });
    expect(received[0]?.subtitles).toEqual([
      { name: "Holiday.srt", text: "1\n00:00:01,000 --> 00:00:02,000\nHello\n" },
    ]);
    expect(received[0]?.media).toEqual([]);
  });

  it("reads a playlist under the playlist limit", async () => {
    const shell = new FakeShell().answersWith("read_text_source", {
      name: "Road trip.m3u",
      text: "#EXTM3U\n#EXTINF:213,Artist - Title\n/mnt/music/a.flac\n",
    });
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Road trip.m3u")]);
    await shell.settle();

    expect(shell.lastRequest("read_text_source")["maxBytes"]).toBe(MAX_PLAYLIST_BYTES);
    expect(received[0]?.playlists).toHaveLength(1);
    expect(received[0]?.subtitles).toEqual([]);
  });

  it("keeps one document's failure from taking the others with it", async () => {
    const shell = new FakeShell().scripts("read_text_source", [
      answer({ name: "Good.srt", text: "1\n00:00:01,000 --> 00:00:02,000\nHello\n" }),
      refuse({
        kind: "oversize",
        message: "That file is larger than the 16777216 byte limit for this kind of file.",
      }),
      answer({ name: "Also good.srt", text: "2\n00:00:03,000 --> 00:00:04,000\nBye\n" }),
    ]);
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [
      opened("Good.srt"),
      opened("Huge.srt"),
      opened("Also good.srt"),
    ]);
    await shell.settle();

    // The two good subtitles arrive and the bad one is reported. A drop of three
    // files where one cannot be read must not cost the user the other two.
    expect(received[0]?.subtitles.map((file) => file.name)).toEqual(["Good.srt", "Also good.srt"]);
    expect(received[0]?.rejected).toEqual([
      {
        name: "Huge.srt",
        reason: "unreadable",
        detail: "That file is larger than the 16777216 byte limit for this kind of file.",
      },
    ]);
  });

  it("records an unreadable document without touching the media beside it", async () => {
    const shell = new FakeShell().refuses("read_text_source", {
      kind: "oversize",
      message: "That file is larger than the 16777216 byte limit for this kind of file.",
    });
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("Holiday.mkv"), opened("Huge.srt")]);
    await shell.settle();

    // The video is unaffected: a read that fails is one entry in `rejected`, not
    // the end of the drop.
    expect(received[0]?.media.map((file) => file.name)).toEqual(["Holiday.mkv"]);
    expect(received[0]?.subtitles).toEqual([]);
    expect(received[0]?.rejected).toEqual([
      {
        name: "Huge.srt",
        reason: "unreadable",
        detail: "That file is larger than the 16777216 byte limit for this kind of file.",
      },
    ]);
  });

  it("gives up on a read that never settles", async () => {
    // A real timer, advanced: the timeout is the behaviour under test, and a
    // mock that resolves it immediately would not exercise the race at all.
    vi.useFakeTimers();

    // A shell whose `read_text_source` never settles — a file on a network mount
    // that went away. `answer` resolves with a promise, and `invoke` is `async`,
    // so the call is adopted and simply never finishes.
    const shell = new FakeShell().scripts("read_text_source", [answer(new Promise(() => {}))]);
    const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });
    const received: DropPayload[] = [];
    adapter.subscribe((payload) => received.push(payload));
    await shell.settle();

    shell.emit("luma://opened", [opened("Slow.srt")]);
    await vi.advanceTimersByTimeAsync(30_001);

    // The drop is reported rather than left undelivered: an undelivered payload
    // is a drop that visibly did nothing, which is the failure `rejected` exists
    // to prevent.
    expect(received).toHaveLength(1);
    expect(received[0]?.rejected).toEqual([
      { name: "Slow.srt", reason: "unreadable", detail: "That file took too long to read." },
    ]);

    adapter.dispose();
  });
});

describe("a drop of something Luma does not open", () => {
  it("refuses it in the payload instead of throwing", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("notes.txt"), opened("Holiday.mkv")]);
    await shell.settle();

    // `unsupported-type`, and the readable file beside it is unaffected: a drop
    // of several files where one is not media should still open the others.
    expect(received[0]?.rejected).toEqual([
      {
        name: "notes.txt",
        reason: "unsupported-type",
        detail: "Luma does not open this kind of file.",
      },
    ]);
    expect(received[0]?.media.map((file) => file.name)).toEqual(["Holiday.mkv"]);
    expect(shell.callsTo("read_text_source")).toHaveLength(0);
  });

  it("keeps the drop's own order when it reports what failed", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [
      opened("a.txt"),
      opened("Film.mkv"),
      opened("b.zip"),
      opened("c.doc"),
    ]);
    await shell.settle();

    // The order a message lists them in is the order the user dropped them,
    // which is why the reads are sequential rather than concurrent.
    expect(received[0]?.rejected.map((entry) => entry.name)).toEqual(["a.txt", "b.zip", "c.doc"]);
  });

  it("still delivers a payload when every file is refused", async () => {
    const shell = new FakeShell();
    const { received } = await dropping(shell);

    shell.emit("luma://opened", [opened("a.txt")]);
    await shell.settle();

    // An empty payload is a report, not silence. Swallowing it would leave the
    // user with a drop that visibly did nothing.
    expect(received).toHaveLength(1);
    expect(received[0]?.media).toEqual([]);
    expect(received[0]?.rejected).toHaveLength(1);
  });
});

describe("the subscription", () => {
  it("attaches one shell listener and drops it with the last subscriber", async () => {
    const shell = new FakeShell();
    const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });

    const first = adapter.subscribe(() => {});
    adapter.subscribe(() => {});
    await shell.settle();
    expect(shell.listenerCount("luma://opened")).toBe(1);

    first();
    await shell.settle();
    expect(shell.listenerCount("luma://opened")).toBe(1);

    adapter.dispose();
    await shell.settle();
    expect(shell.listenerCount("luma://opened")).toBe(0);
  });

  it("delivers one payload to every subscriber", async () => {
    const shell = new FakeShell();
    const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });
    const seen: string[][] = [];
    adapter.subscribe((payload) => seen.push(payload.media.map((file) => file.name)));
    adapter.subscribe((payload) => seen.push(payload.media.map((file) => file.name)));
    await shell.settle();

    shell.emit("luma://opened", [opened("Holiday.mkv")]);
    await shell.settle();

    expect(seen).toEqual([["Holiday.mkv"], ["Holiday.mkv"]]);
  });

  it("is idempotent to dispose, and silent to a subscriber that arrives after it", async () => {
    const shell = new FakeShell();
    const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });

    adapter.dispose();
    expect(() => {
      adapter.dispose();
    }).not.toThrow();

    // A subscriber mounting after teardown gets a working unsubscribe rather
    // than an attachment that would leak past the teardown that just ran. It is
    // silent because there is no drop to miss — the adapter is gone.
    const received: DropPayload[] = [];
    const remove = adapter.subscribe((payload) => received.push(payload));
    await shell.settle();
    shell.emit("luma://opened", [opened("Holiday.mkv")]);
    await shell.settle();

    expect(received).toEqual([]);
    expect(shell.listenerCount("luma://opened")).toBe(0);
    expect(() => {
      remove();
    }).not.toThrow();
  });

  it("reports a shell that cannot deliver drops, without failing the mount", async () => {
    const shell = new FakeShell().refusesListening(new Error("no event API"));
    const adapter = new DesktopDragDropAdapter({ bridge: shell.bridge() });

    const remove = adapter.subscribe(() => {});
    await shell.settle();

    expect(() => {
      remove();
    }).not.toThrow();
    expect(shell.listenerCount("luma://opened")).toBe(0);
  });
});
