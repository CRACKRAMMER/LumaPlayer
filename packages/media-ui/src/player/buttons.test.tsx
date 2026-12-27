/**
 * The transport buttons, driven by the real state machine.
 *
 * Every state these tests render is reached by walking the controller there
 * through its own API — a fake engine that ran the real `reducePlayback` — so
 * "the stop button is disabled while loading" is a claim about the player, not
 * about a props object a test assembled by hand.
 *
 * What is deliberately not here: a test per button per state. The enabled rules
 * are `src/lib/transport.ts`'s and are tested exhaustively against all nine
 * states in `transport.test.ts`; repeating that table here would make every
 * button's rendering test a copy of the same nine assertions, and the copy is
 * what goes stale. What is here is, per button: does it draw the right thing,
 * and does pressing it reach the controller.
 */

import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MediaError } from "@luma/media-core";
import type { PlaybackStatus } from "@luma/player-core";

import { PlayIcon } from "../lib/icons";
import { createTestPlayer, openMedia, renderInPlayer, type TestPlayer } from "../testing/harness";
import { testSource } from "../testing/fake-engine";
import {
  CAPTURE_FAILED_MESSAGE,
  FullscreenButton,
  MuteButton,
  NextButton,
  PictureInPictureButton,
  PlayPauseButton,
  PreviousButton,
  ScreenshotButton,
  SeekButton,
  StopButton,
  TransportButton,
} from "./buttons";

let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup();
});

afterEach(() => {
  // The two stubs below are properties on the shared `document`, and jsdom's
  // document outlives the test that defined them: leaving one set makes the
  // next test mount a player that believes it is already fullscreen.
  setIsFullscreen(null);
  setIsPictureInPicture(null);
});

const button = (name: string): HTMLElement => screen.getByRole("button", { name });
const queryButton = (name: string): HTMLElement | null => screen.queryByRole("button", { name });

/** The spinner, by the one class of its own that nothing else in a button has. */
const spinner = (target: HTMLElement): Element | null => target.querySelector(".animate-spin");

/** How many paths the glyph inside a button is drawn with. */
const glyphPaths = (target: HTMLElement): number => target.querySelectorAll("svg path").length;

async function click(target: HTMLElement): Promise<void> {
  await user.click(target);
}

/** The controller's status, for asserting that a click reached the machine. */
const statusOf = (player: TestPlayer): PlaybackStatus => player.controller.getState().status;

describe("TransportButton", () => {
  it("puts the label on the button as its name and its tooltip", async () => {
    const player = createTestPlayer();
    renderInPlayer(<TransportButton label="Frobnicate" icon={<PlayIcon />} />, player.controller);

    // The glyph is `aria-hidden`, so the label is the whole accessible name —
    // which is why it is a required prop rather than an optional one.
    const control = button("Frobnicate");
    expect(control).toHaveAttribute("title", "Frobnicate");
    expect(control.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("is type=button, so a player inside a form does not submit it", async () => {
    const player = createTestPlayer();
    renderInPlayer(<TransportButton label="Play" icon={<PlayIcon />} />, player.controller);

    // A `<button>` defaults to `type="submit"`; a play button that submits the
    // surrounding form is a bug that is funny exactly once.
    expect(button("Play")).toHaveAttribute("type", "button");
  });
});

describe("PlayPauseButton", () => {
  it("is a disabled Play until there is something to play", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);

    expect(button("Play")).toBeDisabled();
    expect(spinner(button("Play"))).toBeNull();
  });

  it("is a Play while the source loads, and says the player is working", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);
    await act(async () => {
      await openMediaWithNoMetadata(player);
    });

    // Nothing to toggle yet, so the button is disabled — but the spinner is the
    // honest answer to "why is nothing happening".
    expect(button("Play")).toBeDisabled();
    expect(spinner(button("Play"))).not.toBeNull();
  });

  it("becomes a Pause once it is playing, and pausing follows the player back", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    expect(statusOf(player)).toBe("playing");
    await click(button("Pause"));
    expect(player.engine.calls.pause).toBe(1);

    // The label is not remembered from the click: the controller reported
    // `paused` and the button followed.
    expect(statusOf(player)).toBe("paused");
    expect(button("Play")).toBeEnabled();
    expect(spinner(button("Play"))).toBeNull();
  });

  it("still means pause while the picture is stalled", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    await act(async () => {
      player.engine.stall();
      // `buffering` is coalesced onto a microtask by the controller.
      await Promise.resolve();
    });
    expect(statusOf(player)).toBe("buffering");

    // Buffering is a playing player that has stopped receiving data, so the
    // button still offers the pause. The spinner is for the states where the
    // glyph would be a lie about what the player is doing.
    expect(button("Pause")).toBeEnabled();
    expect(spinner(button("Pause"))).toBeNull();
  });

  it("keeps Pause active when seeking from playback and lets the user pause mid-seek", async () => {
    const player = createTestPlayer({ seekMode: "deferred" });
    renderInPlayer(<PlayPauseButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      await player.controller.seek(120);
      player.engine.beginSeek();
    });
    expect(statusOf(player)).toBe("seeking");

    // Seeking while playing intends to resume playback once the seek lands, so
    // the button stays Pause (and Space/click pauses instead of calling play).
    expect(button("Pause")).toBeEnabled();
    expect(spinner(button("Pause"))).toBeNull();

    await click(button("Pause"));
    expect(player.engine.calls.pause).toBe(1);
    expect(button("Play")).toBeEnabled();
    expect(spinner(button("Play"))).not.toBeNull();
  });

  it("releases focus on pointer click so Space keeps toggling playback", async () => {
    const player = createTestPlayer();
    renderInPlayer(<MuteButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    const mute = button("Mute");
    await click(mute);
    expect(document.activeElement).not.toBe(mute);
  });

  it("offers Play again after the media ended, and playing restarts it", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      player.engine.tick(300);
      player.engine.endOfMedia();
    });
    expect(statusOf(player)).toBe("ended");

    await click(button("Play"));
    expect(statusOf(player)).toBe("playing");
    expect(button("Pause")).toBeEnabled();
  });

  it("does nothing at all when the click is refused by the state", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PlayPauseButton />, player.controller);

    // Disabled in the DOM and disabled in the controller: there is no path from
    // this click to a rejected promise in the log.
    await click(button("Play"));
    expect(player.engine.calls.play).toBe(0);
    expect(player.engine.calls.pause).toBe(0);
  });
});

