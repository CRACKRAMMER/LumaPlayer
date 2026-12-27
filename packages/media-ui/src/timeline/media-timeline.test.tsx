/**
 * The timeline, against a real controller.
 *
 * jsdom has no layout: every element reports a 0×0 rectangle, and Radix's
 * pointer path needs `setPointerCapture` to work before a drag can move a value.
 * So there is no test here that drags a handle with a mouse, and there cannot be
 * one that means anything. What is exercised instead is everything either side
 * of the drag:
 *
 *  - the keyboard path, which is a real interaction and goes through the whole
 *    chain — thumb → Radix → `onValueChange`/`onValueCommit` → controller;
 *  - the latch, by driving the controller the way an engine would;
 *  - the paint, by asserting the geometry the layers are given.
 *
 * See the package report for what that leaves unverified.
 */

import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import type { Chapter } from "@luma/media-core";

import { createTestPlayer, openMedia, renderInPlayer, TEST_DURATION, type TestPlayer } from "../testing/harness";
import { MediaTimeline } from "./media-timeline";

let player: TestPlayer;

beforeEach(() => {
  player = createTestPlayer();
});

const chapter = (index: number, startTime: number): Chapter => ({
  id: `chapter-${index}`,
  index,
  title: `Part ${index + 1}`,
  startTime,
  endTime: startTime + 60,
});

const thumb = (): HTMLElement => screen.getByRole("slider", { name: "Playback position" });

const valueNow = (): number => Number(thumb().getAttribute("aria-valuenow"));

const playedWidth = (): string =>
  document.querySelector<HTMLElement>('[data-slot="timeline-played"]')?.style.width ?? "";

const slots = (name: string): number => document.querySelectorAll(`[data-slot="${name}"]`).length;

describe("what the timeline draws", () => {
  it("shows the position on the left and the remaining time on the right", async () => {
    await openMedia(player);
    act(() => {
      player.engine.tick(42);
    });
    renderInPlayer(<MediaTimeline />, player.controller);

    expect(screen.getByText("0:42")).toBeInTheDocument();
    expect(screen.getByText("-4:18")).toBeInTheDocument();
  });

  it("shows the total instead when asked to", async () => {
    await openMedia(player);
    renderInPlayer(<MediaTimeline timeMode="duration" />, player.controller);

    expect(screen.getByText("5:00")).toBeInTheDocument();
  });

  it("fills the played portion to the position", async () => {
    await openMedia(player);
    act(() => {
      player.engine.tick(150);
    });
    renderInPlayer(<MediaTimeline />, player.controller);

    expect(playedWidth()).toBe("50%");
    expect(valueNow()).toBe(150);
  });

  it("follows the player as it plays", async () => {
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(60);
    });
    expect(playedWidth()).toBe("20%");

    act(() => {
      player.engine.tick(90);
    });
    expect(playedWidth()).toBe("30%");
    expect(valueNow()).toBe(90);
  });

  it("draws the buffered spans behind the played portion", async () => {
    await openMedia(player);
    renderInPlayer(<MediaTimeline />, player.controller);

    await act(async () => {
      player.engine.setBuffered([
        { start: 0, end: 75 },
        { start: 120, end: 150 },
      ]);
    });

    const marks = document.querySelectorAll<HTMLElement>('[data-slot="timeline-buffered"] > div');
    expect(marks).toHaveLength(2);
    expect(marks[0]?.style.width).toBe("25%");
    expect(marks[1]?.style.left).toBe("40%");
    expect(marks[1]?.style.width).toBe("10%");
  });

  it("draws a tick for each chapter after the first", async () => {
    await openMedia(player);
    renderInPlayer(
      <MediaTimeline chapters={[chapter(0, 0), chapter(1, 60), chapter(2, 120)]} />,
      player.controller,
    );

    const marks = document.querySelectorAll('[data-slot="timeline-chapters"] > div');
    // The first chapter of every file starts at zero, and a tick drawn on the
    // left edge of the bar is a tick nobody can see.
    expect(marks).toHaveLength(2);
    expect((marks[0] as HTMLElement).style.left).toBe("20%");
    expect((marks[1] as HTMLElement).style.left).toBe("40%");
  });

  it("draws the A-B section once both ends are marked", async () => {
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    expect(slots("timeline-ab")).toBe(0);

    act(() => {
      player.engine.tick(42);
    });
    act(() => {
      player.controller.markAbStart();
    });
    act(() => {
      player.engine.tick(120);
    });
    act(() => {
      player.controller.markAbEnd();
    });

    const section = document.querySelector<HTMLElement>('[data-slot="timeline-ab"]');
    expect(section?.style.left).toBe("14%");
    expect(section?.style.width).toBe("26%");
    expect(document.querySelector('[data-slot="timeline-played"]')).not.toBeNull();
  });

  it("keeps the layers out of the accessibility tree and out of the way of the pointer", async () => {
    await openMedia(player);
    renderInPlayer(<MediaTimeline chapters={[chapter(1, 60)]} />, player.controller);

    const track = document.querySelector('[data-slot="timeline-track"]');
    // The slider above them is the control and carries the name and the value;
    // a second copy of all of it would be a screen reader reading the timeline
    // twice.
    expect(track).toHaveAttribute("aria-hidden", "true");
    expect(track?.className).toContain("pointer-events-none");
  });
});

