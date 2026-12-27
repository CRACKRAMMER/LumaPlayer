/**
 * The player, assembled: the picture, the bar, the shortcuts and the hiding.
 *
 * This is the only place in the package where the pieces are tested *together*,
 * because it is the only component that has all of them — and the interactions
 * are the interesting part: the keyboard has to coexist with a focused slider,
 * the bar has to stay up while a user is reading an error, and the media element
 * the app owns has to end up in the box the engine expects without either of
 * them owning the other's DOM.
 *
 * Keys are dispatched with `fireEvent` rather than typed with `userEvent`: the
 * shortcuts listen on `document` and read `document.activeElement`, and a
 * dispatched event lets a test say exactly which element the key was aimed at —
 * which is the whole content of the guard tests.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaError } from "@luma/media-core";

import { PlayerControllerProvider } from "../hooks/use-player-controller";
import { IDLE_HIDE_DELAY_MS } from "../hooks/use-idle-visibility";
import { createTestPlayer, openMedia, type TestPlayer } from "../testing/harness";
import { testSource } from "../testing/fake-engine";
import { PlayerRoot } from "./player-root";

const retryable = new MediaError("network", "The stream stopped.", { retryable: true });
const permanent = new MediaError("decode", "This file's video codec is not supported.", {
  retryable: false,
});

const statusOf = (player: TestPlayer): string => player.controller.getState().status;

const bar = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-slot="player-controls"]')!;

const key = (
  target: Document | Element | Window,
  init: KeyboardEventInit & { key: string },
): void => {
  fireEvent.keyDown(target, init);
};

/** The player, with a controller in context. */
function renderPlayer(
  player: TestPlayer,
  props: Omit<React.ComponentProps<typeof PlayerRoot>, "controller"> = {},
): ReturnType<typeof render> {
  return render(
    (
      <PlayerControllerProvider controller={player.controller}>
        <PlayerRoot controller={player.controller} {...props} />
      </PlayerControllerProvider>
    ) as ReactElement,
  );
}

