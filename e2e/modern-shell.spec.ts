import { expect, test } from "@playwright/test";

import { dropFiles, fixture, mediaElement, readManifest, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("the modern shell", () => {
  test("navigates sidebar views, toggles language at runtime, and opens Command Palette", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "Playlists" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Playlists", exact: true }),
    ).toBeVisible();

    await sidebar.getByRole("button", { name: "History" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "History", exact: true }),
    ).toBeVisible();

    await sidebar.getByRole("button", { name: "Settings & Diagnostics" }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Settings & Diagnostics", exact: true }),
    ).toBeVisible();

    const langToggle = page.locator('[data-slot="language-toggle"]');
    await langToggle.click();
    await expect(
      page.getByRole("heading", { level: 2, name: "设置与诊断", exact: true }),
    ).toBeVisible();

    await page.reload();
    await sidebar.getByRole("button", { name: "设置与诊断" }).waitFor();
    await langToggle.click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Library", exact: true }),
    ).toBeVisible();

    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog");
    await expect(palette).toBeVisible();
    await palette.locator("input").fill("Playlists");
    await palette.getByRole("option", { name: /Playlists/i }).click();
    await expect(
      page.getByRole("heading", { level: 2, name: "Playlists", exact: true }),
    ).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("keeps active playback alive in MiniPlayerBar when returning to the library", async ({
    page,
  }) => {
    const errors = watchConsole(page);
    const manifest = await readManifest();
    const first = manifest.media.find((entry) => entry.name === "direct-play.mp4");

    await page.goto(BASE);
    await dropFiles(page, [await fixture(first?.path ?? "direct-play.mp4")]);

    await expect(mediaElement(page)).toBeVisible();
    await expect(page.locator('[data-slot="mini-player-bar"]')).toHaveCount(0);

    await page.getByRole("button", { name: "Back to library" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Library", exact: true })).toBeVisible();

    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible();
    await expect(miniBar).toContainText("direct-play.mp4");

    await miniBar.getByRole("button", { name: "Now Playing" }).click();
    await expect(mediaElement(page)).toBeVisible();
    await expect(miniBar).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