describe("StopButton", () => {
  it("is disabled with nothing loaded and stops a playing player", async () => {
    const player = createTestPlayer();
    renderInPlayer(<StopButton />, player.controller);
    expect(button("Stop")).toBeDisabled();

    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await click(button("Stop"));

    expect(player.engine.calls.stop).toBe(1);
    // `stop` keeps the source loaded and returns to the start, and the button
    // is enabled again afterwards because there is still something to stop.
    expect(statusOf(player)).toBe("ready");
    expect(button("Stop")).toBeEnabled();
  });
});

describe("PreviousButton", () => {
  it("is disabled with nothing loaded and asks the controller once loaded", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PreviousButton />, player.controller);
    expect(button("Previous")).toBeDisabled();

    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    expect(button("Previous")).toBeEnabled();

    await act(async () => {
      player.engine.tick(30);
    });
    await click(button("Previous"));

    // Past the restart threshold the controller rewinds rather than skipping,
    // and that decision is the controller's rather than the button's — which is
    // why this asserts a seek to the start rather than a queue move.
    expect(player.engine.seeks).toEqual([0]);
  });
});

describe("NextButton", () => {
  it("is disabled while the queue's own advance would go nowhere", async () => {
    const player = createTestPlayer();
    renderInPlayer(<NextButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    expect(button("Next")).toBeDisabled();
    await click(button("Next"));
    // Still on the source it opened with: the click went nowhere.
    expect(player.engine.source?.displayName).toBe("fixture.mp4");
  });

  it("enables when there is somewhere to go, and plays it", async () => {
    const player = createTestPlayer();
    renderInPlayer(<NextButton />, player.controller);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    await act(async () => {
      // Two entries, because one is not a queue with a next in it: `enqueue`
      // onto an empty queue makes its entry *current* and starts it, so a
      // single entry leaves the button correctly disabled at the end of it.
      player.controller.enqueue([
        { id: "second", source: testSource("second.mp4") },
        { id: "third", source: testSource("third.mp4") },
      ]);
    });
    expect(player.engine.source?.displayName).toBe("second.mp4");
    expect(button("Next")).toBeEnabled();

    await click(button("Next"));
    expect(player.engine.source?.displayName).toBe("third.mp4");
    // The end of a two-entry queue with repeat off: nowhere left to go.
    expect(button("Next")).toBeDisabled();
  });
});

describe("SeekButton", () => {
  it("names the interval it jumps and asks the controller for it", async () => {
    const player = createTestPlayer();
    renderInPlayer(
      <>
        <SeekButton direction="back" />
        <SeekButton direction="forward" />
        <SeekButton direction="forward" seconds={30} />
      </>,
      player.controller,
    );
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      player.engine.tick(100);
    });

    await click(button("Back 5 seconds"));
    await click(button("Forward 5 seconds"));
    await click(button("Forward 30 seconds"));

    expect(player.engine.seeks).toEqual([95, 100, 130]);
  });
});