describe("the region and its slots", () => {
  it("keeps a localized replay action available through a fullscreen change after EOF", async () => {
    const player = createTestPlayer();
    const subject = (fullscreen: boolean) => (
      <PlayerRoot
        controller={player.controller}
        showReplay
        fullscreenActive={fullscreen}
        onToggleFullscreen={() => {}}
        viewportLabels={{ replay: "重新播放" }}
      />
    );
    const view = render(subject(false));
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    expect(screen.queryByRole("button", { name: "重新播放" })).toBeNull();
    await act(async () => {
      player.engine.tick(300);
      player.engine.endOfMedia();
    });
    expect(statusOf(player)).toBe("ended");
    view.rerender(subject(true));
    const replay = screen.getByRole("button", { name: "重新播放" });
    await act(async () => {
      fireEvent.click(replay);
    });
    expect(statusOf(player)).toBe("playing");
    expect(screen.queryByRole("button", { name: "重新播放" })).toBeNull();
  });

  it("is a named region, so a screen reader can say what it is", () => {
    const player = createTestPlayer();
    renderPlayer(player);

    const region = screen.getByRole("region", { name: "Media player" });
    expect(region).toBeInTheDocument();
    expect(region).toContainElement(document.querySelector('[data-slot="player-viewport"]'));

    // PlayerViewport omits its own nested role="region" inside PlayerRoot so
    // assistive technology sees a single Media player landmark.
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });

  it("takes a name of its own", () => {
    const player = createTestPlayer();
    renderPlayer(player, { label: "Trailer" });

    expect(screen.getByRole("region", { name: "Trailer" })).toBeInTheDocument();
  });

  it("drops the caller's overlay into the picture, above the surface", () => {
    const player = createTestPlayer();
    renderPlayer(player, { overlay: <p>Subtitle</p> });

    const overlay = document.querySelector('[data-slot="player-overlay"]');
    expect(overlay).not.toBeNull();
    expect(within(overlay as HTMLElement).getByText("Subtitle")).toBeInTheDocument();
    // Inside the viewport rather than beside it: an overlay for the video has to
    // move with the video.
    expect(document.querySelector('[data-slot="player-viewport"]')?.contains(overlay as Node)).toBe(
      true,
    );
  });

  it("lets the caller replace the control bar entirely", () => {
    const player = createTestPlayer();
    renderPlayer(player, { controls: <div data-testid="own-bar" /> });

    expect(screen.getByTestId("own-bar")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="player-controls"]')).toBeNull();
  });

  it("renders the default bar with the transport in it", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    expect(screen.getByRole("group", { name: "Player controls" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Playback position" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
  });
});

describe("the picture", () => {
  it("moves the app's element into its box, and takes it back out", async () => {
    const player = createTestPlayer();
    const surface = document.createElement("video");
    const view = renderPlayer(player, { surface });
    const host = document.querySelector('[data-slot="player-surface"]');

    expect(host?.contains(surface)).toBe(true);

    view.unmount();
    // Handed back rather than left inside a tree React has just torn down: the
    // app owns this element and may mount it elsewhere.
    expect(surface.parentNode).toBeNull();
  });

  it("leaves the element alone if the app moved it in the meantime", async () => {
    const player = createTestPlayer();
    const surface = document.createElement("video");
    const view = renderPlayer(player, { surface });

    document.body.appendChild(surface);
    view.unmount();

    // The cleanup checks that the element is still where this component put it
    // before removing it, so an app that has taken it back keeps it.
    expect(surface.parentNode).toBe(document.body);
    surface.remove();
  });

  it("asks the app to retry only when retrying could help", async () => {
    const player = createTestPlayer();
    const onRetry = vi.fn();
    renderPlayer(player, { onRetry });
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    await act(async () => {
      player.engine.failWith(retryable);
    });

    expect(screen.getByRole("alert")).toHaveTextContent("The stream stopped.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the message without a button when the failure is permanent", async () => {
    const player = createTestPlayer();
    const onRetry = vi.fn();
    renderPlayer(player, { onRetry });
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    await act(async () => {
      player.engine.failWith(permanent);
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This file's video codec is not supported.",
    );
    // A retry button here would be a control that cannot work: the engine has
    // already said the codec will be missing next time too.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows the message alone when the app offers no way to retry", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    await act(async () => {
      player.engine.failWith(retryable);
    });

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says it is busy while the media loads", async () => {
    const player = createTestPlayer();
    player.engine.autoLoad = false;
    renderPlayer(player);
    await act(async () => {
      await player.controller.openSource(testSource(), { autoplay: false });
    });

    expect(document.querySelector('[data-slot="player-viewport"]')).toHaveAttribute(
      "aria-busy",
      "true",
    );
    // A spinner a screen reader cannot see is not an announcement, so the word
    // is there too.
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
  });
});

describe("the keyboard", () => {
  it("toggles playback on Space and on K", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player);
    });

    key(document, { key: " " });
    expect(player.engine.calls.play).toBe(1);
    expect(statusOf(player)).toBe("playing");

    key(document, { key: "k" });
    expect(player.engine.calls.pause).toBe(1);
    expect(statusOf(player)).toBe("paused");
  });

  it("prevents the key it claimed, and only that key", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player);
    });

    // Space scrolls a page; the player that took it must stop it.
    expect(fireEvent.keyDown(document, { key: " " })).toBe(false);
    // A key the player has no opinion about is left entirely alone.
    expect(fireEvent.keyDown(document, { key: "q" })).toBe(true);
  });

  it("seeks with the arrows, further with Shift", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      player.engine.tick(100);
    });

    key(document, { key: "ArrowRight" });
    key(document, { key: "ArrowLeft" });
    key(document, { key: "ArrowRight", shiftKey: true });
    key(document, { key: "ArrowLeft", shiftKey: true });

    expect(player.engine.seeks).toEqual([105, 100, 130, 100]);
  });

  it("mutes, and unmutes", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    key(document, { key: "m" });
    expect(player.engine.mutedValue).toBe(true);

    key(document, { key: "M" });
    expect(player.engine.mutedValue).toBe(false);
  });

  it("changes the volume with Up and Down, and unmutes on the way up", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      await player.controller.setVolume(0.4);
      await player.controller.setMuted(true);
    });

    key(document, { key: "ArrowUp" });

    // Pressing volume-up on a muted player is a request to hear something, so
    // the unmute happens first and the step applies to the remembered level.
    expect(player.engine.mutedValue).toBe(false);
    expect(player.engine.volumeValue).toBeCloseTo(0.45, 6);

    key(document, { key: "ArrowDown" });
    expect(player.engine.volumeValue).toBeCloseTo(0.4, 6);
  });

  it("flips fullscreen, in the direction the document says", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    key(document, { key: "f" });
    expect(player.engine.calls.enterFullscreen).toBe(1);

    // The browser is the authority on whether it is fullscreen, and jsdom has
    // no implementation — so the fact is stubbed and the *subscription* is what
    // this asserts: the document's event is what flips the direction.
    Object.defineProperty(document, "fullscreenElement", {
      value: document.body,
      configurable: true,
      writable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });

    key(document, { key: "F" });
    expect(player.engine.calls.exitFullscreen).toBe(1);

    Object.defineProperty(document, "fullscreenElement", {
      value: null,
      configurable: true,
      writable: true,
    });
  });

  it("toggles page fullscreen on W and exits on Escape", async () => {
    const player = createTestPlayer();
    const onTogglePageFullscreen = vi.fn();
    const view = renderPlayer(player, {
      pageFullscreen: false,
      onTogglePageFullscreen,
    });
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    key(document, { key: "w" });
    expect(onTogglePageFullscreen).toHaveBeenCalledTimes(1);

    view.rerender(
      <PlayerControllerProvider controller={player.controller}>
        <PlayerRoot
          controller={player.controller}
          pageFullscreen={true}
          onTogglePageFullscreen={onTogglePageFullscreen}
        />
      </PlayerControllerProvider>,
    );

    key(document, { key: "Escape" });
    expect(onTogglePageFullscreen).toHaveBeenCalledTimes(2);
  });

  it("steps frames when the engine can, and asks first when it cannot", async () => {
    const player = createTestPlayer({ capabilities: { frameStep: "supported" }, frameRate: 25 });
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      player.engine.tick(10);
    });

    key(document, { key: "." });
    key(document, { key: "," });
    expect(player.engine.calls.stepFrames).toBe(2);
    // A frame at 25fps is 40ms, and the two steps are taken from the position
    // the previous one landed on.
    expect(player.engine.seeks[0]).toBeCloseTo(10.04, 6);
    expect(player.engine.seeks[1]).toBeCloseTo(10, 6);

    // An engine that says it cannot step frames is not asked: `stepFrames`
    // reports a refusal by throwing, and pressing a full stop should not put a
    // warning in the log.
    const refused = createTestPlayer({ capabilities: { frameStep: "unsupported" } });
    renderPlayer(refused);
    await act(async () => {
      await openMedia(refused, { autoplay: true });
    });
    key(document, { key: "." });
    expect(refused.engine.calls.stepFrames).toBe(0);
    expect(refused.engine.seeks).toEqual([]);
  });

  it("runs nothing at all when the shortcuts are switched off", async () => {
    const player = createTestPlayer();
    renderPlayer(player, { shortcuts: false });
    await act(async () => {
      await openMedia(player);
    });

    key(document, { key: " " });
    expect(player.engine.calls.play).toBe(0);
  });

  it("listens where it was told to, when it was told", async () => {
    const player = createTestPlayer();
    const scope = document.createElement("div");
    document.body.append(scope);
    renderPlayer(player, { shortcutTarget: scope });
    await act(async () => {
      await openMedia(player);
    });

    // The page keeps its own Space, and the player's element has the player's.
    key(document, { key: " " });
    expect(player.engine.calls.play).toBe(0);

    key(scope, { key: " " });
    expect(player.engine.calls.play).toBe(1);

    scope.remove();
  });

  it("brings the controls back when a key is used", async () => {
    vi.useFakeTimers();
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    act(() => {
      vi.advanceTimersByTime(IDLE_HIDE_DELAY_MS);
    });
    expect(bar()).toHaveAttribute("data-visible", "false");

    // A user at the keyboard cannot see what they just changed.
    fireEvent.keyDown(document, { key: " " });
    expect(bar()).toHaveAttribute("data-visible", "true");
    vi.useRealTimers();
  });
});

