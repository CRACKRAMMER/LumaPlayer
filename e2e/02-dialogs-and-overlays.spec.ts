/**
 * Suite 02 — Every Dialog, Drawer, AlertDialog, and Command Palette verified for:
 * - single non-overlapping close button (never duplicate Close + X)
 * - stays inside viewport with zero horizontal overflow
 * - Escape cleanly dismisses
 * Verified across English (Light) and zh-CN (Dark).
 */

import { expect, test, type Page } from "@playwright/test";

import { assertDialogIntegrity } from "./support/assertions";
import { dropFiles, fixture, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

async function closeViaEscape(page: Page, dialog: ReturnType<Page["locator"]>): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test.describe("02 dialogs and overlays integrity", () => {
  for (const variant of [
    { locale: "en" as const, theme: "Light", closeLabel: "Close" },
    { locale: "zh-CN" as const, theme: "Dark", closeLabel: "关闭" },
  ]) {
    test(`every dialog and drawer maintains clean layout in ${variant.locale} (${variant.theme})`, async ({
      page,
    }) => {
      const errors = watchConsole(page);
      await page.goto(BASE);

      const sidebar = page.locator('[data-slot="sidebar"]');

      // Apply theme first while English labels are known (default is Dark).
      if (variant.theme === "Light") {
        await sidebar.getByRole("button", { name: /^Theme:/ }).click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      } else {
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      }

      if (variant.locale === "zh-CN") {
        await page.locator('[data-slot="language-toggle"]').click();
        await expect(
          page.getByRole("heading", { level: 2, name: "媒体库", exact: true }),
        ).toBeVisible();
      }

      const zh = variant.locale === "zh-CN";
      const closeLabel = variant.closeLabel;

      // 1. Open URL Dialog + scheme validation (via + Open sidebar menu)
      await sidebar.getByRole("button", { name: zh ? "打开" : "Open", exact: true }).click();
      await page.getByRole("menuitem", { name: zh ? "打开网络流" : "Open URL" }).click();
      const urlDialog = page.getByRole("dialog");
      await assertDialogIntegrity(page, urlDialog, closeLabel);
      await urlDialog.locator("#luma-open-url-input").fill("javascript:alert(1)");
      await urlDialog.getByRole("button", { name: zh ? "立即播放" : "Play now" }).click();
      await expect(urlDialog.getByRole("alert")).toBeVisible();
      await closeViaEscape(page, urlDialog);

      // 2. Shortcuts Dialog
      await sidebar.getByRole("button", { name: zh ? "快捷键" : "Shortcuts" }).click();
      const shortcutsDialog = page.getByRole("dialog");
      await assertDialogIntegrity(page, shortcutsDialog, closeLabel);
      await closeViaEscape(page, shortcutsDialog);

      // 3. Command Palette
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog");
      await expect(palette).toBeVisible();
      const paletteBox = await palette.boundingBox();
      expect(paletteBox).not.toBeNull();
      expect(paletteBox!.x).toBeGreaterThanOrEqual(0);
      expect(paletteBox!.x + paletteBox!.width).toBeLessThanOrEqual(1282);

      // 4. Queue Drawer (launched from Command Palette)
      await palette.locator("input").fill(zh ? "播放队列" : "Queue");
      await palette.getByRole("option", { name: zh ? "播放队列" : "Queue", exact: true }).click();
      const queueDrawer = page.getByRole("dialog");
      await assertDialogIntegrity(page, queueDrawer, closeLabel);
      await closeViaEscape(page, queueDrawer);

      // 5. Settings Clear All AlertDialog
      await sidebar.getByRole("button", { name: zh ? "设置与诊断" : "Settings & Diagnostics" }).click();
      await page
        .getByRole("button", { name: zh ? "清空全部媒体库数据" : "Clear all library data" })
        .click();
      const alertDialog = page.getByRole("alertdialog");
      await assertDialogIntegrity(page, alertDialog, closeLabel);
      await closeViaEscape(page, alertDialog);

      // Open media to test player-scoped overlays inside the unified floating HUD.
      await dropFiles(page, [await fixture("direct-play.mp4")]);
      await expect(mediaElement(page)).toBeVisible();

      // 6. Dual Subtitle Studio Drawer (via Subtitles HUD popover)
      await page.locator('[data-slot="hud-subtitles-trigger"]').click();
      await page
        .getByRole("button", { name: zh ? "双语字幕工作台" : "Dual Subtitle Studio", exact: true })
        .click();
      const subDrawer = page.getByRole("dialog");
      await assertDialogIntegrity(page, subDrawer, closeLabel);
      await closeViaEscape(page, subDrawer);

      // 7. Media Inspector Drawer (via floating Top HUD)
      await page
        .locator('[data-slot="player-top-overlay"]')
        .getByRole("button", { name: zh ? "媒体诊断" : "Inspector", exact: true })
        .click();
      const inspectorDrawer = page.getByRole("dialog");
      await assertDialogIntegrity(page, inspectorDrawer, closeLabel);
      await closeViaEscape(page, inspectorDrawer);

      // 8. Time & Bookmarks Dialog (via Display & Tools HUD popover)
      await page.locator('[data-slot="hud-tools-trigger"]').click();
      await page
        .getByRole("button", { name: zh ? "时间与书签" : "Bookmarks", exact: true })
        .click();
      const timeDialog = page.getByRole("dialog");
      await assertDialogIntegrity(page, timeDialog, closeLabel);
      await closeViaEscape(page, timeDialog);

      // 9. Mobile Navigation Drawer
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: zh ? "切换导航栏" : "Toggle navigation" }).click();
      const navDrawer = page.getByRole("dialog");
      await assertDialogIntegrity(page, navDrawer, closeLabel);
      await closeViaEscape(page, navDrawer);

      expect(errors).toEqual([]);
    });
  }
});