describe("FullscreenButton", () => {
  it("says 'Fullscreen' on a document that has no fullscreen at all", async () => {
    // The bug this test was written for: a document without the Fullscreen API
    // has no `fullscreenElement` property, so it reads `undefined` — and
    // `undefined !== null` is true. The player drew the exit icon and would
    // have sent the next press to `exitFullscreen`. jsdom is such a document.
    Reflect.deleteProperty(document, "fullscreenElement");
    const player = createTestPlayer();
    renderInPlayer(<FullscreenButton />, player.controller);

    expect(button("Fullscreen")).toBeInTheDocument();
    expect(queryButton("Exit fullscreen")).toBeNull();
  });

  it("is disabled when the engine says it cannot", async () => {
    const player = createTestPlayer({ capabilities: { fullscreen: "unsupported" } });
    renderInPlayer(<FullscreenButton />, player.controller);

    expect(button("Fullscreen")).toBeDisabled();
  });

  it("offers the feature on an unknown capability rather than refusing it", async () => {
    // `supports` reads "unknown" as available, because a control the runtime
    // would have coped with and the UI never offered is a feature the user
    // cannot reach and cannot explain.
    const player = createTestPlayer({ capabilities: { fullscreen: "unknown" } });
    renderInPlayer(<FullscreenButton />, player.controller);

    expect(button("Fullscreen")).toBeEnabled();
  });

  it("enters and exits against the browser's own state, not a remembered one", async () => {
    const player = createTestPlayer();
    renderInPlayer(<FullscreenButton />, player.controller);

    await click(button("Fullscreen"));
    expect(player.engine.calls.enterFullscreen).toBe(1);

    // jsdom has no fullscreen implementation, so the browser's half of this is
    // stubbed: what is real is the subscription and the direction the button
    // asks for, and `readIsFullscreen` is what decides between them.
    setIsFullscreen(document.body);
    await act(async () => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });

    expect(button("Exit fullscreen")).toBeEnabled();
    await click(button("Exit fullscreen"));
    expect(player.engine.calls.exitFullscreen).toBe(1);
  });
});

describe("PictureInPictureButton", () => {
  it("says 'Picture in picture' on a document that has no such API", async () => {
    Reflect.deleteProperty(document, "pictureInPictureElement");
    const player = createTestPlayer();
    renderInPlayer(<PictureInPictureButton />, player.controller);

    expect(button("Picture in picture")).toBeInTheDocument();
    expect(queryButton("Exit picture in picture")).toBeNull();
  });

  it("is disabled when the engine says it cannot", async () => {
    const player = createTestPlayer({ capabilities: { pictureInPicture: "unsupported" } });
    renderInPlayer(<PictureInPictureButton />, player.controller);

    expect(button("Picture in picture")).toBeDisabled();
  });

  it("enters and leaves, reading where it is from the DOM", async () => {
    const player = createTestPlayer();
    renderInPlayer(<PictureInPictureButton />, player.controller);

    await click(button("Picture in picture"));
    expect(player.engine.calls.enterPictureInPicture).toBe(1);

    setIsPictureInPicture(document.body);
    await act(async () => {
      // Dispatched at the media element in a browser, which the UI never sees —
      // so the listener is on the capture phase, and this is what proves it.
      document.body.dispatchEvent(new Event("enterpictureinpicture", { bubbles: true }));
    });

    expect(button("Exit picture in picture")).toBeEnabled();
    await click(button("Exit picture in picture"));
    expect(player.engine.calls.exitPictureInPicture).toBe(1);
  });
});