describe("the keyboard's guards", () => {
  it("leaves a key typed into a text field alone", async () => {
    const player = createTestPlayer();
    renderPlayer(player, { controls: <input type="text" aria-label="Title" /> });
    await act(async () => {
      await openMedia(player);
    });

    const field = screen.getByRole("textbox", { name: "Title" });
    field.focus();
    fireEvent.keyDown(field, { key: " " });
    fireEvent.keyDown(field, { key: "f" });

    // Typing "f" into a title field types an f.
    expect(player.engine.calls.play).toBe(0);
    expect(player.engine.calls.enterFullscreen).toBe(0);
  });

  it("leaves a focused control's own Space alone", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player);
    });

    const stop = screen.getByRole("button", { name: "Stop" });
    stop.focus();
    fireEvent.keyDown(stop, { key: " " });

    // Space on a focused button is a click, which the platform already delivers
    // as one. The player acting on it as well would be two commands per press.
    expect(player.engine.calls.play).toBe(0);
    expect(player.engine.calls.stop).toBe(0);
  });

  it("leaves the app's chords alone", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player);
    });

    fireEvent.keyDown(document, { key: " ", ctrlKey: true });
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    fireEvent.keyDown(document, { key: "f", altKey: true });

    expect(player.engine.calls.play).toBe(0);
    expect(player.engine.calls.enterFullscreen).toBe(0);
  });

  it("does not double-handle a key the focused slider claims", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    await act(async () => {
      await player.controller.setVolume(0.5);
    });
    await act(async () => {
      player.engine.tick(100);
    });

    const volume = screen.getByRole("slider", { name: "Volume" });
    volume.focus();
    fireEvent.keyDown(volume, { key: "ArrowUp" });

    // One press, one volume change: the slider's own step, and not the
    // player's ±0.05 as well. The player declines an arrow aimed at a control
    // that handles arrows — and the arrows are not a seek, either.
    expect(player.engine.calls.setVolume).toBe(2);
    expect(player.engine.volumeValue).toBeCloseTo(0.51, 6);
    expect(player.engine.seeks).toEqual([]);
  });

  it("ignores a key that repeats when repeating is not a gesture", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player);
    });

    fireEvent.keyDown(document, { key: " ", repeat: true });
    expect(player.engine.calls.play).toBe(0);

    fireEvent.keyDown(document, { key: "ArrowRight", repeat: true });
    // Seeking on a held arrow is how every player fast-forwards.
    expect(player.engine.seeks).toEqual([5]);
  });
});

