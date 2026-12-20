/**
 * The web application, in a real browser, as a user gets it.
 *
 * Everything here is a question the other three test layers cannot answer. The
 * unit tests run against modules; the integration tests run against a jsdom
 * document that has no layout, no storage across navigations, and no network.
 * "Does the built application boot without saying anything to the console",
 * "does the theme survive a reload", and "does the browser accept the manifest"
 * are only answerable here.
 */

import { expect, test } from "@playwright/test";

import { watchConsole } from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("the web app", () => {
  test("boots cleanly and shows the library's first-run state", async ({ page }) => {
    const messages = watchConsole(page);

    await page.goto(BASE);

    await expect(page.getByRole("heading", { name: "Luma", level: 1 })).toBeVisible();
    // The platform label is the app reporting which adapter it was composed
    // with. It is the one place the running build says which target it is, which
    // makes it the assertion that this is the *web* build and not a desktop one
    // that happens to be served over http. Read through the app's own `data-slot`
    // convention, which is what every other layer's tests use.
    await expect(page.locator('[data-slot="platform"]')).toHaveText("web");

    // `exact`, because the empty state's own title is a heading too and a
    // substring match resolves to both.
    await expect(
      page.getByRole("heading", { name: "Library", level: 2, exact: true }),
    ).toBeVisible();
    // First run has no folders, and the empty state says so rather than showing
    // an empty grid and letting the user guess.
    await expect(page.getByText("No library folders yet")).toBeVisible();
    const folder = page.getByRole("button", { name: "Add a folder" });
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

    // Nothing was logged. This is the assertion that catches a boot-time crash
    // in a provider, a missing asset, and the 404 a missing favicon produces.
    expect(messages).toEqual([]);
  });

  test("keeps the chosen theme across a reload", async ({ page }) => {
    await page.goto(BASE);

    // A first run follows the OS, and says so by name: the attribute is
    // `system` and not absent. Both would be defensible; what matters is that
    // the value the app writes is the value the boot script recognises on the
    // way back in, which is the assertion below.
    await expect(page.locator("html")).toHaveAttribute("data-theme", "system");

    await page.getByRole("button", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // And the stored value is the one the inline boot script reads. Asserting
    // the attribute alone would pass against a build where the script was
    // dropped and the app re-applied the theme after hydration — which is the
    // flash the script exists to prevent.
    const stored = await page.evaluate(() => localStorage.getItem("luma.theme"));
    expect(stored).toBe("dark");

    await page.getByRole("button", { name: "System" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
  });

  test("serves a manifest and the icons it names", async ({ page, request }) => {
    await page.goto(BASE);

    // Read from the page's own link rather than the literal path, so a manifest
    // renamed in `index.html` and not in the manifest file is caught here.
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

    // Every icon the manifest promises has to exist. A manifest that names a
    // file the server 404s is worse than one with no icons: the browser installs
    // the app with a blank square and reports nothing.
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const icon1 = await request.get(`${BASE}${icon.src}`);
      expect(icon1.status(), `${icon.src} is named by the manifest`).toBe(200);
      expect(icon1.headers()["content-type"]).toContain("image/png");
    }

    // `maskable` is the one purpose that changes how the icon is drawn, and a
    // build that shipped only "any" would look broken on Android's adaptive
    // launcher.
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  test("has no service worker, which is a limitation and not an accident", async ({ page }) => {
    // § PWA asks for an installable app; it does not ask for offline playback,
    // and there is none. This test exists so that the absence is *recorded* —
    // the day someone adds a worker, this fails and the documentation that says
    // there is none gets updated with it.
    await page.goto(BASE);

    const registered = await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      return registrations.length;
    });

    expect(registered).toBe(0);
  });
});
