/**
 * Suite 07 — The component workbench (`apps/showcase`), verified in a real
 * browser for virtualised layout, container-query dual-layer subtitles, design
 * tokens, and zero console/network errors.
 */

import { expect, test } from "@playwright/test";

import { watchConsole } from "./support/luma";

const BASE = "http://localhost:4174";

function sectionTab(page: import("@playwright/test").Page, label: string) {
  return page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${label}\\b`) });
}

test.describe("07 showcase workbench", () => {
  test("opens on the tokens section with no console noise", async ({ page }) => {
    const messages = watchConsole(page);

    await page.goto(BASE);

    await expect(page.getByRole("navigation")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Design tokens", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Player", level: 2 })).toHaveCount(0);

    expect(messages).toEqual([]);
  });

  test("reaches every section, and each one renders its own body", async ({ page }) => {
    const messages = watchConsole(page);
    await page.goto(BASE);

    const sections: readonly [string, string][] = [
      ["Tokens", "Design tokens"],
      ["Components", "Design system components"],
      ["Player", "Player"],
      ["Library", "Library components"],
      ["Subtitles", "Subtitles"],
    ];

    for (const [tab, heading] of sections) {
      await sectionTab(page, tab).click();
      await expect(page.getByRole("heading", { name: heading, level: 2 })).toBeVisible();
    }

    await sectionTab(page, "Tokens").click();
    await expect(page.getByRole("heading", { name: "Design tokens", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Subtitles", level: 2 })).toHaveCount(0);
    expect(messages).toEqual([]);
  });

  test("lays the library grid out as a grid, at a real size", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Library").click();

    const grid = page.locator('[data-slot="library-grid"][data-presentation="grid"]').first();
    await expect(grid).toBeVisible();

    const box = await grid.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThan(100);
    expect(box?.width ?? 0).toBeGreaterThan(300);

    const cards = grid.getByRole("button");
    expect(await cards.count()).toBeGreaterThan(1);

    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    expect(second?.x ?? 0).toBeGreaterThan((first?.x ?? 0) + (first?.width ?? 0) - 1);
    expect(second?.y ?? 0).toBeCloseTo(first?.y ?? 0, 0);
  });

  test("lays the same items out as a list", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Library").click();

    const list = page.locator('[data-slot="library-grid"][data-presentation="list"]').first();
    await expect(list).toBeVisible();

    const cards = list.getByRole("button");
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    expect(second?.x ?? 0).toBeCloseTo(first?.x ?? 0, 0);
    expect(second?.y ?? 0).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1);
  });

  test("sizes the subtitle overlay against the player box, in two layers", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Subtitles").click();

    const overlay = page.locator('[data-slot="subtitle-overlay"]').first();
    await expect(overlay).toBeVisible();

    const primary = overlay.locator('[data-layer="primary"]').first();
    const secondary = overlay.locator('[data-layer="secondary"]').first();
    await expect(primary).toBeVisible();
    await expect(secondary).toBeVisible();

    await expect(primary).toContainText("The tape was in the");
    await expect(primary).toContainText("basement");
    await expect(primary).not.toContainText("<b>");

    const size = await primary
      .locator('[data-slot="subtitle-text"]')
      .first()
      .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(size).toBeGreaterThan(6);

    const primaryStack = primary.locator('[data-slot="subtitle-layer-stack"]').first();
    const secondaryStack = secondary.locator('[data-slot="subtitle-layer-stack"]').first();
    const primaryBox = await primaryStack.boundingBox();
    const secondaryBox = await secondaryStack.boundingBox();
    expect(primaryBox).not.toBeNull();
    expect(secondaryBox).not.toBeNull();
    expect(secondaryBox?.y ?? 0).toBeLessThan(primaryBox?.y ?? 0);
  });

  test("carries the design tokens into the document", async ({ page }) => {
    await page.goto(BASE);

    const values = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        accent: style.getPropertyValue("--color-accent").trim(),
        radius: style.getPropertyValue("--radius-control").trim(),
        height: style.getPropertyValue("--control-height-md").trim(),
        motion: style.getPropertyValue("--motion-fast").trim(),
      };
    });

    expect(values.accent).toMatch(/^(#|oklch|rgb|hsl)/);
    expect(values.radius).toMatch(/^[\d.]+(rem|px|em)$/);
    expect(values.height).toMatch(/^[\d.]+(rem|px|em)$/);
    expect(values.motion).toMatch(/^[\d.]+m?s$/);
    expect(values.motion).not.toBe("0s");
  });
});
