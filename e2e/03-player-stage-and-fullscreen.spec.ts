/**
 * Suite 03 — Unified cinema floating stage, direct draggable split handle,
 * Page Fullscreen (W / Esc / button), and System Fullscreen (F).
 */

import { expect, test } from "@playwright/test";

import {
  assertElementOverlapsBottomOf,
  assertViewportFilled,
  createSyntheticWav,
} from "./support/assertions";
import { dropFiles, fixture, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("03 player stage, drag split, and dual fullscreen", () => {
  test("renders floating controls over the stage with no legacy Listening/Video-size controls and auto-hides on idle", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await assertViewportFilled(page);

    // Removed legacy controls must stay gone.
    await expect(page.getByRole("button", { name: "Listening" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Theater" })).toHaveCount(0);
    await expect(page.getByRole("slider", { name: "Video size" })).toHaveCount(0);

    const viewport = page.locator('[data-slot="player-viewport"]');
    const controls = page.locator('[data-slot="player-controls"]');
    await expect(controls).toBeVisible();
    await expect(controls).toHaveAttribute("data-overlay", "true");
    await assertElementOverlapsBottomOf(controls, viewport);

    // Hover over controls holds them visible; resting over video auto-hides after 3s.
    const controlsBox = await controls.boundingBox();
    const viewportBox = await viewport.boundingBox();
    expect(controlsBox).not.toBeNull();
    expect(viewportBox).not.toBeNull();

    // Move mouse over the upper middle of the video (away from controls) and wait for idle hide.
    await page.mouse.move(
      viewportBox!.x + viewportBox!.width * 0.5,
      viewportBox!.y + viewportBox!.height * 0.25,
    );
    await expect(controls).toHaveAttribute("data-visible", "false", { timeout: 6_000 });
    await expect(controls).toHaveAttribute("inert", "");

    // Move pointer into controls -> reveals and stays visible beyond idle timeout.
    await page.mouse.move(
      controlsBox!.x + controlsBox!.width * 0.5,
      controlsBox!.y + controlsBox!.height * 0.5,
    );
    await expect(controls).toHaveAttribute("data-visible", "true");

    // Audio playback reuses the exact same unified floating stage.
    await dropFiles(page, [createSyntheticWav("song.wav")]);
    await expect(page.locator('[data-slot="player-controls"]')).toHaveAttribute(
      "data-overlay",
      "true",
    );
    await expect(page.getByRole("button", { name: "Listening" })).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("resizes player stage and side panel via drag handle, persists across reload, resets on dblclick, and collapses past 89%", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const layout = page.locator('[data-slot="player-layout"]');
    const stage = layout.locator('[data-slot="player-layout-media"]');
    const secondary = layout.locator('[data-slot="player-layout-secondary"]');
    const handle = layout.locator('[data-slot="player-split-handle"]');
    const sidePanelBtn = page
      .locator('[data-slot="player-top-overlay"]')
      .getByRole("button", { name: "Side panel", exact: true });

    // Cinema Focus: video defaults to full stage (side panel collapsed until toggled).
    await expect(secondary).toHaveCount(0);
    await sidePanelBtn.click();

    await expect(handle).toBeVisible();
    await expect(secondary).toBeVisible();
    await expect(handle).toHaveAttribute("role", "separator");
    await expect(handle).toHaveAttribute("aria-valuenow", "72");

    const layoutBox = await layout.boundingBox();
    const handleBox = await handle.boundingBox();
    const initialStageBox = await stage.boundingBox();
    expect(layoutBox).not.toBeNull();
    expect(handleBox).not.toBeNull();
    expect(initialStageBox).not.toBeNull();

    // Drag separator left to ~58% of layout width.
    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    const targetX = layoutBox!.x + layoutBox!.width * 0.58;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(targetX, startY, { steps: 6 });
    await page.mouse.up();

    const resizedValue = Number(await handle.getAttribute("aria-valuenow"));
    expect(resizedValue).toBeGreaterThanOrEqual(55);
    expect(resizedValue).toBeLessThanOrEqual(61);

    const narrowerStageBox = await stage.boundingBox();
    expect(narrowerStageBox!.width).toBeLessThan(initialStageBox!.width - 40);

    // Persists in localStorage across reload.
    expect(await page.evaluate(() => localStorage.getItem("luma.player.splitRatio"))).toBe(
      String(resizedValue),
    );
    await page.reload();
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    await sidePanelBtn.click();
    await expect(handle).toHaveAttribute("aria-valuenow", String(resizedValue));

    // Keyboard adjustment on focused separator changes ratio without seeking video.
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", String(resizedValue + 2));

    // Double-click resets back to default 72%.
    await handle.dblclick();
    await expect(handle).toHaveAttribute("aria-valuenow", "72");

    // Drag past 89% collapses side panel so stage takes 100% width.
    const resetHandleBox = await handle.boundingBox();
    const resetLayoutBox = await layout.boundingBox();
    await page.mouse.move(
      resetHandleBox!.x + resetHandleBox!.width / 2,
      resetHandleBox!.y + resetHandleBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      resetLayoutBox!.x + resetLayoutBox!.width * 0.94,
      resetHandleBox!.y + resetHandleBox!.height / 2,
      { steps: 6 },
    );
    await page.mouse.up();

    await expect(secondary).toHaveCount(0);
    await expect(handle).toHaveCount(0);
    const expandedStageBox = await stage.boundingBox();
    expect(expandedStageBox!.width).toBeGreaterThan(resetLayoutBox!.width - 40);

    expect(errors).toEqual([]);
  });

  test("toggles Page Fullscreen (button, W, Esc) and System Fullscreen (F) preserving subtitles", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    await expect(mediaElement(page)).toBeVisible();

    const layout = page.locator('[data-slot="player-layout"]');
    const pageFsBtn = page.locator('[data-slot="page-fullscreen-button"]');
    const sysFsBtn = page.locator('[data-slot="fullscreen-button"]');

    // Both fullscreen buttons are side-by-side inside floating controls.
    await expect(pageFsBtn).toBeVisible();
    await expect(sysFsBtn).toBeVisible();

    // Enter Page Fullscreen via button.
    await pageFsBtn.click();
    await expect(page.locator('[data-slot="app-shell"]')).toHaveAttribute(
      "data-page-fullscreen",
      "true",
    );
    await expect(layout).toHaveAttribute("data-page-fullscreen", "true");
    await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="player-topbar"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="player-top-overlay"]')).toBeVisible();

    const fsBox = await layout.boundingBox();
    expect(fsBox).not.toBeNull();
    expect(Math.abs(fsBox!.width - 1280)).toBeLessThanOrEqual(2);
    expect(Math.abs(fsBox!.height - 720)).toBeLessThanOrEqual(2);

    // Exit Page Fullscreen via Escape.
    await page.keyboard.press("Escape");
    await expect(layout).toHaveAttribute("data-page-fullscreen", "false");
    await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
    await expect(page.locator('[data-slot="player-top-overlay"]')).toBeVisible();

    // Toggle Page Fullscreen via W shortcut.
    await page.keyboard.press("w");
    await expect(layout).toHaveAttribute("data-page-fullscreen", "true");
    await page.keyboard.press("w");
    await expect(layout).toHaveAttribute("data-page-fullscreen", "false");

    // System Fullscreen (F) wraps [data-slot="player-layout"], preserves subtitles,
    // and keeps HUD popovers portaled inside the fullscreen container.
    await dropFiles(page, [await fixture("subtitles/sample.vtt")]);
    await mediaElement(page).evaluate((node: HTMLVideoElement) => {
      node.pause();
      node.currentTime = 1;
    });
    const overlay = page.locator('[data-slot="subtitle-overlay"]');
    await expect(overlay.getByText("The first line.")).toBeVisible();

    await page.keyboard.press("f");
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("data-slot")))
      .toBe("player-layout");
    await expect(overlay.getByText("The first line.")).toBeVisible();

    await page.locator('[data-slot="hud-speed-trigger"]').click();
    await expect(page.getByRole("button", { name: "1.5×", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "1.5×", exact: true }).click();
    await expect
      .poll(() => mediaElement(page).evaluate((node: HTMLVideoElement) => node.playbackRate))
      .toBe(1.5);

    await page.keyboard.press("f");
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);

    expect(errors).toEqual([]);
  });

  test("stacks cleanly on mobile 390x844 keeping widescreen video and hiding drag handle", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const layout = page.locator('[data-slot="player-layout"]');
    const stage = layout.locator('[data-slot="player-layout-media"]');
    await expect(stage.locator("video")).toBeVisible();
    await expect(layout.locator('[data-slot="player-split-handle"]')).toBeHidden();

    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    expect(stageBox!.width).toBeGreaterThan(stageBox!.height);

    const transport = page.locator('[data-slot="portrait-transport"]');
    const playPause = transport.getByRole("button", { name: "Pause", exact: true });
    await expect(playPause).toBeInViewport();
    expect((await playPause.boundingBox())!.width).toBeGreaterThanOrEqual(48);
    expect((await transport.boundingBox())!.y).toBeGreaterThan(stageBox!.y + stageBox!.height);
    await playPause.click();
    const video = mediaElement(page);
    const original = await video.elementHandle();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await transport.getByRole("button", { name: "Repeat off" }).click();
    await expect(transport.getByRole("button", { name: "Repeat all" })).toBeVisible();

    const fullscreen = page.locator('[data-slot="portrait-tools"] [data-slot="fullscreen-button"]');
    await fullscreen.click();
    await expect(layout).toHaveJSProperty("clientHeight", 844);
    await expect(transport).toHaveCount(0);
    await page.keyboard.press("f");
    await expect(transport).toBeInViewport();

    await page.setViewportSize({ width: 844, height: 390 });
    await expect(transport).toHaveCount(0);
    const controls = page.locator('[data-slot="player-controls"]');
    await expect(controls).toBeInViewport({ ratio: 0.99 });
    expect(await video.evaluate((el, previous) => el === previous, original)).toBe(true);
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(transport).toBeInViewport();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await fullscreen.click();
    const exit = controls.locator('[data-slot="fullscreen-button"]');
    await expect(controls).toHaveAttribute("data-visible", "true");
    await expect(exit).toBeInViewport({ ratio: 0.99 });
    expect(await controls.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await exit.click();
    await expect(transport).toBeInViewport();
    await page.locator('[data-slot="portrait-controls"] button[aria-pressed]').first().click();
    await expect(page.locator('[data-slot="player-companion-panel"]')).toBeInViewport();
    expect(errors).toEqual([]);
  });
});
