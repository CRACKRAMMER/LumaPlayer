/**
 * What a drop means (§ 三十七).
 *
 * `interpretDrop` is pure, so it is tested directly — no component, no
 * `DataTransfer`, no mounted platform adapter. That matters more than it looks:
 * the cases worth testing here are the ones where a drop is *partly* usable (a
 * video and a `.m3u8` and a `.srt` dragged out of one folder), and those are
 * exactly the cases a test that has to construct three real `File` objects and
 * dispatch a `DragEvent` does not get written for.
 *
 * The payloads below are the shape `@luma/platform`'s `DragDropContract`
 * produces, built by hand. What is under test is the decision, not the
 * classification: the platform's own tests cover reading the bytes.
 */

import { memorySource } from "@luma/media-core";
import type { DropPayload, PickedFile, PickedPlaylist, PickedSubtitle } from "@luma/platform";
import type { RejectedDrop } from "@luma/platform";
import { describe, expect, it } from "vitest";

import { interpretDrop } from "./use-drops";

function file(name: string): PickedFile {
  // A memory source rather than a file path: the web build cannot open a path,
  // and a test that used one would be describing a drop the browser never
  // produces. `memorySource` needs bytes only for their length.
  const source = memorySource(new Uint8Array(8), {
    origin: "drop",
    displayName: name,
  });
  return { source, name };
}

function subtitle(name: string, text = "WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n"): PickedSubtitle {
  return { name, text };
}

function playlist(name: string, text = "#EXTM3U\n"): PickedPlaylist {
  return { name, text };
}

function payload(overrides: Partial<DropPayload> = {}): DropPayload {
  return { target: "window", media: [], subtitles: [], playlists: [], rejected: [], ...overrides };
}

/** Nothing playing, unless a test says otherwise. */
const IDLE = { playing: false };
const PLAYING = { playing: true };

