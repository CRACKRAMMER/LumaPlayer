/*
 * The player's menus.
 *
 * Split in two on purpose. The first group tests the pure models the menus are
 * built from — which chapter a position falls in, which rate row represents a
 * rate the engine clamped to something we do not list, what an audio track's
 * description line says. Those are the functions with off-by-one bugs in them,
 * and they are cheap to test exhaustively as a table, which a rendered menu is
 * not.
 *
 * The second group tests the wiring: that the menu a user opens offers the rows
 * the model produced, that choosing one reports the value the caller's API
 * expects, and that a menu with nothing to offer says so instead of opening
 * onto an empty box.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AUTO_QUALITY_ID } from "@luma/player-core";

import {
  audioTrackOptions,
  chapterOptions,
  currentChapterIndex,
  formatChapterRange,
  formatRate,
  nearestPlaybackRate,
  playbackRateOptions,
  qualityOptions,
} from "../lib/menu-model";
import { AudioTrackMenu } from "./audio-track-menu";
import { ChapterMenu } from "./chapter-menu";
import { PlaybackRateMenu } from "./playback-rate-menu";
import { QualityMenu } from "./quality-menu";

import type { AudioTrack, Chapter, MediaTracks } from "@luma/media-core";

function chapter(id: string, title: string, startTime: number, endTime: number): Chapter {
  return { id, index: Number(id.replace(/\D/g, "")), title, startTime, endTime };
}

const CHAPTERS: readonly Chapter[] = [
  chapter("c0", "Cold open", 0, 90),
  chapter("c1", "The deal", 90, 300),
  chapter("c2", "Aftermath", 300, 480),
];

function audioTrack(overrides: Partial<AudioTrack> = {}): AudioTrack {
  return {
    id: "a0",
    type: "audio",
    index: 0,
    isDefault: false,
    isForced: false,
    ...overrides,
  };
}

function mediaTracks(audio: readonly AudioTrack[]): MediaTracks {
  return { video: [], audio, subtitle: [], chapters: [] };
}

describe("the menu models", () => {
  it("prints a rate without trailing zeros", () => {
    expect(formatRate(1)).toBe("1×");
    expect(formatRate(1.5)).toBe("1.5×");
    expect(formatRate(1.25)).toBe("1.25×");
    expect(formatRate(Number.NaN)).toBe("1×");
  });

  it("represents a rate the menu does not list by the nearest one it does", () => {
    expect(nearestPlaybackRate(1)).toBe(1);
    expect(nearestPlaybackRate(1.51)).toBe(1.5);
    expect(nearestPlaybackRate(2.9)).toBe(3);
    // A tie goes to the slower rate: rounding up would tell the user they are
    // playing faster than they are.
    expect(nearestPlaybackRate(1.375)).toBe(1.25);
    // Outside the list entirely, including a value the engine would reject.
    expect(nearestPlaybackRate(9)).toBe(4);
    expect(nearestPlaybackRate(0)).toBe(0.25);
    expect(nearestPlaybackRate(Number.NaN)).toBe(1);
  });

  it("offers 1× in the list, which is the rate that has to be easiest to reach", () => {
    expect(playbackRateOptions().some((option) => option.value === 1)).toBe(true);
  });

  it("places a position in the right chapter, including at its boundaries", () => {
    const options = chapterOptions(CHAPTERS);
    // Before the first chapter is not in a chapter: a player at 0:00 of a file
    // whose first chapter starts at 0:30 genuinely has not entered it.
    expect(currentChapterIndex(chapterOptions([chapter("c0", "Later", 30, 60)]), 0)).toBe(-1);
    // Exactly on a boundary belongs to the chapter that starts there, not the
    // one that ends there — the alternative highlights the previous chapter for
    // a single frame at every cut.
    expect(currentChapterIndex(options, 90)).toBe(1);
    expect(currentChapterIndex(options, 89.999)).toBe(0);
    expect(currentChapterIndex(options, 300)).toBe(2);
    // Past the end stays in the last chapter rather than falling off.
    expect(currentChapterIndex(options, 10_000)).toBe(2);
    expect(currentChapterIndex(options, Number.NaN)).toBe(-1);
    expect(currentChapterIndex([], 5)).toBe(-1);
  });

  it("names an untitled chapter by its position rather than leaving a blank row", () => {
    const options = chapterOptions([chapter("c0", "", 0, 10), chapter("c1", "   ", 10, 20)]);
    expect(options.map((option) => option.title)).toEqual(["Chapter 1", "Chapter 2"]);
  });

  it("omits a chapter's end when the container did not declare one", () => {
    expect(formatChapterRange(0, 65)).toBe("0:00 – 1:05");
    expect(formatChapterRange(3725, 3725)).toBe("1:02:05");
    expect(formatChapterRange(10, 5)).toBe("0:10");
    expect(formatChapterRange(Number.NaN, 5)).toBe("0:00");
  });

  it("describes an audio track by what distinguishes it from its twin", () => {
    // A Blu-ray rip routinely carries two English tracks and the difference is
    // that one of them is the commentary — which the language name cannot say
    // and the channel layout usually can.
    const options = audioTrackOptions(
      mediaTracks([
        audioTrack({ id: "a0", index: 0, language: "eng", channels: 6, channelLayout: "5.1" }),
        audioTrack({ id: "a1", index: 1, language: "eng", channels: 2 }),
      ]),
    );

    // Destructured rather than indexed: `noUncheckedIndexedAccess` makes every
    // `options[0]` a `T | undefined`, and the honest response in a test is to
    // let a missing element fail as "nothing to assert on" rather than to
    // assert it away with a `!`.
    const [surround, stereo] = options;
    expect(surround?.description).toBe("5.1");
    // `formatChannels` names the layout rather than counting it, which is what
    // a person says out loud; the test was written expecting a number and the
    // formatter was right.
    expect(stereo?.description).toBe("Stereo");
    expect(surround?.language).toBe("English");
  });

  it("shows no dangling separator when a track declares nothing", () => {
    const [option] = audioTrackOptions(mediaTracks([audioTrack({ id: "a0", index: 0 })]));
    expect(option?.description).toBeUndefined();
    expect(option?.label).toBe("Audio track 1");
  });

  it("falls back through a variant's label, resolution and id", () => {
    const options = qualityOptions([
      { id: "auto", label: "Auto", isAuto: true },
      { id: "v1", width: 1280, height: 720, bitrate: 2_400_000 },
      { id: "v2", height: 1080 },
      { id: "v3" },
    ]);

    const [auto, hd, tall, opaque] = options;
    expect(auto?.label).toBe("Auto");
    expect(auto?.description).toContain("bandwidth");
    expect(hd?.label).toBe("1280×720");
    expect(hd?.description).toBe("1280×720 · 2.4 Mbps");
    expect(tall?.label).toBe("1080p");
    // An opaque id is a poor label, but it is better than an empty row.
    expect(opaque?.label).toBe("v3");
  });
});

describe("the playback rate menu", () => {
  it("reports the chosen rate and closes", async () => {
    const user = userEvent.setup();
    const onRateChange = vi.fn();
    render(<PlaybackRateMenu rate={1} onRateChange={onRateChange} />);

    await user.click(screen.getByRole("button", { name: /playback speed/i }));
    await user.click(await screen.findByRole("menuitemradio", { name: "1.5×" }));

    expect(onRateChange).toHaveBeenCalledWith(1.5);
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  it("checks the nearest row but prints the rate the player is really at", async () => {
    const user = userEvent.setup();
    render(<PlaybackRateMenu rate={1.35} onRateChange={() => {}} />);

    // The trigger tells the truth about a rate the menu cannot offer.
    await user.click(screen.getByRole("button", { name: "Playback speed: 1.35×" }));
    const checked = await screen.findByRole("menuitemradio", { checked: true });
    expect(checked.textContent).toBe("1.25×");
  });
});

describe("the quality menu", () => {
  it("does not open when there are no variants, and says why", async () => {
    // A plain file has exactly one quality and a manifest that has not loaded
    // has none: both report an empty list, and an empty dropdown looks broken.
    const user = userEvent.setup();
    render(<QualityMenu qualities={[]} value={null} onValueChange={() => {}} />);

    const trigger = screen.getByRole("button", { name: /no variants available/i });
    expect(trigger).toBeDisabled();
    await user.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("reports automatic as null rather than as the sentinel id", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <QualityMenu
        qualities={[
          { id: AUTO_QUALITY_ID, label: "Auto", isAuto: true },
          { id: "1080", label: "1080p", height: 1080 },
        ]}
        value="1080"
        onValueChange={onValueChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: /quality/i }));
    // A regex rather than an exact name: an item's accessible name includes the
    // description span under it, which is the right thing for a screen reader to
    // read and the wrong thing for `{ name: "Auto" }` to match.
    await user.click(await screen.findByRole("menuitemradio", { name: /^Auto/ }));

    // `null` is `selectQuality`'s own way of saying automatic; the caller
    // passes it straight on and never learns that "auto" is a literal.
    expect(onValueChange).toHaveBeenCalledWith(null);
  });

  it("checks the automatic row when the current id is not in the list", async () => {
    const user = userEvent.setup();
    render(
      <QualityMenu
        qualities={[{ id: AUTO_QUALITY_ID, label: "Auto", isAuto: true }]}
        // A variant that has since dropped out of the manifest.
        value="gone"
        onValueChange={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: /quality/i }));
    expect((await screen.findByRole("menuitemradio", { checked: true })).textContent).toContain("Auto");
  });
});

describe("the audio track menu", () => {
  it("offers a way back to the file's own choice", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <AudioTrackMenu
        tracks={mediaTracks([audioTrack({ id: "a0", index: 0, language: "eng" })])}
        value="a0"
        onValueChange={onValueChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: /audio track/i }));
    await user.click(await screen.findByRole("menuitemradio", { name: /Default/ }));

    // Without this row the state a player starts in would be unreachable once
    // the user had picked anything — there is no "off" for a soundtrack.
    expect(onValueChange).toHaveBeenCalledWith(null);
  });
});

describe("the chapter menu", () => {
  it("marks the chapter the playhead is in", async () => {
    const user = userEvent.setup();
    render(<ChapterMenu chapters={CHAPTERS} position={120} onSeek={() => {}} />);

    // 120s is inside "The deal", and the trigger says which one without the
    // menu being opened — the control's whole job while the player is closed.
    await user.click(screen.getByRole("button", { name: "Chapter: The deal" }));
    expect((await screen.findByRole("menuitemradio", { checked: true })).textContent).toContain(
      "The deal",
    );
  });

  it("seeks to a chapter's own start, not to the playhead's", async () => {
    const user = userEvent.setup();
    const onSeek = vi.fn();
    render(<ChapterMenu chapters={CHAPTERS} position={120} onSeek={onSeek} />);

    await user.click(screen.getByRole("button", { name: "Chapter: The deal" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /Aftermath/ }));

    expect(onSeek).toHaveBeenCalledWith(300);
  });

  it("re-seeks when the chapter you are already in is chosen", async () => {
    // "Restart this chapter" is one of the two reasons to open this menu, and
    // it would be the only row in it that did nothing if a same-value selection
    // were ignored.
    const user = userEvent.setup();
    const onSeek = vi.fn();
    render(<ChapterMenu chapters={CHAPTERS} position={150} onSeek={onSeek} />);

    await user.click(screen.getByRole("button", { name: "Chapter: The deal" }));
    await user.click(await screen.findByRole("menuitemradio", { name: /The deal/ }));

    expect(onSeek).toHaveBeenCalledWith(90);
  });

  it("is disabled when the container has no chapters", () => {
    render(<ChapterMenu chapters={[]} position={0} onSeek={() => {}} />);
    expect(screen.getByRole("button", { name: /none in this item/i })).toBeDisabled();
  });

  it("says so rather than highlighting a chapter when the position is before them", async () => {
    const user = userEvent.setup();
    render(
      <ChapterMenu chapters={[chapter("c0", "Later", 30, 60)]} position={0} onSeek={() => {}} />,
    );

    const trigger = screen.getByRole("button", { name: "Chapter: Chapters" });
    await user.click(trigger);
    expect(screen.queryByRole("menuitemradio", { checked: true })).toBeNull();
  });
});
