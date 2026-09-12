/**
 * The component workbench, rendered by a real browser.
 *
 * Three of the things the showcase demonstrates cannot be checked anywhere else,
 * and they are the reason this file exists rather than more jsdom tests:
 *
 *  - the library grid is virtualised, and virtualisation is a *measurement* —
 *    jsdom reports every box as zero, so the window it computes there is not the
 *    window a user gets;
 *  - the subtitle overlay sizes its text in container query units against the
 *    player's own box, which has no meaning in a document with no layout;
 *  - the tokens are read off real computed styles, and a custom property that is
 *    defined but never applied resolves to nothing in a browser.
 *
 * It is not a second visual test of the components — those live beside the
 * components, in `packages/ui` and `packages/media-ui`, where they run in a
 * quarter of a second. The workbench files under `apps/showcase/src/sections/`
 * already cover the markup and the states (§ the `apps` vitest project); what is
 * added here is everything that needs a layout engine.
 */

import { expect, test } from "@playwright/test";

import { watchConsole } from "./support/luma";

const BASE = "http://localhost:4174";

/** The nav buttons, by the section they select. The label is the first word. */
function sectionTab(page: import("@playwright/test").Page, label: string) {
  return page.getByRole("navigation").getByRole("button", { name: new RegExp(`^${label}\\b`) });
}

test.describe("the showcase", () => {
  test("opens on the tokens section with no console noise", async ({ page }) => {
    const messages = watchConsole(page);

    await page.goto(BASE);

    await expect(page.getByRole("navigation")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Design tokens", level: 2 })).toBeVisible();

    // The workbench renders one section at a time, so the sections that are not
    // selected are genuinely absent rather than merely hidden — which is what
    // makes the navigation below a real mount and unmount.
    await expect(page.getByRole("heading", { name: "Player", level: 2 })).toHaveCount(0);

    expect(messages).toEqual([]);
  });

  test("reaches every section, and each one renders its own body", async ({ page }) => {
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

    // Back to the first one, so the assertion below is not passing against a
    // section that happened to stay mounted.
    await sectionTab(page, "Tokens").click();
    await expect(page.getByRole("heading", { name: "Design tokens", level: 2 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Subtitles", level: 2 })).toHaveCount(0);
  });

  test("lays the library grid out as a grid, at a real size", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Library").click();

    const grid = page.locator('[data-slot="library-grid"][data-presentation="grid"]').first();
    await expect(grid).toBeVisible();

    // A real box. In jsdom this is 0×0 and the virtualiser renders `overscan + 1`
    // rows; here it has the height the showcase gives it, so the window it
    // computes is the one a user sees.
    const box = await grid.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThan(100);
    expect(box?.width ?? 0).toBeGreaterThan(300);

    // The cards are `<button>`s — the card is a control, not a div with a click
    // handler — so they are reachable by role rather than by a test-only hook.
    const cards = grid.getByRole("button");
    expect(await cards.count()).toBeGreaterThan(1);

    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    // Beside each other, at the same height: the second card's left edge is past
    // the first's right, and their tops are level. That is what "grid" means and
    // what a zero-width virtualiser cannot demonstrate.
    expect(second?.x ?? 0).toBeGreaterThan((first?.x ?? 0) + (first?.width ?? 0) - 1);
    expect(second?.y ?? 0).toBeCloseTo(first?.y ?? 0, 0);
  });

  test("lays the same items out as a list, which is the other thing", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Library").click();

    const list = page.locator('[data-slot="library-grid"][data-presentation="list"]').first();
    await expect(list).toBeVisible();

    const cards = list.getByRole("button");
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    // Stacked: same left edge, the second one lower. The inverse of the grid
    // assertion above, which makes the pair a test of the presentation prop
    // rather than two restatements of "something is on screen".
    expect(second?.x ?? 0).toBeCloseTo(first?.x ?? 0, 0);
    expect(second?.y ?? 0).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1);
  });

  test("sizes the subtitle overlay against the player box, in two layers", async ({ page }) => {
    await page.goto(BASE);
    await sectionTab(page, "Subtitles").click();

    const overlay = page.locator('[data-slot="subtitle-overlay"]').first();
    await expect(overlay).toBeVisible();

    // The playhead starts inside the first cue, so both layers have something to
    // draw. Two layers as two elements is the "not two strings concatenated"
    // claim made structural: they carry their own `data-layer` and could be
    // positioned independently, because they *are* positioned independently.
    const primary = overlay.locator('[data-layer="primary"]').first();
    const secondary = overlay.locator('[data-layer="secondary"]').first();
    await expect(primary).toBeVisible();
    await expect(secondary).toBeVisible();

    // The sanitiser's work, on screen: `<b>basement</b>` arrived as a run and is
    // rendered as an element, so the text is present and the tag is not.
    await expect(primary).toContainText("The tape was in the");
    await expect(primary).toContainText("basement");
    await expect(primary).not.toContainText("<b>");

    // The text is sized in `cqh` against the player's own box. A browser that
    // did not resolve it would leave the text at the inherited size, and a size
    // of zero would mean the cue is measured but never drawn.
    const size = await primary
      .locator('[data-slot="subtitle-text"]')
      .first()
      .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(size).toBeGreaterThan(6);

    // The two layers share one box and align their *stacks* inside it — each
    // layer is `absolute inset-0` with a flex alignment, which is how a layer
    // can be positioned without knowing the other exists. So the boxes to
    // compare are the stacks, and the claim being tested is that the secondary
    // layer's text is drawn above the primary's rather than over it.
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

    // Read off the root element rather than from `TOKEN_NAMES`. An assertion
    // computed from the same list the stylesheet was generated from cannot fail,
    // and would keep passing if the stylesheet stopped being applied at all.
    // One token from each family: colour, radius, size, motion.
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
    // A duration, and not zero: `0s` is what reduced motion is supposed to
    // produce, and this browser has not asked for it.
    expect(values.motion).toMatch(/^[\d.]+m?s$/);
    expect(values.motion).not.toBe("0s");
  });
});