describe("live media", () => {
  it("has no handle at all", async () => {
    await openMedia(player, { duration: Number.POSITIVE_INFINITY, autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    // Not a disabled slider: a handle on a stream with no duration is a control
    // that cannot work, and it would sit permanently at the beginning.
    expect(screen.queryByRole("slider")).toBeNull();
    expect(slots("timeline-live")).toBe(1);
    expect(screen.getByText("Live")).toBeInTheDocument();
  });

  it("shows no total, because a live stream does not have one", async () => {
    await openMedia(player, { duration: Number.POSITIVE_INFINITY, autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    const readouts = document.querySelectorAll('[data-slot="time-display"]');
    expect(readouts).toHaveLength(1);
    expect(readouts[0]?.getAttribute("data-mode")).toBe("elapsed");
  });

  it("still tracks the position", async () => {
    await openMedia(player, { duration: Number.POSITIVE_INFINITY, autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(125);
    });

    expect(screen.getByText("2:05")).toBeInTheDocument();
  });

  it("suppresses the Live badge when allowLiveMark is false (local files)", async () => {
    await openMedia(player, { duration: Number.POSITIVE_INFINITY, autoplay: false });
    renderInPlayer(<MediaTimeline allowLiveMark={false} />, player.controller);

    expect(slots("timeline-live")).toBe(0);
    expect(screen.queryByText("Live")).toBeNull();
    expect(thumb()).toHaveAttribute("data-disabled");
  });
});

describe("when the player cannot seek", () => {
  it("disables the handle while nothing is loaded", async () => {
    // The one case the component can reach with no seekable range: no source at
    // all. (`stop` does not qualify — it leaves the source loaded and playable,
    // which is deliberate.)
    renderInPlayer(<MediaTimeline />, player.controller);

    expect(thumb()).toHaveAttribute("data-disabled");
    expect(thumb()).not.toHaveAttribute("tabindex");
    // A progress bar is information before it is a control: with nothing loaded
    // there is no progress, so the rail is drawn empty rather than full.
    expect(playedWidth()).toBe("");
  });

  it("says which state it is in, for a stylesheet or a test", async () => {
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    const root = document.querySelector('[data-slot="media-timeline"]');
    expect(root).toHaveAttribute("data-status", "playing");

    await act(async () => {
      player.engine.stall();
      // `buffering` and `progress` are both coalesced onto a microtask.
      await Promise.resolve();
    });
    expect(root).toHaveAttribute("data-status", "buffering");
  });
});

describe("scrubbing with the keyboard", () => {
  it("seeks exactly once per key press", async () => {
    const user = userEvent.setup();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(42);
    });
    thumb().focus();

    // Shift is the design system's slider's own skip modifier: ten steps, which
    // on a five-minute clip is five seconds.
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

    expect(player.engine.seeks).toEqual([47]);
    expect(valueNow()).toBe(47);
  });

  it("moves by the duration-scaled step without the modifier", async () => {
    const user = userEvent.setup();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(42);
    });
    thumb().focus();

    // A five-minute clip steps by half a second; see `timelineStep`.
    await user.keyboard("{ArrowLeft}");

    expect(player.engine.seeks).toEqual([41.5]);
  });

  it("never draws the handle behind the position it was released at", async () => {
    // The deferred engine: `seek` records the target and the machine stays where
    // it was, which is the window `WebPlaybackEngine` has between assigning
    // `currentTime` and the element reporting. This is the sequence in which a
    // hand-rolled scrubber snaps backwards.
    const user = userEvent.setup();
    player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(42);
    });
    thumb().focus();

    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

    // The engine has been told and has not moved the machine.
    expect(player.engine.seeks).toEqual([47]);
    expect(player.controller.getState().status).toBe("playing");
    expect(valueNow()).toBe(47);
    expect(playedWidth()).toBe("15.6667%");

    act(() => {
      // A `timeupdate` from before the seek lands. A timeline that trusted the
      // engine's report here would jump back to 14%.
      player.engine.tick(42.2);
    });
    expect(valueNow()).toBe(47);
    expect(playedWidth()).toBe("15.6667%");

    act(() => {
      player.engine.beginSeek();
    });
    expect(valueNow()).toBe(47);

    act(() => {
      player.engine.finishSeek();
    });
    expect(valueNow()).toBe(47);
    expect(document.querySelector('[data-slot="media-timeline"]')).toHaveAttribute(
      "data-scrub",
      "idle",
    );
  });

  it("shows a preview of where the handle is while it is held", async () => {
    const user = userEvent.setup();
    player = createTestPlayer({ seekMode: "deferred" });
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(42);
    });
    thumb().focus();

    expect(document.querySelector('[data-slot="timeline-preview"]')).toBeNull();

    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

    const bubble = document.querySelector('[data-slot="timeline-preview"]');
    expect(bubble).not.toBeNull();
    // The slider's own `aria-valuetext` already announces the value; a second
    // announcement of the same number is the timeline read out twice per press.
    expect(bubble).toHaveAttribute("aria-hidden", "true");
    expect(bubble?.textContent).toBe("0:47");
    expect(bubble).toHaveStyle({ left: "15.6667%" });
  });

  it("announces the position as a time rather than a number of seconds", async () => {
    const user = userEvent.setup();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    act(() => {
      player.engine.tick(65);
    });
    thumb().focus();

    expect(thumb()).toHaveAttribute("aria-valuetext", "1:05");
    expect(thumb()).toHaveAttribute("aria-valuemax", String(TEST_DURATION));

    await user.keyboard("{ArrowRight}");

    // The step is half a second and the announcement is to the second, which is
    // the right pair: a screen reader reading out tenths of a second would be
    // reading a number nobody speaks.
    expect(player.engine.seeks).toEqual([65.5]);
    expect(thumb()).toHaveAttribute("aria-valuetext", "1:05");
  });
});

