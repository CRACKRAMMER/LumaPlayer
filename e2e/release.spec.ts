import { expect, test, type Page } from "@playwright/test";

import { currentTime, dropFiles, fixture, mediaElement } from "./support/luma";

async function pausePlayback(page: Page) {
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect
    .poll(() => mediaElement(page).evaluate((video: HTMLVideoElement) => video.paused))
    .toBe(true);
}

async function returnViaLibrary(page: Page) {
  await page.getByRole("button", { name: "Back to library" }).click();
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await page
    .locator('[data-slot="mini-player-bar"]')
    .getByRole("button", { name: "Now Playing" })
    .click();
  await expect(mediaElement(page)).toBeVisible();
}

test.beforeEach(async ({ page, baseURL }) => {
  await page.goto(baseURL ?? "http://localhost:4173");
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
});

test.describe("phone navigation and queue", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("reaches History and Favourites from the navigation drawer", async ({ page }) => {
    const menu = page.getByRole("button", { name: "Toggle navigation" });
    const drawer = page.getByRole("dialog");
    for (const name of ["History", "Favourites"]) {
      await menu.tap();
      await drawer.getByRole("button", { name, exact: true }).tap();
      await expect(drawer).toBeHidden();
      await expect(page.getByRole("heading", { name, exact: true })).toBeInViewport();
    }
  });

  test("clearing a multi-file queue also closes its active media", async ({ page }) => {
    await dropFiles(page, [await fixture("direct-play.mp4"), await fixture("alternate.webm")]);
    await pausePlayback(page);
    const queue = page.getByRole("banner").getByRole("button", { name: "Queue" });
    await expect(queue).toContainText("2");
    await queue.tap();
    const drawer = page.getByRole("dialog");
    await expect(drawer.locator('[data-slot="queue-row-title"]')).toHaveText([
      "direct-play.mp4",
      "alternate.webm",
    ]);
    await expect(drawer.getByRole("button", { name: "Save as playlist" })).toBeDisabled();
    const clear = drawer.getByRole("button", { name: "Clear queue" });
    await expect(clear).toBeInViewport();
    await clear.tap();
    await expect(drawer.getByText("Queue is empty")).toBeVisible();
    await drawer.getByRole("button", { name: "Close" }).tap();
    await expect(mediaElement(page)).toHaveCount(0);
    await expect(page.locator('[data-slot="mini-player-bar"]')).toHaveCount(0);
  });
});

test("keeps the loaded subtitle track when returning from the library", async ({ page }) => {
  await dropFiles(page, [await fixture("direct-play.mp4")]);
  await pausePlayback(page);
  await dropFiles(page, [await fixture("subtitles/sample.vtt")]);
  // Keep the clock inside one cue for the entire round trip, regardless of browser speed.
  await mediaElement(page).evaluate((video: HTMLVideoElement) => {
    video.currentTime = 1;
  });
  const cue = page
    .locator('[data-slot="subtitle-overlay"]')
    .getByText("The first line.", { exact: true });
  await expect(cue).toBeVisible();
  await returnViaLibrary(page);
  await expect(cue).toBeVisible();
});

test("validates jumps and seeks to a session bookmark after leaving the player", async ({
  page,
}) => {
  await dropFiles(page, [await fixture("direct-play.mp4")]);
  await pausePlayback(page);
  await page.getByRole("button", { name: "More", exact: true }).click();
  const open = page.getByRole("button", { name: "Time & bookmarks" });
  const dialog = page.getByRole("dialog");
  const time = dialog.getByRole("textbox", { name: "Go to time" });
  await open.click();
  await time.fill("01:00");
  await time.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Choose a time up to");
  await time.fill("00:04");
  await time.press("Enter");
  await expect(dialog).toBeHidden();
  await expect.poll(() => currentTime(page)).toBeCloseTo(4, 1);

  await open.click();
  const add = dialog.getByRole("button", { name: "Bookmark current time" });
  await add.click();
  await expect(add).toBeDisabled();
  await time.fill("1");
  await time.press("Enter");
  await expect(dialog).toBeHidden();
  await expect.poll(() => currentTime(page)).toBeCloseTo(1, 1);
  await returnViaLibrary(page);
  await page.keyboard.press("Control+t");
  await dialog.getByRole("button", { name: "0:04", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => currentTime(page)).toBeCloseTo(4, 1);
});

test("plays a picker handle and keeps the media when rotating or going fullscreen", async ({
  page,
}) => {
  // Use the browser's FileSystemFileHandle implementation. Only replace the OS
  // picker, which is outside the page controlled by Playwright.
  await page.addInitScript(
    async ({ base64, name }) => {
      const picked = (async () => {
        const root = await navigator.storage.getDirectory();
        const handle = await root.getFileHandle(name, { create: true });
        const writer = await handle.createWritable();
        await writer.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
        await writer.close();
        return handle;
      })();
      Object.defineProperty(window, "showOpenFilePicker", { value: async () => [await picked] });
    },
    await fixture("direct-play.mp4"),
  );
  await page.reload();
  await page.getByRole("banner").getByRole("button", { name: "Open file" }).click();
  await pausePlayback(page);
  const video = mediaElement(page);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  const player = page.locator('[data-slot="player-screen"]');
  await player.getByRole("button", { name: "More", exact: true }).click();
  await player.getByRole("button", { name: /Rotate/ }).click();
  await player.getByRole("combobox", { name: /Video fit/ }).selectOption("cover");
  await expect(video).toHaveCSS("object-fit", "cover");
  await expect(player).toHaveAttribute("data-rotation", "90");
  const surface = await page.locator('[data-slot="player-surface"]').boundingBox();
  const picture = await video.boundingBox();
  expect(Math.abs((surface?.width ?? 0) - (picture?.width ?? -10))).toBeLessThan(2);
  await player.getByRole("combobox", { name: /Sleep timer/ }).selectOption("15");
  await player.getByRole("button", { name: "Cancel sleep timer" }).click();
  await expect(player.getByRole("combobox", { name: /Sleep timer/ })).toHaveValue("0");
  await page.keyboard.press("]");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.25);
  await page.keyboard.press("f");
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("data-slot")))
    .toBe("player-layout");
  await page.keyboard.press("f");
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
});
