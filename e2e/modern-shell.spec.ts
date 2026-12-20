import { expect, test } from "@playwright/test";

import { dropFiles, fixture, mediaElement, readManifest, watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("the modern shell", () => {
  test("keeps video visible in the listening layout on a portrait screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const layout = page.locator('[data-slot="player-layout"]');
    await expect(layout).toHaveAttribute("data-preset", "listening");
    const stage = layout.locator('[data-slot="player-layout-media"]');
    await expect(stage.locator("video")).toBeVisible();
    await expect(layout.getByRole("button", { name: "Fullscreen" })).toBeVisible();
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    expect(Math.abs((stageBox?.width ?? 0) - (stageBox?.height ?? 0))).toBeLessThan(8);

    await page.getByRole("button", { name: "More" }).click();
    const mediaWidth = page.getByRole("slider", { name: "Video size" });
    await expect(mediaWidth).toBeVisible();
    await mediaWidth.press("ArrowRight");
    await expect(mediaWidth).toHaveValue("59");
    expect((await stage.boundingBox())?.width).toBeGreaterThan(stageBox?.width ?? 0);

    await page.getByRole("button", { name: "Theater" }).click();
    await expect(layout).toHaveAttribute("data-preset", "theater");
    await expect(stage.locator("video")).toBeVisible();
  });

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

    const diagnostics = page.locator('[data-slot="playback-diagnostics"]');
    await expect(diagnostics.getByText("视频编码")).toBeVisible();
    await expect(diagnostics.getByText("H264", { exact: false })).toBeVisible();
    await diagnostics.getByText("系统集成与运行环境").click();
    await expect(diagnostics.getByText("系统媒体键")).toBeVisible();
    await expect(diagnostics).not.toContainText("directoryScanning");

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
    await expect(
      page.getByRole("heading", { level: 2, name: "Library", exact: true }),
    ).toBeVisible();

    const miniBar = page.locator('[data-slot="mini-player-bar"]');
    await expect(miniBar).toBeVisible();
    await expect(miniBar).toContainText("direct-play.mp4");

    await miniBar.getByRole("button", { name: "Now Playing" }).click();
    await expect(mediaElement(page)).toBeVisible();
    await expect(miniBar).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