describe("auto-hiding", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Renders a loaded player with fake timers already installed. */
  async function renderIdlePlayer(): Promise<TestPlayer> {
    vi.useFakeTimers();
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });
    return player;
  }

  const advance = (ms: number): void => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };

  it("hides the bar after a few seconds of stillness, and takes it out of the tab order", async () => {
    await renderIdlePlayer();

    expect(bar()).toHaveAttribute("data-visible", "true");
    advance(IDLE_HIDE_DELAY_MS);

    expect(bar()).toHaveAttribute("data-visible", "false");
    // A faded bar is still tabbable; `inert` is what stops a keyboard user
    // landing on buttons they cannot see.
    expect(bar()).toHaveAttribute("inert");
  });

  it("shows the bar again on any interaction, and counts the seconds again", async () => {
    await renderIdlePlayer();
    advance(IDLE_HIDE_DELAY_MS);
    expect(bar()).toHaveAttribute("data-visible", "false");

    const root = document.querySelector('[data-slot="player-root"]') as HTMLElement;
    fireEvent.pointerMove(root);
    expect(bar()).toHaveAttribute("data-visible", "true");
    expect(bar()).not.toHaveAttribute("inert");

    // The countdown restarts rather than continuing from where it was.
    advance(IDLE_HIDE_DELAY_MS - 1);
    expect(bar()).toHaveAttribute("data-visible", "true");
    advance(1);
    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("keeps the bar up while the pointer is over the controls bar, and hides when resting over video", async () => {
    await renderIdlePlayer();
    const root = document.querySelector('[data-slot="player-root"]') as HTMLElement;

    // Resting motionless over the video hides controls after the idle delay.
    fireEvent.pointerEnter(root);
    advance(IDLE_HIDE_DELAY_MS);
    expect(bar()).toHaveAttribute("data-visible", "false");

    // Hovering over the controls bar itself keeps the buttons up.
    fireEvent.pointerMove(root);
    fireEvent.pointerEnter(bar());
    advance(IDLE_HIDE_DELAY_MS * 4);
    expect(bar()).toHaveAttribute("data-visible", "true");
  });

  it("keeps letter and arrow shortcuts working while a toolbar button has focus", async () => {
    const player = createTestPlayer();
    renderPlayer(player);
    await act(async () => {
      await openMedia(player, { autoplay: true });
    });

    const stop = screen.getByRole("button", { name: "Stop" });
    stop.focus();
    fireEvent.keyDown(stop, { key: "k" });
    expect(player.engine.calls.pause).toBe(1);

    fireEvent.keyDown(stop, { key: "m" });
    expect(player.engine.mutedValue).toBe(true);
  });

  it("keeps the bar up while the focus is inside it", async () => {
    await renderIdlePlayer();

    screen.getByRole("button", { name: "Pause" }).focus();
    advance(IDLE_HIDE_DELAY_MS * 4);

    // A keyboard user tabbed to a control they are about to press; hiding it
    // would take the focus ring with it.
    expect(bar()).toHaveAttribute("data-visible", "true");
  });

  it("never hides an error, however still the user is", async () => {
    const player = await renderIdlePlayer();
    await act(async () => {
      player.engine.failWith(retryable);
    });

    advance(IDLE_HIDE_DELAY_MS * 4);

    // The failure has something to say, and it must not fade out mid-sentence.
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(bar()).toHaveAttribute("data-visible", "true");
  });

  it("never hides while the player is working", async () => {
    const player = await renderIdlePlayer();
    await act(async () => {
      player.engine.stall();
      await Promise.resolve();
    });

    advance(IDLE_HIDE_DELAY_MS * 4);

    expect(statusOf(player)).toBe("buffering");
    expect(bar()).toHaveAttribute("data-visible", "true");
  });

  it("reveals the exit control on fullscreen transitions after the stage goes idle", async () => {
    vi.useFakeTimers();
    const player = createTestPlayer();
    const view = renderPlayer(player, { overlayControls: true });
    await act(async () => {
      await openMedia(player, { autoplay: false });
    });
    for (const mode of [{ pageFullscreen: true }, {}, { fullscreenActive: true }, {}]) {
      advance(IDLE_HIDE_DELAY_MS);
      expect(bar()).toHaveAttribute("inert");
      view.rerender(
        <PlayerControllerProvider controller={player.controller}>
          <PlayerRoot controller={player.controller} overlayControls {...mode} />
        </PlayerControllerProvider>,
      );
      expect(bar()).toHaveAttribute("data-visible", "true");
      expect(bar()).not.toHaveAttribute("inert");
    }
  });

  it("hides overlay controls after idle delay even while paused, and toggles manually with H", async () => {
    vi.useFakeTimers();
    const player = createTestPlayer();
    renderPlayer(player, { overlayControls: true });
    await act(async () => {
      await openMedia(player, { autoplay: false });
    });

    expect(bar()).toHaveAttribute("data-visible", "true");
    advance(IDLE_HIDE_DELAY_MS);
    expect(bar()).toHaveAttribute("data-visible", "false");

    // Pressing H manually brings the floating toolbar back and hides it again.
    fireEvent.keyDown(document, { key: "h" });
    expect(bar()).toHaveAttribute("data-visible", "true");

    fireEvent.keyDown(document, { key: "h" });
    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("hides immediately when the pointer leaves the player and does not get trapped by pointer focus", async () => {
    await renderIdlePlayer();
    const root = document.querySelector('[data-slot="player-root"]') as HTMLElement;
    const pauseButton = screen.getByRole("button", { name: "Pause" });

    // Simulate pointer-driven focus on a toolbar button (e.g., clicking a button or closing a popover).
    fireEvent.pointerDown(pauseButton, { pointerType: "mouse" });
    pauseButton.focus();

    // Pointer moves off the controls bar, then leaves the player: HUD hides cleanly instead of sticking.
    fireEvent.pointerLeave(bar(), { pointerType: "mouse" });
    fireEvent.pointerLeave(root, { pointerType: "mouse" });
    expect(bar()).toHaveAttribute("data-visible", "false");
  });

  it("ignores pointerup on the viewport when pointerdown originated elsewhere (drag release)", async () => {
    vi.useFakeTimers();
    try {
      const player = createTestPlayer();
      renderPlayer(player, { gestures: true, overlayControls: true });
      await act(async () => {
        await openMedia(player, { autoplay: true });
      });

      const viewport = document.querySelector<HTMLElement>('[data-slot="player-viewport"]')!;
      // Releasing a drag started on the timeline over the viewport must NOT pause.
      fireEvent.pointerUp(viewport, {
        pointerId: 1,
        button: 0,
        pointerType: "mouse",
        clientX: 100,
        clientY: 100,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(player.engine.calls.pause).toBe(0);

      // A genuine click starting and ending on the viewport DOES toggle pause.
      fireEvent.pointerDown(viewport, {
        pointerId: 2,
        button: 0,
        pointerType: "mouse",
        clientX: 100,
        clientY: 100,
      });
      fireEvent.pointerUp(viewport, {
        pointerId: 2,
        button: 0,
        pointerType: "mouse",
        clientX: 102,
        clientY: 101,
      });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(player.engine.calls.pause).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
