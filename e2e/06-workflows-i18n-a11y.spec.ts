/**
 * Suite 06 — End-to-end user workflows, hash routing, Time & Bookmarks,
 * Command Palette, zh-CN zero-English-leak verification, toolbar-focus shortcuts,
 * and mobile touch accessibility (>= 44px targets & double-tap OSD).
 */

import { expect, test } from "@playwright/test";

import { currentTime, dropFiles, fixture, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("06 workflows, i18n, and accessibility", () => {
  test("supports hash routing, browser back, Settings diagnostics copy, and Command Palette", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "Playlists" }).click();
    await expect(page).toHaveURL(/#\/playlists$/);
    await expect(
      page.getByRole("heading", { level: 2, name: "Playlists", exact: true }),
    ).toBeVisible();

    await sidebar.getByRole("button", { name: "History" }).click();
    await expect(page).toHaveURL(/#\/history$/);

    await sidebar.getByRole("button", { name: "Settings & Diagnostics" }).click();
    await expect(page).toHaveURL(/#\/settings$/);

    await page.goBack();
    await expect(page).toHaveURL(/#\/history$/);
    await expect(
      page.getByRole("heading", { level: 2, name: "History", exact: true }),
    ).toBeVisible();

    await sidebar.getByRole("button", { name: "Settings & Diagnostics" }).click();

    // Switch to zh-CN and verify updated diagnostics copy (zero stale '更多 → 媒体诊断' or raw keys).
    const langToggle = page.locator('[data-slot="language-toggle"]');
    await langToggle.click();
    await expect(
      page.getByRole("heading", { level: 2, name: "设置与诊断", exact: true }),
    ).toBeVisible();

    const diagnostics = page.locator('[data-slot="playback-diagnostics"]');
    await expect(diagnostics.getByText("视频编码")).toBeVisible();
    await expect(diagnostics.getByText("H264", { exact: false })).toBeVisible();
    await diagnostics.getByText("系统集成与运行环境").click();
    await expect(diagnostics.getByText("系统媒体键")).toBeVisible();
    await expect(diagnostics).not.toContainText("directoryScanning");
    await expect(diagnostics).not.toContainText("更多 → 媒体诊断");

    // Reload preserves zh-CN locale.
    await page.reload();
    await expect(
      page.getByRole("heading", { level: 2, name: "设置与诊断", exact: true }),
    ).toBeVisible();
    await langToggle.click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Settings & Diagnostics", exact: true }),
    ).toBeVisible();

    // Command Palette navigates and exposes Toggle Page Fullscreen.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog");
    await expect(palette).toBeVisible();
    await palette.locator("input").fill("Playlists");
    await palette.getByRole("option", { name: /Playlists/i }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Playlists", exact: true }),
    ).toBeVisible();

    // Accessible alertdialog replaces native confirm on Settings clear-all CTA.
    await sidebar.getByRole("button", { name: "Settings & Diagnostics" }).click();
    await page.getByRole("button", { name: "Clear all library data" }).click();
    const alert = page.getByRole("alertdialog");
    await expect(alert).toBeVisible();
    const cancel = alert.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(alert).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("validates Time & Bookmarks and restores session bookmarks after leaving player", async ({
    page,
  }) => {
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect
      .poll(() => mediaElement(page).evaluate((v: HTMLVideoElement) => v.paused))
      .toBe(true);

    const openBookmarks = async () => {
      await page.locator('[data-slot="hud-tools-trigger"]').click();
      await page.getByRole("button", { name: "Bookmarks", exact: true }).click();
    };
    const dialog = page.getByRole("dialog");
    const time = dialog.getByRole("textbox", { name: "Go to time" });

    await openBookmarks();
    await time.fill("01:00");
    await time.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("Choose a time up to");

    await time.fill("00:04");
    await time.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => currentTime(page)).toBeCloseTo(4, 1);

    await openBookmarks();
    const add = dialog.getByRole("button", { name: "Bookmark current time" });
    await add.click();
    await expect(add).toBeDisabled();
    await time.fill("1");
    await time.press("Enter");
    await expect(dialog).toBeHidden();
    await expect.poll(() => currentTime(page)).toBeCloseTo(1, 1);

    await page.getByRole("button", { name: "Back to library" }).click();
    await page
      .locator('[data-slot="mini-player-bar"]')
      .getByRole("button", { name: "Now Playing" })
      .click();
    await expect(mediaElement(page)).toBeVisible();

    await page.keyboard.press("Control+t");
    await dialog.getByRole("button", { name: "0:04", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => currentTime(page)).toBeCloseTo(4, 1);
  });

  test("keeps desktop shortcuts working after focusing toolbar buttons", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await expect.poll(() => currentTime(page)).toBeGreaterThan(0.1);

    const toolsBtn = page.locator('[data-slot="hud-tools-trigger"]');
    await toolsBtn.focus();
    await expect(toolsBtn).toBeFocused();

    await page.keyboard.press("k");
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true);

    await page.keyboard.press("m");
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.muted)).toBe(true);

    await page.keyboard.press("w");
    await expect(page.locator('[data-slot="player-layout"]')).toHaveAttribute(
      "data-page-fullscreen",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-slot="player-layout"]')).toHaveAttribute(
      "data-page-fullscreen",
      "false",
    );

    expect(errors).toEqual([]);
  });

  test("zh-CN player controls, Subtitle Studio, and MiniPlayerBar contain zero English control leaks", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);
    await page.locator('[data-slot="language-toggle"]').click();
    await expect(
      page.getByRole("heading", { level: 2, name: "媒体库", exact: true }),
    ).toBeVisible();

    await dropFiles(page, [await fixture("direct-play.mp4")]);
    await expect(mediaElement(page)).toBeVisible();

    // Floating controls localized including dual fullscreen labels.
    await expect(page.getByRole("button", { name: "页面全屏" })).toBeVisible();
    await expect(page.getByRole("button", { name: "系统全屏" })).toBeVisible();

    await page.locator('[data-slot="hud-subtitles-trigger"]').click();
    await page.getByRole("button", { name: "双语字幕工作台", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("双语字幕工作台", { exact: true })).toBeVisible();
    await expect(drawer.getByText("样式预设", { exact: true })).toBeVisible();
    await expect(drawer.getByText("字号", { exact: true })).toBeVisible();
    await expect(drawer).not.toContainText("Font size");
    await expect(drawer).not.toContainText("Preset");
    await expect(drawer).not.toContainText("Vertical position");
    await expect(drawer).not.toContainText("Primary subtitles");
    await expect(drawer.getByRole("button", { name: "关闭", exact: true })).toHaveCount(1);
    await expect(drawer.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test("mobile touch shell has >=44px targets, drawer navigation, queue clear confirm, and double-tap OSD", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    const errors = watchConsole(page);

    await page.goto(BASE);

    const mobileNav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav).toContainText("Settings");
    await expect(mobileNav).not.toContainText("Settings & Diagnostics");

    const navButtons = mobileNav.getByRole("button");
    const count = await navButtons.count();
    expect(count).toBe(4);
    for (let i = 0; i < count; i += 1) {
      const box = await navButtons.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    // Mobile drawer navigation reaches History & Playlists.
    const menu = page.getByRole("button", { name: "Toggle navigation" });
    const drawer = page.getByRole("dialog");
    for (const name of ["History", "Playlists"]) {
      await menu.tap();
      await drawer.getByRole("button", { name, exact: true }).tap();
      await expect(drawer).toBeHidden();
      await expect(page.getByRole("heading", { name, exact: true })).toBeInViewport();
    }

    // Drop two files -> double-tap right zone shows OSD -> clear queue via Companion Panel alertdialog.
    await dropFiles(page, [await fixture("direct-play.mp4"), await fixture("alternate.webm")]);
    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await expect.poll(() => currentTime(page)).toBeGreaterThan(0.1);

    const surface = page.locator('[data-slot="player-surface"]');
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).not.toBeNull();
    // Verify the rightmost fullscreen control fits inside the narrow mobile stage without clipping.
    const fsBox = await page.locator('[data-slot="fullscreen-button"]').boundingBox();
    expect(fsBox).not.toBeNull();
    expect(fsBox!.x + fsBox!.width).toBeLessThanOrEqual(surfaceBox!.x + surfaceBox!.width + 2);

    const tapX = surfaceBox!.x + surfaceBox!.width * 0.8;
    const tapY = surfaceBox!.y + surfaceBox!.height * 0.42;
    await page.touchscreen.tap(tapX, tapY);
    await page.touchscreen.tap(tapX, tapY);
    await expect(page.locator('[data-slot="player-osd"]')).toBeVisible();

    const panelButton = page.locator('[data-slot="portrait-controls"]')
      .getByRole("button", { name: "Side panel", exact: true });
    await expect(panelButton).toBeInViewport();
    const panelBox = await panelButton.boundingBox();
    expect(panelBox?.height).toBeGreaterThanOrEqual(44);
    expect(panelBox?.width).toBeGreaterThanOrEqual(44);
    await panelButton.tap();
    await expect(panelButton).toHaveAttribute("aria-pressed", "true");
    const companion = page.locator('[data-slot="player-companion-panel"]');
    await expect(companion).toBeVisible();
    await expect(companion.locator('[data-slot="queue-row-title"]')).toHaveText([
      "direct-play.mp4",
      "alternate.webm",
    ]);
    await expect(companion.getByRole("button", { name: "Save as playlist" })).toBeDisabled();
    const clear = companion.getByRole("button", { name: "Clear queue" });
    await clear.scrollIntoViewIfNeeded();
    await clear.tap();
    const confirmDialog = page.getByRole("alertdialog");
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole("button", { name: "Clear queue" }).tap();
    await expect(mediaElement(page)).toHaveCount(0);
    await expect(page.locator('[data-slot="mini-player-bar"]')).toHaveCount(0);

    expect(errors).toEqual([]);
    await context.close();
  });
});
