/**
 * Suite 05 — Real media decoding, multi-file queue auto-advance, dual/ASS/VTT
 * subtitles, picker handle + transform controls, undecodable MKV error card,
 * black-screen (videoWidth === 0) recovery card, and web drop refusals.
 */

import { expect, test } from "@playwright/test";

import { assertVideoHasDecodedFrame } from "./support/assertions";
import {
  currentTime,
  dropFiles,
  duration,
  fixture,
  mediaElement,
  readManifest,
  watchConsole,
} from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("05 playback formats, subtitles, and error recovery", () => {
  test("plays MP4 with decoded video frames, advancing clock, and timeline seek", async ({
    page,
  }) => {
    const manifest = await readManifest();
    const mp4 = manifest.media.find((entry) => entry.name === "direct-play.mp4");
    expect(mp4).toBeDefined();

    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture(mp4?.path ?? "direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);

    await expect
      .poll(() => duration(page), { message: "metadata should arrive" })
      .toBeCloseTo(mp4?.seconds ?? 6, 0);

    const first = await currentTime(page);
    await expect
      .poll(() => currentTime(page), { message: "playback should advance" })
      .toBeGreaterThan(first + 0.5);

    const timeline = page.locator('[data-slot="media-timeline"] [data-slot="slider"]');
    await expect(timeline).toBeVisible();
    const box = await timeline.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width * 0.68, box!.y + box!.height / 2);
    await expect.poll(() => currentTime(page)).toBeGreaterThan(3.5);

    expect(errors).toEqual([]);
  });

  test("supports smooth pointer-drag scrubbing, drag-off-timeline without false pause, viewport click pause, and Space after toolbar click", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);
    await expect.poll(() => duration(page)).toBeCloseTo(6, 0);

    const timelineRoot = page.locator('[data-slot="media-timeline"]');
    const slider = timelineRoot.locator('[data-slot="slider"]');
    const viewport = page.locator('[data-slot="player-viewport"]');
    await expect(slider).toBeVisible();

    const sliderBox = await slider.boundingBox();
    const viewportBox = await viewport.boundingBox();
    expect(sliderBox).not.toBeNull();
    expect(viewportBox).not.toBeNull();

    // 1. Pointer drag while playing -> enters preview during drag, commits accurately on release.
    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.15, sliderBox!.y + sliderBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.65, sliderBox!.y + sliderBox!.height / 2, {
      steps: 8,
    });
    await expect(timelineRoot).toHaveAttribute("data-scrub", "preview");
    await page.mouse.up();
    await expect(timelineRoot).toHaveAttribute("data-scrub", "idle");
    await expect.poll(() => currentTime(page)).toBeGreaterThan(3.2);
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);

    // 2. Dragging timeline and releasing over the video viewport must NOT toggle pause.
    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.5, sliderBox!.y + sliderBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.25, viewportBox!.y + viewportBox!.height * 0.35, {
      steps: 6,
    });
    await page.mouse.up();
    await expect(timelineRoot).toHaveAttribute("data-scrub", "idle");
    await expect.poll(() => currentTime(page)).toBeLessThan(2.5);
    await page.waitForTimeout(300);
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);

    // 3. Single click on video viewport pauses; dragging timeline while paused keeps it paused.
    await page.mouse.click(
      viewportBox!.x + viewportBox!.width * 0.5,
      viewportBox!.y + viewportBox!.height * 0.35,
    );
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.paused))
      .toBe(true);

    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.2, sliderBox!.y + sliderBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox!.x + sliderBox!.width * 0.72, sliderBox!.y + sliderBox!.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
    await expect(timelineRoot).toHaveAttribute("data-scrub", "idle");
    await expect.poll(() => currentTime(page)).toBeGreaterThan(3.8);
    expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

    // 4. Mouse-clicking Mute button and then pressing Space must toggle playback (not unmute!).
    await page.getByRole("button", { name: "Mute", exact: true }).click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
    await page.keyboard.press(" ");
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
    expect(await video.evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);

    expect(errors).toEqual([]);
  });

  test("queues multi-file drop and auto-advances from MP4 to WebM with real decoded frames", async ({
    page,
  }) => {
    const manifest = await readManifest();
    const first = manifest.media.find((entry) => entry.name === "direct-play.mp4");
    const second = manifest.media.find((entry) => entry.name === "alternate.webm");
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    await page.goto(BASE);
    await dropFiles(page, [
      await fixture(first?.path ?? "direct-play.mp4"),
      await fixture(second?.path ?? "alternate.webm"),
    ]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);
    await expect.poll(() => duration(page)).toBeCloseTo(first?.seconds ?? 6, 0);

    await expect
      .poll(() => duration(page), { message: "queue should advance to webm", timeout: 25_000 })
      .toBeCloseTo(second?.seconds ?? 4, 0);
    await assertVideoHasDecodedFrame(video);

    const mime = await video.evaluate((node) => (node as HTMLVideoElement).currentSrc.slice(0, 5));
    expect(mime).toBe("blob:");
  });

  test("renders ASS dialogue without comments or override tags and persists VTT across navigation", async ({
    page,
  }) => {
    const manifest = await readManifest();
    const ass = manifest.subtitles.find((entry) => entry.name === "styled.ass");
    expect(ass).toBeDefined();

    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await expect.poll(() => duration(page)).toBeGreaterThan(5);

    await dropFiles(page, [await fixture(ass?.path ?? "subtitles/styled.ass")]);
    const overlay = page.locator('[data-slot="subtitle-overlay"]');
    await expect(overlay).toBeVisible();

    await video.evaluate((el: HTMLVideoElement) => {
      el.pause();
      el.currentTime = 4.1;
    });

    await expect(
      overlay.getByText("Coloured, and the tags are not text.", { exact: false }),
    ).toBeVisible();
    const comment = ass?.absent[0] ?? "This line is a comment";
    await expect(page.getByText(comment, { exact: false })).toHaveCount(0);
    await expect(page.getByText("{", { exact: false })).toHaveCount(0);

    // Replace with VTT subtitle and confirm persistence across round-trip to library.
    await dropFiles(page, [await fixture("subtitles/sample.vtt")]);
    await video.evaluate((el: HTMLVideoElement) => {
      el.currentTime = 1;
    });
    const cue = overlay.getByText("The first line.", { exact: true });
    await expect(cue).toBeVisible();

    await page.getByRole("button", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await page
      .locator('[data-slot="mini-player-bar"]')
      .getByRole("button", { name: "Now Playing" })
      .click();
    await expect(cue).toBeVisible();
  });

  test("plays a picker handle and supports video fit, rotation, sleep timer, and playback rate", async ({
    page,
  }) => {
    await page.addInitScript(
      async ({ base64, name }) => {
        const picked = (async () => {
          const root = await navigator.storage.getDirectory();
          const handle = await root.getFileHandle(name, { create: true });
          const writer = await handle.createWritable();
          await writer.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
          await writer.close();
          return handle;
        })();
        Object.defineProperty(window, "showOpenFilePicker", {
          value: async () => [await picked],
        });
      },
      await fixture("direct-play.mp4"),
    );

    await page.goto(BASE);
    await page.getByRole("button", { name: "Open file", exact: true }).first().click();
    const video = mediaElement(page);
    await assertVideoHasDecodedFrame(video);

    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.paused))
      .toBe(true);

    const player = page.locator('[data-slot="player-screen"]');
    const toolsTrigger = page.locator('[data-slot="hud-tools-trigger"]');
    await toolsTrigger.click();
    await page.getByRole("button", { name: /Rotate/ }).click();
    await page.getByRole("button", { name: "Crop", exact: true }).click();
    await expect(video).toHaveCSS("object-fit", "cover");
    await expect(player).toHaveAttribute("data-rotation", "90");

    const surface = await page.locator('[data-slot="player-surface"]').boundingBox();
    const picture = await video.boundingBox();
    expect(Math.abs((surface?.width ?? 0) - (picture?.width ?? -10))).toBeLessThan(2);

    await page.getByRole("button", { name: "15 min", exact: true }).click();
    const cancelSleepBtn = page
      .locator('[data-slot="player-top-overlay"]')
      .getByRole("button", { name: "Cancel sleep timer" });
    await expect(cancelSleepBtn).toBeVisible();
    await cancelSleepBtn.click();
    await expect(cancelSleepBtn).toHaveCount(0);

    await page.keyboard.press("]");
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.25);
  });

  test("shows in-stage recovery card for undecodable MKV without a false Retry button", async ({
    page,
  }) => {
    await page.goto(BASE);
    await dropFiles(page, [await fixture("undecodable.mkv")]);

    const recovery = page.locator('[data-slot="playback-recovery"]');
    await expect(recovery).toBeVisible({ timeout: 20_000 });
    await expect(recovery).toHaveAttribute("role", "alert");
    await expect(recovery.getByRole("button", { name: "Try again" })).toHaveCount(0);

    await recovery.getByRole("button", { name: "Media diagnostics" }).click();
    const inspector = page.getByRole("dialog");
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText("Matroska");
  });

  test("detects audio-playing-with-black-video (videoWidth === 0) and offers in-stage recovery card", async ({
    page,
  }) => {
    // Simulate a WebView decoding audio while failing to decode the video track (videoWidth === 0),
    // such as WMV/HEVC on Linux WebKitGTK.
    await page.addInitScript(() => {
      Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
        configurable: true,
        get() {
          return 0;
        },
      });
    });

    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const recovery = page.locator('[data-slot="playback-recovery"]');
    await expect(recovery).toBeVisible({ timeout: 8_000 });
    await expect(recovery).toHaveAttribute("role", "alert");
    await expect(recovery).toContainText("Video track could not be decoded");

    // Non-fatal black-screen notice can be dismissed cleanly.
    await recovery.getByRole("button", { name: "Dismiss" }).click();
    await expect(recovery).toHaveCount(0);
  });

  test("refuses local playlists and non-media files on web with clear notices", async ({
    page,
  }) => {
    const manifest = await readManifest();
    await page.goto(BASE);

    await dropFiles(page, [await fixture(manifest.playlist.path, manifest.playlist.name)]);
    const notices = page.locator('[data-slot="drop-notices"]');
    await expect(notices).toBeVisible();
    await expect(notices).toContainText(manifest.playlist.name);
    await expect(notices).toContainText("desktop build");
    await expect(mediaElement(page)).toHaveCount(0);

    await dropFiles(page, [await fixture(manifest.notMedia.path, manifest.notMedia.name)]);
    await expect(notices).toBeVisible();
    await expect(notices).toContainText(manifest.notMedia.name);
    await expect(mediaElement(page)).toHaveCount(0);
  });
});
