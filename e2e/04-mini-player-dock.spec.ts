/**
 * Suite 04 — 100% full-width 3-zone MiniPlayerBar dock, interactive scrub &
 * volume controls, mobile compact dock, and mixed audio/video media node continuity.
 */

import { expect, test } from "@playwright/test";

import { assertAlignedWithMain, assertFullWidth, createSyntheticWav } from "./support/assertions";
import { currentTime, dropFiles, duration, fixture, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("04 full-width mini-player dock and continuity", () => {
  test("spans 100% width on 1920x1080 and 1280x720 with interactive timeline scrubbing and volume", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    await expect(mediaElement(page)).toBeVisible();
    await expect.poll(() => duration(page)).toBeGreaterThan(5);
    await expect(page.locator('[data-slot="mini-player-bar"]')).toHaveCount(0);

    await page.getByRole("button", { name: "Back to library" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Library", exact: true }),
    ).toBeVisible();

    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible();
    await expect(miniBar).toContainText("direct-play.mp4");

    // Desktop sidebar spans 100% height and MiniPlayerBar aligns flush with #luma-main on 1920x1080.
    await assertAlignedWithMain(page, miniBar);

    // Desktop 3-zone controls: Prev/Play-Pause/Next, interactive timeline, volume, expand, stop.
    await expect(miniBar.getByRole("button", { name: "Previous" })).toBeVisible();
    await expect(miniBar.getByRole("button", { name: "Next" })).toBeVisible();
    const timelineSlider = miniBar.locator('[data-slot="media-timeline"] [data-slot="slider"]');
    await expect(timelineSlider).toBeVisible();
    await expect(miniBar.getByRole("slider", { name: "Volume" })).toBeVisible();

    // Scrubbing the MiniPlayerBar timeline seeks the parked active video element.
    const sliderBox = await timelineSlider.boundingBox();
    expect(sliderBox).not.toBeNull();
    await page.mouse.click(sliderBox!.x + sliderBox!.width * 0.7, sliderBox!.y + sliderBox!.height / 2);
    await expect
      .poll(() =>
        page.locator("video").evaluate((node: HTMLVideoElement) => node.currentTime),
      )
      .toBeGreaterThan(3.5);

    // Mute button inside MiniPlayerBar toggles live audio state.
    await miniBar.getByRole("button", { name: "Mute", exact: true }).click();
    await expect
      .poll(() => page.locator("video").evaluate((node: HTMLVideoElement) => node.muted))
      .toBe(true);

    // Still aligned flush with #luma-main and full-height sidebar at 1280x720.
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertAlignedWithMain(page, miniBar);

    // Expand back to PlayerScreen without losing active media.
    await miniBar.getByRole("button", { name: "Now Playing" }).click();
    await expect(mediaElement(page)).toBeVisible();
    await expect(miniBar).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("retires inactive media nodes and preserves state across mixed audio/video transitions", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [
      createSyntheticWav("tone.wav"),
      await fixture("direct-play.mp4"),
      createSyntheticWav("other.wav"),
    ]);

    const audio = page.locator("audio");
    const video = page.locator("video");
    await expect(audio).toHaveCount(1);
    await expect
      .poll(() => audio.evaluate((el: HTMLMediaElement) => el.currentTime))
      .toBeGreaterThan(0.05);

    const original = await audio.elementHandle();
    await audio.evaluate((node: HTMLMediaElement) => {
      node.playbackRate = 1.25;
      node.volume = 0.65;
    });
    await page.getByRole("button", { name: "Mute", exact: true }).click();
    await page.getByRole("button", { name: "Back to library" }).click();

    const mini = page.locator('[data-slot="mini-player-bar"]');
    await expect(mini).toBeVisible();
    await assertAlignedWithMain(page, mini);
    expect(await original?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(
      true,
    );

    await mini.getByRole("button", { name: "Next", exact: true }).click();
    await expect
      .poll(() => video.evaluate((el: HTMLMediaElement) => el.currentTime))
      .toBeGreaterThan(0.05);

    const movie = await video.elementHandle();
    expect(
      await video.evaluate((n: HTMLMediaElement) => [n.muted, n.volume, n.playbackRate]),
    ).toEqual([true, 0.65, 1.25]);
    expect(
      await original?.evaluate((el: HTMLMediaElement) => el.paused && !el.hasAttribute("src")),
    ).toBe(true);

    await mini.getByRole("button", { name: "Now Playing" }).click();
    await expect(video).toBeVisible();
    expect(await movie?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(true);

    await video.evaluate((el: HTMLMediaElement) => {
      el.currentTime = el.duration - 0.1;
    });
    await expect(audio).toHaveCount(1);
    await expect
      .poll(() => audio.evaluate((el: HTMLMediaElement) => el.currentTime))
      .toBeGreaterThan(0.05);
    expect(await original?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(
      true,
    );
    expect(
      await movie?.evaluate((el: HTMLMediaElement) => el.paused && !el.hasAttribute("src")),
    ).toBe(true);
    expect(
      await audio.evaluate((n: HTMLMediaElement) => [n.muted, n.volume, n.playbackRate]),
    ).toEqual([true, 0.65, 1.25]);
    await expect(page.locator("audio,video")).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test("renders compact full-width single-row MiniPlayerBar on mobile 390x844 and closes on Stop", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    await expect(mediaElement(page)).toBeVisible();
    await expect.poll(() => currentTime(page)).toBeGreaterThan(0.05);

    await page.getByRole("button", { name: "Back to library" }).click();
    const mini = page.locator('[data-slot="mini-player-bar"]');
    await expect(mini).toBeVisible();
    await assertFullWidth(page, mini);

    const miniBox = await mini.boundingBox();
    expect(miniBox!.height).toBeLessThanOrEqual(80);

    await mini.getByRole("button", { name: "Stop playback" }).click();
    await expect(mini).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
