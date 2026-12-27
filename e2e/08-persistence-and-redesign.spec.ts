/**
 * Suite 08 — Persistence across reload (preferences, paused MiniPlayerBar
 * restoration, date-grouped History replay), collapsible Cinema Focus sidebar,
 * 100% Page Fullscreen HUD control parity, 3-tab Companion Panel, timeline
 * hover timestamp & remaining toggle, Playlists empty-state integrity + Cmd+K
 * search, and Settings clear-all wipe.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  assertAlignedWithMain,
  assertVideoHasDecodedFrame,
  createSyntheticPng,
} from "./support/assertions";
import { currentTime, dropFiles, duration, fixture, FIXTURES, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";
const STREAM_URL = "https://media.luma.test/cinema-sample.mp4";

async function mountMockStreamRoute(page: Page): Promise<void> {
  const bytes = await readFile(join(FIXTURES, "direct-play.mp4"));
  await page.route(STREAM_URL, async (route) => {
    const rangeHeader = route.request().headers()["range"];
    if (rangeHeader) {
      const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(Number(match[2]), bytes.byteLength - 1) : bytes.byteLength - 1;
      const slice = bytes.subarray(start, end + 1);
      await route.fulfill({
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "accept-ranges": "bytes",
          "content-range": `bytes ${start}-${end}/${bytes.byteLength}`,
          "content-length": String(slice.byteLength),
          "access-control-allow-origin": "*",
        },
        body: slice,
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "video/mp4",
        "accept-ranges": "bytes",
        "content-length": String(bytes.byteLength),
        "access-control-allow-origin": "*",
      },
      body: bytes,
    });
  });
}

test.describe("08 persistence, sidebar focus, fullscreen parity, and companion panel", () => {
  test("collapses sidebar with persistence and auto-collapses into Cinema Focus on PlayerScreen", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");
    const expandedBox = await sidebar.boundingBox();
    expect(expandedBox).not.toBeNull();
    expect(expandedBox!.width).toBeGreaterThanOrEqual(240);

    // Manual collapse persists across reload.
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");
    await expect
      .poll(async () => (await sidebar.boundingBox())?.width ?? 999)
      .toBeLessThanOrEqual(66);

    await page.reload();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    // Entering PlayerScreen auto-collapses sidebar into Cinema Focus; returning restores expanded state.
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    await expect(mediaElement(page)).toBeVisible();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");

    await page.getByRole("button", { name: "Back to library" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    expect(errors).toEqual([]);
  });

  test("preserves 100% HUD control parity (Speed, Subtitles, Display & Tools) inside Page Fullscreen", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4"), await fixture("subtitles/sample.vtt")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);

    // Enter Page Fullscreen.
    await page.keyboard.press("w");
    const player = page.locator('[data-slot="player-screen"]');
    await expect(player).toHaveAttribute("data-page-fullscreen", "true");

    // 1. Speed popover works inside Page Fullscreen.
    await page.locator('[data-slot="hud-speed-trigger"]').click();
    await page.getByRole("button", { name: "1.5×", exact: true }).click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(1.5);

    // 2. Display & Tools popover (Video fit + Sleep Timer) works inside Page Fullscreen.
    await page.locator('[data-slot="hud-tools-trigger"]').click();
    await page.getByRole("button", { name: "Crop", exact: true }).click();
    await expect(video).toHaveCSS("object-fit", "cover");
    await page.getByRole("button", { name: "15 min", exact: true }).click();
    await expect(
      page
        .locator('[data-slot="player-top-overlay"]')
        .getByRole("button", { name: "Cancel sleep timer" }),
    ).toBeVisible();

    // 3. Subtitles popover & Dual Subtitle Studio drawer open inside Page Fullscreen.
    await page.locator('[data-slot="hud-subtitles-trigger"]').click();
    await page.getByRole("button", { name: "Dual Subtitle Studio", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    // Still in Page Fullscreen after closing drawer!
    await expect(player).toHaveAttribute("data-page-fullscreen", "true");

    expect(errors).toEqual([]);
  });

  test("switches 3-tab Companion Panel (Queue, Lyrics, Chapters) and shows timeline hover preview + time mode toggle", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4"), await fixture("subtitles/sample.vtt")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await expect.poll(() => duration(page)).toBeGreaterThan(5);

    // Open Companion Panel.
    await page
      .locator('[data-slot="player-top-overlay"]')
      .getByRole("button", { name: "Side panel", exact: true })
      .click();
    const panel = page.locator('[data-slot="player-companion-panel"]');
    await expect(panel).toBeVisible();

    // Verify Lyrics tab (auto-selected when cues exist) renders synced cues & seeks on click.
    const lyricsTab = panel.getByRole("tab", { name: "Lyrics" });
    await expect(lyricsTab).toHaveAttribute("aria-selected", "true");
    const cueBtn = panel.getByRole("button", { name: /The second line/ });
    await expect(cueBtn).toBeVisible();
    await cueBtn.click();
    await expect.poll(() => currentTime(page)).toBeGreaterThanOrEqual(2.8);

    // Switch to Queue tab.
    await panel.getByRole("tab", { name: "Queue" }).click();
    await expect(panel.locator('[data-slot="queue-row-title"]')).toHaveText(["direct-play.mp4"]);

    // Switch to Chapters tab.
    await panel.getByRole("tab", { name: "Chapters" }).click();
    await expect(panel.getByText("No chapter markers were found in this media.")).toBeVisible();

    // Hover timeline -> hover preview bubble appears with formatted time.
    const slider = page.locator('[data-slot="media-timeline"] [data-slot="slider"]');
    const box = await slider.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height / 2);
    const preview = page.locator('[data-slot="timeline-preview"]');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveText(/\d+:\d{2}/);

    // Click right-hand time readout -> toggles between remaining (-00:xx) and total (00:xx).
    const toggle = page.locator('[data-slot="time-mode-toggle"]');
    await expect(toggle).toBeVisible();
    const before = (await toggle.innerText()).trim();
    await toggle.click();
    const after = (await toggle.innerText()).trim();
    expect(after).not.toBe(before);

    expect(errors).toEqual([]);
  });

  test("persists playback preferences, restores paused MiniPlayerBar session across reload, and groups History by date with replay", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await mountMockStreamRoute(page);
    await page.goto(BASE);

    // Open replayable URL stream.
    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("menuitem", { name: "Open URL" }).click();
    const urlDialog = page.getByRole("dialog");
    await urlDialog.locator("#luma-open-url-input").fill(STREAM_URL);
    await urlDialog.getByRole("button", { name: "Play now" }).click();

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);

    // Adjust playback rate and mute -> persisted in playback preferences.
    await page.locator('[data-slot="hud-speed-trigger"]').click();
    await page.getByRole("button", { name: "1.5×", exact: true }).click();
    await page.keyboard.press("m");
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => [el.muted, el.playbackRate])).toEqual([
      true,
      1.5,
    ]);

    // Return to library (cold startup lands on #/library) and reload the app.
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Back to library" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Library", exact: true }),
    ).toBeVisible();
    await page.reload();

    // Restored paused in MiniPlayerBar on Library screen!
    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible({ timeout: 10_000 });
    await expect(miniBar).toContainText("cinema-sample.mp4");

    const restoredVideo = page.locator("video");
    await expect(restoredVideo).toHaveCount(1);
    await expect
      .poll(() =>
        restoredVideo.evaluate((el: HTMLVideoElement) => ({
          paused: el.paused,
          muted: el.muted,
          rate: el.playbackRate,
        })),
      )
      .toEqual({ paused: true, muted: true, rate: 1.5 });

    // Date-grouped History shows "Today" with Stream URL entry and replays directly.
    await sidebar.getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("heading", { name: "Today", level: 3 })).toBeVisible();
    const historyRow = page.getByRole("button", { name: /cinema-sample\.mp4/ }).first();
    await expect(historyRow).toBeVisible();
    await historyRow.click();
    await expect(mediaElement(page)).toBeVisible();
    await assertVideoHasDecodedFrame(mediaElement(page));

    // Settings Clear All Data wipes persisted session, playback preferences, and History.
    await page.getByRole("button", { name: "Back to library" }).click();
    await sidebar.getByRole("button", { name: "Settings & Diagnostics" }).click();
    await page.getByRole("button", { name: "Clear all library data" }).click();
    const alert = page.getByRole("alertdialog");
    await alert.getByRole("button", { name: "Clear everything" }).click();
    await expect(alert).toBeHidden();

    // After reload, MiniPlayerBar does not return and History is empty.
    await page.reload();
    await expect(page.locator('[data-slot="mini-player-bar"]')).toHaveCount(0);
    await sidebar.getByRole("button", { name: "History" }).click();
    await expect(page.getByText("No playback history yet")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("renders a single Playlists empty state and indexes created playlists in Cmd+K Command Palette", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "Playlists" }).click();

    // Exactly one empty-state heading (no duplicated empty states).
    await expect(page.getByText("No playlists yet")).toHaveCount(1);

    // Create a playlist.
    await page.getByPlaceholder("New playlist name...").fill("Weekend Cinema");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Weekend Cinema", level: 3 })).toBeVisible();

    // Navigate away, then jump directly back via Command Palette playlist search.
    await sidebar.getByRole("button", { name: "Library" }).click();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog");
    await palette.locator("input").fill("Weekend");
    const option = palette.getByRole("option", { name: /Weekend Cinema/ });
    await expect(option).toBeVisible();
    await option.click();

    await expect(page.getByRole("heading", { name: "Weekend Cinema", level: 3 })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("opens raster images in native Image Viewer with zoom/rotate/HUD hide and compact image MiniPlayerBar", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    await dropFiles(page, [createSyntheticPng("studio-photo.png", 96, 64)]);

    const screen = page.locator('[data-slot="player-screen"]');
    await expect(screen).toHaveAttribute("data-image-mode", "true");

    const img = page.locator('[data-slot="player-surface"] img');
    await expect(img).toBeVisible();
    await expect
      .poll(() =>
        img.evaluate((el: HTMLImageElement) => ({
          complete: el.complete,
          w: el.naturalWidth,
          h: el.naturalHeight,
        })),
      )
      .toEqual({ complete: true, w: 96, h: 64 });

    // No video timeline and never a bogus red "Live" indicator on still images.
    await expect(page.locator('[data-slot="media-timeline"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="timeline-live"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="player-top-overlay"]')).toContainText("PNG · 96×64");

    // Interactive zoom & rotation controls work cleanly.
    const zoomReset = page.locator('[data-slot="image-zoom-reset"]');
    await expect(zoomReset).toContainText("Fit");
    await page.locator('[data-slot="image-zoom-in"]').click();
    await expect(zoomReset).toContainText("125%");
    await expect(screen).toHaveAttribute("data-image-zoomed", "true");

    await page.locator('[data-slot="image-rotate"]').click();
    await expect(screen).toHaveAttribute("data-rotation", "90");

    await zoomReset.click();
    await expect(zoomReset).toContainText("Fit");
    await expect(screen).toHaveAttribute("data-rotation", "0");

    // Manual HUD hide via top-bar button hides floating chrome, and H restores it.
    const topHud = page.locator('[data-slot="player-top-overlay"]');
    const bottomHud = page.locator('[data-slot="player-controls"]');
    await page.locator('[data-slot="hud-hide-button"]').click();
    await expect(topHud).toHaveAttribute("data-visible", "false");
    await expect(bottomHud).toHaveAttribute("data-visible", "false");

    await page.keyboard.press("h");
    await expect(topHud).toHaveAttribute("data-visible", "true");
    await expect(bottomHud).toHaveAttribute("data-visible", "true");

    // Back to Library -> compact image MiniPlayerBar aligned with #luma-main, no Live mark or video timeline.
    await page.getByRole("button", { name: "Back to library" }).click();
    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible();
    await expect(miniBar).toHaveAttribute("data-image-dock", "true");
    await expect(miniBar).toContainText("studio-photo.png");
    await expect(miniBar).toContainText("Image");
    await expect(miniBar.locator('[data-slot="media-timeline"]')).toHaveCount(0);
    await expect(miniBar.locator('[data-slot="timeline-live"]')).toHaveCount(0);
    await assertAlignedWithMain(page, miniBar);

    expect(errors).toEqual([]);
  });

  test("auto-hides floating video HUD while paused after popover interaction and supports H manual toggle", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertVideoHasDecodedFrame(video);

    // Pause the video.
    await page.keyboard.press("k");
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

    // Open and pick from Speed popover — closing it must NOT trap focus on the HUD.
    await page.locator('[data-slot="hud-speed-trigger"]').click();
    await page.getByRole("button", { name: "1.25×", exact: true }).click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(1.25);

    const topHud = page.locator('[data-slot="player-top-overlay"]');
    const bottomHud = page.locator('[data-slot="player-controls"]');

    // Manual H toggle works immediately while paused.
    await page.keyboard.press("h");
    await expect(topHud).toHaveAttribute("data-visible", "false");
    await expect(bottomHud).toHaveAttribute("data-visible", "false");
    await page.keyboard.press("h");
    await expect(topHud).toHaveAttribute("data-visible", "true");

    // Resting mouse over the upper video area auto-hides the HUD even while paused!
    const root = page.locator('[data-slot="player-root"]');
    const box = await root.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height * 0.4);
    await expect(bottomHud).toHaveAttribute("data-visible", "false", { timeout: 5500 });
    await expect(topHud).toHaveAttribute("data-visible", "false");

    expect(errors).toEqual([]);
  });
});