describe("ScreenshotButton", () => {
  it("is disabled when the engine says it cannot capture", async () => {
    const player = createTestPlayer({ capabilities: { screenshot: "unsupported" } });
    renderInPlayer(<ScreenshotButton onCapture={() => {}} />, player.controller);

    expect(button("Screenshot")).toBeDisabled();
  });

  it("hands the captured frame to the caller", async () => {
    const player = createTestPlayer();
    const onCapture = vi.fn();
    renderInPlayer(<ScreenshotButton onCapture={onCapture} />, player.controller);

    await click(button("Screenshot"));

    expect(player.engine.calls.captureFrame).toBe(1);
    expect(onCapture).toHaveBeenCalledTimes(1);
    const image = onCapture.mock.calls[0]?.[0] as Blob;
    expect(image.type).toBe("image/png");
    // Nothing went wrong, so nothing is announced.
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("says what it can when the engine refuses, and tells the caller", async () => {
    // The documented refusal: `captureFrame` resolves to `undefined` rather than
    // throwing when the engine cannot produce an image.
    const player = createTestPlayer({ capture: "refused" });
    const onCapture = vi.fn();
    const onCaptureError = vi.fn();
    renderInPlayer(
      <ScreenshotButton onCapture={onCapture} onCaptureError={onCaptureError} />,
      player.controller,
    );

    await click(button("Screenshot"));

    expect(onCapture).not.toHaveBeenCalled();
    expect(onCaptureError).toHaveBeenCalledWith(CAPTURE_FAILED_MESSAGE);
    // A screenshot button that appears to do nothing is the outcome the
    // engine's diagnostics exist to prevent, so the refusal is announced.
    expect(screen.getByRole("status")).toHaveTextContent(CAPTURE_FAILED_MESSAGE);
  });

  it("announces the same message whether the refusal is a value or a throw", async () => {
    const player = createTestPlayer();
    vi.spyOn(player.controller, "captureFrame").mockRejectedValueOnce(
      new MediaError("unknown", "The controller was destroyed."),
    );
    const onCaptureError = vi.fn();
    renderInPlayer(
      <ScreenshotButton onCapture={() => {}} onCaptureError={onCaptureError} />,
      player.controller,
    );

    await click(button("Screenshot"));

    expect(onCaptureError).toHaveBeenCalledWith(CAPTURE_FAILED_MESSAGE);
    expect(screen.getByRole("status")).toHaveTextContent(CAPTURE_FAILED_MESSAGE);
  });

  it("clears the message on a later attempt that works", async () => {
    const player = createTestPlayer({ capture: "refused" });
    renderInPlayer(<ScreenshotButton onCapture={() => {}} />, player.controller);

    await click(button("Screenshot"));
    expect(screen.getByRole("status")).toHaveTextContent(CAPTURE_FAILED_MESSAGE);

    // The engine can capture now — a permission was granted, a cross-origin
    // frame finished loading.
    player.engine.captureKind = "image";
    await click(button("Screenshot"));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

describe("MuteButton", () => {
  it("flips its name and asks the controller", async () => {
    const player = createTestPlayer();
    renderInPlayer(<MuteButton />, player.controller);

    expect(button("Mute")).toBeInTheDocument();
    await click(button("Mute"));

    expect(player.engine.calls.setMuted).toBe(1);
    expect(player.engine.mutedValue).toBe(true);
    // The name follows the engine's report rather than the click.
    expect(button("Unmute")).toBeInTheDocument();
  });

  it("draws the level, not just the mute", async () => {
    const player = createTestPlayer();
    renderInPlayer(<MuteButton />, player.controller);
    expect(glyphPaths(button("Mute"))).toBe(3);

    await act(async () => {
      await player.controller.setVolume(0.3);
    });

    // Two paths rather than three: the icon loses its outer wave below half
    // volume, which is the one piece of the level a glyph can carry.
    expect(glyphPaths(button("Mute"))).toBe(2);

    await act(async () => {
      await player.controller.setVolume(0.9);
    });
    expect(glyphPaths(button("Mute"))).toBe(3);
  });
});

describe("the controls bar as a whole", () => {
  it("gives every control a name a screen reader can read out", async () => {
    const player = createTestPlayer();
    renderInPlayer(
      <div>
        <PreviousButton />
        <PlayPauseButton />
        <NextButton />
        <StopButton />
        <SeekButton direction="back" />
        <SeekButton direction="forward" />
        <MuteButton />
        <FullscreenButton />
        <PictureInPictureButton />
        <ScreenshotButton onCapture={() => {}} />
      </div>,
      player.controller,
    );

    const names = screen
      .getAllByRole("button")
      .map((control) => control.getAttribute("aria-label"));
    expect(names.every((name) => name !== null && name !== "")).toBe(true);
    // And no two controls answer to the same name, which would make
    // `getByRole` ambiguous here and a screen reader's list unusable.
    expect(new Set(names).size).toBe(names.length);
  });
});

/** `openMedia` with the metadata withheld, so the machine stays in `loading`. */
async function openMediaWithNoMetadata(player: TestPlayer): Promise<void> {
  player.engine.autoLoad = false;
  await player.controller.openSource(testSource(), { autoplay: false });
}

/** jsdom implements neither fullscreen nor picture-in-picture; these stand in. */
function setIsFullscreen(element: Element | null): void {
  Object.defineProperty(document, "fullscreenElement", {
    value: element,
    configurable: true,
    writable: true,
  });
}

function setIsPictureInPicture(element: Element | null): void {
  Object.defineProperty(document, "pictureInPictureElement", {
    value: element,
    configurable: true,
    writable: true,
  });
}
