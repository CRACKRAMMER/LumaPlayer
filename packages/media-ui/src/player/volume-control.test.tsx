/**
 * The volume control.
 *
 * The interesting claims here are about *where the number comes from*. A volume
 * slider is the easiest place in a player to keep a local copy of the value and
 * drift from the engine: the user drags to 40%, a device change puts the element
 * back at 100%, and the slider goes on showing 40%. So the assertions are mostly
 * "the slider shows what the engine reported", driven through the controller
 * rather than through a click.
 */

import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createTestPlayer, openMedia, renderInPlayer } from "../testing/harness";
import { VOLUME_SLIDER_STEP, VolumeControl } from "./volume-control";

const slider = (): HTMLElement => screen.getByRole("slider", { name: "Volume" });
const valueNow = (): number => Number(slider().getAttribute("aria-valuenow"));

/**
 * Press a key on the slider, and let the controller's answer land.
 *
 * Awaited rather than dispatched and asserted in the same tick: the slider's
 * `onValueChange` calls `controller.setVolume`, and the controller reports the
 * level *after* awaiting the engine — a microtask later. The slider is painted
 * from that report, which is the whole point of the next test, so a test that
 * asserted in the same tick would be asserting against its own impatience.
 */
async function pressKey(key: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(slider(), { key });
  });
}

describe("what the control shows", () => {
  it("shows the engine's own level, as a percentage a screen reader can say", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);

    await act(async () => {
      await player.controller.setVolume(0.8);
    });

    expect(valueNow()).toBeCloseTo(0.8, 6);
    // Radix's own range is 0–1, which is not a number anyone speaks.
    expect(slider()).toHaveAttribute("aria-valuetext", "80%");
  });

  it("follows the engine rather than what was last asked for", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);

    await act(async () => {
      await player.controller.setVolume(0.4);
    });
    expect(valueNow()).toBeCloseTo(0.4, 6);

    await act(async () => {
      // A device change, or the engine clamping: no click produced this.
      await player.engine.setVolume(0.25);
    });

    expect(valueNow()).toBeCloseTo(0.25, 6);
    expect(slider()).toHaveAttribute("aria-valuetext", "25%");
  });

  it("carries the mute button beside it", async () => {
    const player = createTestPlayer();
    renderInPlayer(<VolumeControl />, player.controller);

    expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
  });

  it("drops the slider but keeps the mute in the compact form", async () => {
    const player = createTestPlayer();
    renderInPlayer(<VolumeControl compact />, player.controller);

    // A horizontal slider has nowhere to be in a mini-player, but the mute is
    // one control's worth of room and the one people reach for.
    expect(screen.queryByRole("slider", { name: "Volume" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
  });
});

describe("changing the level", () => {
  it("sends the slider's own step to the controller, one per key press", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);
    await act(async () => {
      await player.controller.setVolume(0.5);
    });
    const before = player.engine.calls.setVolume;

    slider().focus();
    await pressKey("ArrowRight");

    expect(player.engine.calls.setVolume).toBe(before + 1);
    expect(player.engine.volumeValue).toBeCloseTo(0.5 + VOLUME_SLIDER_STEP, 6);
    // And the *paint* followed the report: the slider moved because the engine
    // said so, not because the key said so.
    expect(valueNow()).toBeCloseTo(0.51, 6);
  });

  it("jumps to the ends with Home and End", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);
    await act(async () => {
      await player.controller.setVolume(0.5);
    });

    slider().focus();
    await pressKey("End");
    expect(player.engine.volumeValue).toBeCloseTo(1, 6);
    expect(valueNow()).toBeCloseTo(1, 6);

    await pressKey("Home");
    expect(player.engine.volumeValue).toBeCloseTo(0, 6);
    expect(valueNow()).toBeCloseTo(0, 6);
  });

  it("does not move past the ends of its range", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);
    await act(async () => {
      await player.controller.setVolume(1);
    });

    slider().focus();
    await pressKey("ArrowRight");

    // The request goes out at 1.01 and the controller clamps it, so the level
    // is unchanged and the slider does not creep past the top of its track.
    expect(player.engine.volumeValue).toBeCloseTo(1, 6);
    expect(valueNow()).toBeCloseTo(1, 6);
  });

  it("takes the level down to silence and up again", async () => {
    const player = createTestPlayer();
    await openMedia(player, { autoplay: true });
    renderInPlayer(<VolumeControl />, player.controller);

    slider().focus();
    await pressKey("Home");
    expect(valueNow()).toBeCloseTo(0, 6);

    await pressKey("ArrowRight");
    expect(valueNow()).toBeCloseTo(VOLUME_SLIDER_STEP, 6);
  });
});