describe("scrubbing with the pointer", () => {
  it("drags smoothly without coarse step snaps, commits on release, and never sticks in preview", async () => {
    await openMedia(player, { autoplay: true });
    renderInPlayer(<MediaTimeline />, player.controller);

    const root = document.querySelector<HTMLElement>('[data-slot="media-timeline"]')!;
    const slider = document.querySelector<HTMLElement>('[data-slot="slider"]')!;
    slider.getBoundingClientRect = () =>
      ({
        left: 100,
        right: 400,
        width: 300,
        top: 0,
        bottom: 24,
        height: 24,
        x: 100,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    // Pointer down at 50% (150s of 300s) -> enters preview, does NOT seek yet.
    fireEvent.pointerDown(slider, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 250 });
    expect(root).toHaveAttribute("data-scrub", "preview");
    expect(player.engine.seeks).toEqual([]);
    expect(valueNow()).toBeCloseTo(150, 2);

    // Continuous drag to an exact non-step position (25.1% -> 75.3s; step would be 0.5s).
    fireEvent(
      window,
      new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", clientX: 175.3 }),
    );
    expect(player.engine.seeks).toEqual([]);
    expect(valueNow()).toBeCloseTo(75.3, 2);

    // Release commits exactly once and leaves preview cleanly.
    fireEvent(
      window,
      new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse", clientX: 175.3 }),
    );
    expect(player.engine.seeks).toHaveLength(1);
    expect(player.engine.seeks[0]).toBeCloseTo(75.3, 2);
    expect(root).toHaveAttribute("data-scrub", "idle");

    // Dragging away and releasing back at the starting position must still exit preview.
    fireEvent.pointerDown(slider, { pointerId: 2, button: 0, pointerType: "mouse", clientX: 175.3 });
    fireEvent(
      window,
      new PointerEvent("pointermove", { pointerId: 2, pointerType: "mouse", clientX: 300 }),
    );
    fireEvent(
      window,
      new PointerEvent("pointerup", { pointerId: 2, pointerType: "mouse", clientX: 175.3 }),
    );
    expect(root).toHaveAttribute("data-scrub", "idle");

    // Window blur mid-drag cancels cleanly without issuing a seek.
    const seeksBeforeCancel = player.engine.seeks.length;
    fireEvent.pointerDown(slider, { pointerId: 3, button: 0, pointerType: "mouse", clientX: 280 });
    expect(root).toHaveAttribute("data-scrub", "preview");
    fireEvent(window, new Event("blur"));
    expect(root).toHaveAttribute("data-scrub", "idle");
    expect(player.engine.seeks).toHaveLength(seeksBeforeCancel);
  });
});
