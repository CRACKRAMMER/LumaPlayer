/**
 * Suite 09 — Cursor-anchored custom ContextMenu coverage across every screen,
 * video/image player stages (including Page Fullscreen portaling and HUD
 * auto-hide compatibility), Sidebar, MiniPlayerBar, and native Copy/Paste
 * exemption on text inputs.
 */

import { expect, test } from "@playwright/test";

import { createSyntheticPng } from "./support/assertions";
import { dropFiles, fixture, mediaElement, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("09 cursor-anchored context menus across all screens", () => {
  test("opens cursor-anchored menus on Library, Sidebar, Playlists, History, and Settings while exempting text inputs", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    const menu = page.locator('[data-slot="context-menu-content"]');

    // 1. Library blank-area context menu opens near cursor.
    const libraryScreen = page.locator('[data-slot="library-screen"]');
    await expect(libraryScreen).toBeVisible();
    await libraryScreen.click({ button: "right", position: { x: 420, y: 260 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Open file" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Open URL" })).toBeVisible();
    const libMenuBox = await menu.boundingBox();
    expect(libMenuBox).not.toBeNull();
    // Anchored near pointer (not pinned to top-left corner).
    expect(libMenuBox!.x).toBeGreaterThan(250);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // 2. Sidebar context menu can collapse and expand the sidebar.
    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.click({ button: "right", position: { x: 100, y: 500 } });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "true");
    await sidebar.click({ button: "right", position: { x: 30, y: 500 } });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveAttribute("data-collapsed", "false");

    // 3. Playlists blank area + input native-menu exemption + created playlist item context menu.
    await sidebar.getByRole("button", { name: "Playlists" }).click();
    const playlistsScreen = page.locator('[data-slot="playlists-screen"]');
    await expect(playlistsScreen).toBeVisible();
    await playlistsScreen.click({ button: "right", position: { x: 500, y: 360 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Import M3U" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Right-clicking a text input MUST NOT open Luma's custom menu (preserves native Copy/Paste).
    const nameInput = page.getByPlaceholder(/New playlist name/i);
    await expect(nameInput).toBeVisible();
    await nameInput.fill("Weekend Cinema");
    await nameInput.click({ button: "right" });
    await expect(menu).toHaveCount(0);

    // Create the playlist, then right-click its row.
    await playlistsScreen.getByRole("button", { name: "Create" }).click();
    const playlistRow = playlistsScreen.getByText("Weekend Cinema").first();
    await expect(playlistRow).toBeVisible();
    await playlistRow.click({ button: "right" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Delete playlist" })).toBeVisible();
    await page.keyboard.press("Escape");

    // 4. History blank-area context menu.
    await sidebar.getByRole("button", { name: "History" }).click();
    const historyScreen = page.locator('[data-slot="history-screen"]');
    await expect(historyScreen).toBeVisible();
    await historyScreen.click({ button: "right", position: { x: 480, y: 360 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Open file" })).toBeVisible();
    await page.keyboard.press("Escape");

    // 5. Settings blank-area context menu.
    await sidebar.getByRole("button", { name: /Settings/i }).click();
    const settingsScreen = page.locator('[data-slot="settings-screen"]');
    await expect(settingsScreen).toBeVisible();
    await settingsScreen.click({ button: "right", position: { x: 480, y: 360 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Copy diagnostics JSON" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Back to library" }).click();
    await expect(page.locator('[data-slot="library-screen"]')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("opens adaptive Player stage context menus for video & image, inside Page Fullscreen, and on MiniPlayerBar", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    const menu = page.locator('[data-slot="context-menu-content"]');

    // --- Video Player Stage Context Menu ---
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    const video = mediaElement(page);
    await expect(video).toBeVisible();

    const viewport = page.locator('[data-slot="player-viewport"]');
    await viewport.click({ button: "right", position: { x: 340, y: 260 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Back 10 seconds" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Forward 10 seconds" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Playback speed" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Display & rotate" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Show / hide toolbar" })).toBeVisible();

    // Enter Page Fullscreen from the context menu and verify context menu still portals inside it.
    await menu.getByRole("menuitem", { name: "Page fullscreen" }).click();
    await expect(page.locator('[data-slot="player-screen"]')).toHaveAttribute(
      "data-page-fullscreen",
      "true",
    );

    await viewport.click({ button: "right", position: { x: 500, y: 360 } });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Exit page fullscreen" }).click();
    await expect(page.locator('[data-slot="player-screen"]')).toHaveAttribute(
      "data-page-fullscreen",
      "false",
    );

    // Toggle HUD off directly from the context menu.
    await viewport.click({ button: "right", position: { x: 320, y: 240 } });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Show / hide toolbar" }).click();
    await expect(page.locator('[data-slot="player-controls"]')).toHaveAttribute(
      "data-visible",
      "false",
    );

    // Return to Library and test MiniPlayerBar context menu.
    await page.keyboard.press("h");
    await page.getByRole("button", { name: "Back to library" }).click();
    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible();
    await miniBar.click({ button: "right", position: { x: 240, y: 30 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Queue" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Stop playback" })).toBeVisible();
    await page.keyboard.press("Escape");

    // --- Image Viewer Stage Context Menu ---
    await dropFiles(page, [createSyntheticPng("cover-art.png", 320, 180)]);
    await expect(page.locator('[data-slot="player-screen"]')).toHaveAttribute(
      "data-image-mode",
      "true",
    );

    await viewport.click({ button: "right", position: { x: 360, y: 260 } });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Zoom in/i })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Rotate 90°" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Save as PNG" })).toBeVisible();
    // Video-only items must NOT appear in image mode.
    await expect(menu.getByRole("menuitem", { name: "Back 10 seconds" })).toHaveCount(0);

    await menu.getByRole("menuitem", { name: /Zoom in/i }).click();
    await expect(page.locator('[data-slot="player-screen"]')).toHaveAttribute(
      "data-image-zoomed",
      "true",
    );

    expect(errors).toEqual([]);
  });

  test("never freezes UI pointer-events when opening Dialogs/Drawers from ContextMenu, DropdownMenu, Command Palette, or nested triggers", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    const menu = page.locator('[data-slot="context-menu-content"]');

    const assertUiInteractive = async (): Promise<void> => {
      const lockState = await page.evaluate(() => ({
        bodyPointerEvents: document.body.style.pointerEvents,
        rootAriaHidden: document.getElementById("root")?.getAttribute("aria-hidden"),
      }));
      expect(lockState.bodyPointerEvents).toBe("");
      expect(lockState.rootAriaHidden).toBeNull();
    };

    // 1. Sidebar ContextMenu -> Shortcuts Dialog -> Escape (previously left body pointer-events:none + #root aria-hidden)
    await sidebar.click({ button: "right", position: { x: 100, y: 420 } });
    await expect(menu).toHaveCount(1);
    await menu.getByRole("menuitem", { name: "Shortcuts" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await assertUiInteractive();

    // 2. + Open DropdownMenu -> Open URL Dialog -> Cancel -> repeat to catch post-lazy synchronous mount
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await sidebar.getByRole("button", { name: "Open", exact: true }).click();
      await page.getByRole("menuitem", { name: "Open URL" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await assertUiInteractive();
    }

    // 3. Nested ContextMenu on Playlists row must open ONLY 1 menu (no dual-open) and survive ConfirmDialog
    await sidebar.getByRole("button", { name: "Playlists" }).click();
    const playlistsScreen = page.locator('[data-slot="playlists-screen"]');
    await expect(playlistsScreen).toBeVisible();
    await page.getByPlaceholder(/New playlist name/i).fill("Anti-Freeze List");
    await playlistsScreen.getByRole("button", { name: "Create" }).click();
    const row = playlistsScreen.getByText("Anti-Freeze List").first();
    await expect(row).toBeVisible();

    await row.click({ button: "right" });
    await expect(menu).toHaveCount(1);
    await expect(menu.getByRole("menuitem", { name: "Delete playlist" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Import M3U" })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "Delete playlist" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await assertUiInteractive();

    // 4. Command Palette (Ctrl+K) -> Shortcuts Dialog -> Escape -> real click still works
    await page.keyboard.press("Control+k");
    await expect(page.locator('[data-slot="command-palette"]')).toBeVisible();
    await page.locator('[data-slot="command-input"]').fill("Shortcuts");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await assertUiInteractive();

    // Real non-forced click proves UI is completely responsive.
    await sidebar.getByRole("button", { name: "Library" }).click();
    await expect(page.locator('[data-slot="library-screen"]')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
