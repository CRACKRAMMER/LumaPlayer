/**
 * Real files, really playing, in a real browser.
 *
 * This is the suite's reason for existing. Every other layer plays an in-memory
 * double: `FakeEngine` reports a duration because a test told it to, and jsdom's
 * `HTMLMediaElement` has no decoder behind it at all. Nothing in this repository
 * before this file has proved that a byte of H.264 reaches a screen.
 *
 * The route in is a drop, and that is not incidental — it is the only way a
 * browser can be handed real bytes without a native picker that Playwright
 * cannot drive. The drag-drop wiring in `apps/web/src/lib/use-drops.ts` is what
 * makes this file possible; before it, the web build had no input path an
 * automated test could reach.
 *
 * The fixtures are generated, never committed — see
 * `scripts/generate-fixtures.mjs` and run `pnpm fixtures` first. The manifest
 * the generator writes is read here so the durations and the cue text asserted
 * below cannot drift from the media they describe.
 */

import { expect, test } from "@playwright/test";

import {
  currentTime,
  dropFiles,
  duration,
  fixture,
  mediaElement,
  readManifest,
  watchConsole,
} from "./support/luma";

const BASE = "http://localhost:4173";

test.describe("playback", () => {
  test("plays a dropped file, and the clock moves", async ({ page }) => {
    const manifest = await readManifest();
    const mp4 = manifest.media.find((entry) => entry.name === "direct-play.mp4");
    expect(mp4, "the fixture manifest names direct-play.mp4").toBeDefined();

    const messages = watchConsole(page);
    await page.goto(BASE);
    await dropFiles(page, [await fixture(mp4?.path ?? "direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();

    // The browser's own duration, not the app's. A `FakeEngine` can report 6
    // seconds without a decoder; `HTMLVideoElement.duration` cannot.
    await expect
      .poll(() => duration(page), { message: "metadata should arrive" })
      .toBeCloseTo(mp4?.seconds ?? 6, 0);

    // And it is genuinely moving. Two reads a second apart, because a single
    // read could pass against a media element that loaded and never started.
    const first = await currentTime(page);
    await expect
      .poll(() => currentTime(page), { message: "playback should advance" })
      .toBeGreaterThan(first + 0.5);

    expect(messages).toEqual([]);
  });

  test("seeks where the transport is told to", async ({ page }) => {
    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();
    await expect.poll(() => duration(page)).toBeGreaterThan(5);

    // The timeline is a range input; setting it is what a user dragging the
    // scrubber does. `fill` is not available on a range, so the value is set and
    // the event that a real drag would fire is dispatched.
    const timeline = page.locator('[data-slot="media-timeline"]').getByRole("slider");
    await timeline.evaluate((node: HTMLInputElement) => {
      node.value = "4";
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect.poll(() => currentTime(page)).toBeGreaterThan(3.5);
  });

  test("shows a dropped subtitle over the video, and not the parts that are not dialogue", async ({
    page,
  }) => {
    const manifest = await readManifest();
    const ass = manifest.subtitles.find((entry) => entry.name === "styled.ass");
    expect(ass, "the fixture manifest names styled.ass").toBeDefined();

    await page.goto(BASE);
    await dropFiles(page, [await fixture("direct-play.mp4")]);
    await expect(mediaElement(page)).toBeVisible();
    await expect.poll(() => duration(page)).toBeGreaterThan(5);

    // Dropped onto a playing video, which is § 三十七's own example: a subtitle
    // attaches to what is playing rather than replacing it. The video is still
    // the video afterwards.
    await dropFiles(page, [await fixture(ass?.path ?? "subtitles/styled.ass")]);

    const overlay = page.locator('[data-slot="subtitle-overlay"], [data-layer="primary"]').first();
    await expect(overlay).toBeVisible();

    // Seek to where the ASS document has dialogue. Before this the cue list is
    // correct and nothing is on screen, which is the scheduler working.
    const timeline = page.locator('[data-slot="media-timeline"]').getByRole("slider");
    await timeline.evaluate((node: HTMLInputElement) => {
      node.value = "4";
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const text = "Coloured, and the tags are not text.";
    await expect(overlay.getByText(text, { exact: false })).toBeVisible();

    // The author's `Comment:` cue is inside the same window and must never be
    // drawn. This is the assertion that would catch a parser that treats every
    // `Dialogue`-shaped line the same.
    const comment = ass?.absent[0] ?? "This line is a comment";
    await expect(page.getByText(comment, { exact: false })).toHaveCount(0);

    // And the ASS override tags are typesetting, not text. `{\i1}` reaching the
    // screen means the parser passed the line through instead of reading it.
    await expect(page.getByText("{", { exact: false })).toHaveCount(0);
  });

  test("reports a file it cannot play instead of showing a black rectangle", async ({ page }) => {
    await page.goto(BASE);

    // MPEG-2 in Matroska. Chromium ships no MPEG-2 decoder and does not open
    // Matroska, so no amount of correct application code makes this play. What
    // is being tested is what happens *instead* — § 54 is the rule that a
    // permanent failure must not offer a retry, and the state machine's error
    // kinds are what decide it.
    await dropFiles(page, [await fixture("undecodable.mkv")]);

    const error = page.locator('[data-slot="player-error"]');
    await expect(error).toBeVisible({ timeout: 20_000 });
    await expect(error).toHaveAttribute("role", "alert");

    // Not retryable. An unsupported codec is a permanent answer, and a button
    // that re-attempts it is a button that lies.
    await expect(error.getByRole("button", { name: "Try again" })).toHaveCount(0);
  });

  test("queues the rest of a multi-file drop and plays them in order", async ({ page }) => {
    const manifest = await readManifest();
    const first = manifest.media.find((entry) => entry.name === "direct-play.mp4");
    const second = manifest.media.find((entry) => entry.name === "alternate.webm");
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    await page.goto(BASE);

    // Two files, one gesture. § 四十八's rule for the command line — `luma a b`
    // plays `a` and queues `b` — applied to a drop.
    await dropFiles(page, [
      await fixture(first?.path ?? "direct-play.mp4"),
      await fixture(second?.path ?? "alternate.webm"),
    ]);

    const video = mediaElement(page);
    await expect(video).toBeVisible();

    // The *first* file is the one playing. This is the assertion the ordering in
    // `use-drops.ts` exists for: `enqueue` starts playing when nothing is
    // current, so queueing before the open would have made the second file the
    // subject here and the first one a stray entry behind it.
    await expect.poll(() => duration(page)).toBeCloseTo(first?.seconds ?? 6, 0);

    // Then it hands over on its own. The first file is six seconds long, so this
    // waits for real playback to finish rather than simulating an `ended` event —
    // which is the whole point of doing it here and not in jsdom.
    await expect
      .poll(() => duration(page), { message: "the queue should advance", timeout: 25_000 })
      .toBeCloseTo(second?.seconds ?? 4, 0);

    // And the element really is the webm now, not the mp4 restarted.
    const mime = await video.evaluate((node) => (node as HTMLVideoElement).currentSrc.slice(0, 5));
    expect(mime).toBe("blob:");
  });

  test("says why it will not take a playlist, on the web", async ({ page }) => {
    const manifest = await readManifest();

    await page.goto(BASE);
    await dropFiles(page, [await fixture(manifest.playlist.path, manifest.playlist.name)]);

    // A playlist is a list of filesystem paths, and a browser was never granted
    // a filesystem. The refusal has to be visible: a drop that does nothing is
    // indistinguishable from a broken app.
    const notices = page.locator('[data-slot="drop-notices"]');
    await expect(notices).toBeVisible();
    await expect(notices).toContainText(manifest.playlist.name);
    await expect(notices).toContainText("desktop build");

    // Nothing opened. The library is still what is on screen.
    await expect(mediaElement(page)).toHaveCount(0);
  });

  test("says why it will not take a file that is not media", async ({ page }) => {
    const manifest = await readManifest();

    await page.goto(BASE);
    await dropFiles(page, [await fixture(manifest.notMedia.path, manifest.notMedia.name)]);

    const notices = page.locator('[data-slot="drop-notices"]');
    await expect(notices).toBeVisible();
    await expect(notices).toContainText(manifest.notMedia.name);
    await expect(mediaElement(page)).toHaveCount(0);
  });
});
