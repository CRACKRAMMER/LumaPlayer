/**
 * Suite 01 — Application shell, PWA manifest, theme persistence, and viewport
 * fill geometry across desktop, ultrawide, mobile, and window maximize resizes.
 */

import { expect, test } from "@playwright/test";

import { assertViewportFilled } from "./support/assertions";
import { watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("01 shell and viewport layout", () => {
  test("boots cleanly and shows the library's first-run state", async ({ page }) => {
    const messages = watchConsole(page);

    await page.goto(BASE);

    await expect(page.getByRole("heading", { name: "Luma", level: 1 })).toBeVisible();
    await expect(page.locator('[data-slot="platform"]')).toHaveText("web");
    await expect(
      page.getByRole("heading", { name: "Library", level: 2, exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No library folders yet")).toBeVisible();

    const folder = page.locator("#luma-main").getByRole("button", { name: "Add a folder" });
    if (
      await page.evaluate(
        () => "showDirectoryPicker" in window && typeof window.showDirectoryPicker === "function",
      )
    ) {
      await expect(folder).toBeEnabled();
      await expect(folder).toBeVisible();
    } else {
      await expect(folder).toHaveCount(0);
      await expect(
        page.getByText("Choose a song or video on your device, or paste a link."),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Open file", exact: true }).last(),
      ).toBeEnabled();
    }

    await assertViewportFilled(page);
    expect(messages).toEqual([]);
  });

  test("defaults to dark theme and keeps the chosen theme across a reload", async ({ page }) => {
    await page.goto(BASE);

    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    const themeCycle = page.locator('[data-slot="sidebar"]').getByRole("button", { name: /^Theme:/ });
    await themeCycle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    const stored = await page.evaluate(() => localStorage.getItem("luma.theme"));
    expect(stored).toBe("light");

    await themeCycle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
  });

  test("serves a manifest and the icons it names, with no service worker", async ({
    page,
    request,
  }) => {
    await page.goto(BASE);

    const href = await page.getAttribute('link[rel="manifest"]', "href");
    expect(href).toBe("/manifest.webmanifest");

    const response = await request.get(`${BASE}${String(href)}`);
    expect(response.status()).toBe(200);

    const manifest = (await response.json()) as {
      name: string;
      start_url: string;
      display: string;
      icons: { src: string; sizes: string; purpose?: string }[];
    };

    expect(manifest.name).toBe("Luma");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThan(0);

    for (const icon of manifest.icons) {
      const iconRes = await request.get(`${BASE}${icon.src}`);
      expect(iconRes.status(), `${icon.src} is named by the manifest`).toBe(200);
      expect(iconRes.headers()["content-type"]).toContain("image/png");
    }
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);

    const registered = await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      return registrations.length;
    });
    expect(registered).toBe(0);
  });

  test("fills 100% of viewport with zero blank voids across breakpoints and maximize resize", async ({
    page,
  }) => {
    const messages = watchConsole(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(BASE);

    const sidebar = page.locator('[data-slot="sidebar"]');
    for (const navLabel of ["Library", "Playlists", "History", "Settings & Diagnostics"]) {
      await sidebar.getByRole("button", { name: navLabel }).click();
      await assertViewportFilled(page);
    }

    // Simulate OS window maximize (e.g. Wayland WebKitGTK deferred maximize).
    await page.setViewportSize({ width: 1920, height: 1080 });
    await assertViewportFilled(page);

    // Scroll Settings to bottom and ensure no blank white void renders below shell.
    await page.locator("#luma-main").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await assertViewportFilled(page);

    // Narrow desktop 1280x720
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertViewportFilled(page);

    // Portrait mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await assertViewportFilled(page);

    expect(messages).toEqual([]);
  });
});