describe("interpretDrop", () => {
  it("opens the first file of a multi-file drop and queues the rest, in order", () => {
    const outcome = interpretDrop(
      payload({ media: [file("a.mkv"), file("b.mkv"), file("c.mkv")] }),
      IDLE,
    );

    expect(outcome.open?.name).toBe("a.mkv");
    expect(outcome.queue.map((entry) => entry.name)).toEqual(["b.mkv", "c.mkv"]);
    expect(outcome.notices).toEqual([]);
  });

  it("opens the first file whether or not something was already playing", () => {
    // The rule is deliberately the same in both cases. A drop that sometimes
    // opens and sometimes only queues would mean the user has to know what was
    // already on screen before they can predict what their drag does.
    const dropped = payload({ media: [file("a.mkv"), file("b.mkv")] });

    expect(interpretDrop(dropped, IDLE)).toEqual(interpretDrop(dropped, PLAYING));
  });

  it("leaves the queue empty for a single file", () => {
    const outcome = interpretDrop(payload({ media: [file("a.mkv")] }), IDLE);

    expect(outcome.open?.name).toBe("a.mkv");
    expect(outcome.queue).toEqual([]);
  });

  it("asks for nothing when the drop carried nothing", () => {
    // A drag of a text selection, or a file type the platform silently dropped.
    // `open` is absent rather than undefined-valued, which is what lets the app
    // tell "open this" from "open nothing" without a second flag.
    const outcome = interpretDrop(payload(), IDLE);

    expect(outcome).not.toHaveProperty("open");
    expect(outcome.queue).toEqual([]);
    expect(outcome.subtitles).toEqual([]);
    expect(outcome.notices).toEqual([]);
  });

  it("attaches a dropped subtitle when something is playing", () => {
    const outcome = interpretDrop(payload({ subtitles: [subtitle("a.srt")] }), PLAYING);

    expect(outcome.subtitles.map((entry) => entry.name)).toEqual(["a.srt"]);
    expect(outcome).not.toHaveProperty("open");
    expect(outcome.notices).toEqual([]);
  });

  it("reports a dropped subtitle when nothing is playing rather than holding it", () => {
    // § 三十七's example is a subtitle dropped *onto a playing video*. With no
    // video there is no "onto", and putting the file in a slot that will be
    // destroyed the moment the next thing opens is worse than saying so.
    const outcome = interpretDrop(payload({ subtitles: [subtitle("a.srt")] }), IDLE);

    expect(outcome.subtitles).toEqual([]);
    expect(outcome.notices).toHaveLength(1);
    expect(outcome.notices[0]?.name).toBe("a.srt");
    expect(outcome.notices[0]?.detail).toMatch(/open something first/i);
  });

  it("carries a subtitle dropped alongside media, and does not report it", () => {
    // Dragging a video and its subtitle out of a folder together is one gesture
    // selecting two files, and it should behave like two: play the video, load
    // the subtitle. The subtitle is not "attached to nothing" here — the media
    // in the same payload is what it attaches to.
    const outcome = interpretDrop(
      payload({ media: [file("a.mkv")], subtitles: [subtitle("a.srt")] }),
      IDLE,
    );

    expect(outcome.open?.name).toBe("a.mkv");
    expect(outcome.subtitles.map((entry) => entry.name)).toEqual(["a.srt"]);
    expect(outcome.notices).toEqual([]);
  });

  it("refuses a playlist with a reason, and still opens the media beside it", () => {
    const outcome = interpretDrop(
      payload({ media: [file("a.mkv")], playlists: [playlist("mix.m3u")] }),
      IDLE,
    );

    expect(outcome.open?.name).toBe("a.mkv");
    expect(outcome.notices).toHaveLength(1);
    expect(outcome.notices[0]?.name).toBe("mix.m3u");
    // The refusal has to say *why*, because the web build's answer is not
    // obvious: the file is perfectly valid, and it is the browser that cannot
    // read it. A silent drop here reads as a bug in Luma.
    expect(outcome.notices[0]?.detail).toMatch(/desktop build/i);
  });

  it("names every refused object, with the platform's own words when it has them", () => {
    const rejected: readonly RejectedDrop[] = [
      { name: "clip.wmv", reason: "unsupported-type" },
      { name: "huge.mkv", reason: "oversize", detail: "This file is 41 GB." },
      { name: "evil.html", reason: "blocked-scheme" },
      { name: "locked.mkv", reason: "unreadable" },
    ];

    const outcome = interpretDrop(payload({ rejected }), IDLE);

    expect(outcome.notices.map((notice) => notice.name)).toEqual([
      "clip.wmv",
      "huge.mkv",
      "evil.html",
      "locked.mkv",
    ]);
    // The specific sentence wins where the backend produced one; the table is
    // the fallback, not the override.
    expect(outcome.notices[1]?.detail).toBe("This file is 41 GB.");
    // And the fallbacks are distinct — four reasons that all read the same
    // would be a table that is not doing anything.
    const fallbacks = [0, 2, 3].map((index) => outcome.notices[index]?.detail);
    expect(new Set(fallbacks).size).toBe(3);
    for (const detail of fallbacks) expect(detail).toBeTruthy();
  });

  it("reports everything wrong with one drop, not just the first thing", () => {
    // Twelve files dragged out of a folder where one is too big, one is a
    // playlist and one is an unsupported type. Reporting the first and stopping
    // would mean three separate drags to learn three facts.
    const outcome = interpretDrop(
      payload({
        media: [file("a.mkv")],
        playlists: [playlist("mix.m3u"), playlist("other.m3u")],
        rejected: [
          { name: "huge.mkv", reason: "oversize" },
          { name: "clip.wmv", reason: "unsupported-type" },
        ],
      }),
      IDLE,
    );

    expect(outcome.open?.name).toBe("a.mkv");
    expect(outcome.notices.map((notice) => notice.name)).toEqual([
      "huge.mkv",
      "clip.wmv",
      "mix.m3u",
      "other.m3u",
    ]);
  });

  it("accepts dropped playlists with zero notices when allowPlaylists is enabled", () => {
    const firstPlaylist = playlist("evening.m3u");
    const secondPlaylist = playlist("weekend.m3u8");

    const outcome = interpretDrop(
      payload({
        playlists: [firstPlaylist, secondPlaylist],
      }),
      { playing: false, allowPlaylists: true },
    );

    expect(outcome.open).toBeUndefined();
    expect(outcome.playlists).toEqual([firstPlaylist, secondPlaylist]);
    expect(outcome.notices).toEqual([]);
  });

  it("still attaches media and carries playlists together when allowPlaylists is enabled", () => {
    const mix = playlist("mix.m3u");
    const track = file("track.flac");

    const outcome = interpretDrop(
      payload({
        media: [track],
        playlists: [mix],
      }),
      { playing: false, allowPlaylists: true },
    );

    expect(outcome.open).toBe(track);
    expect(outcome.playlists).toEqual([mix]);
    expect(outcome.notices).toEqual([]);
  });
});
