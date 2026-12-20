import { expect, test } from "@playwright/test";
import { dropFiles, fixture, watchConsole } from "./support/luma";

// In-memory PCM keeps the mixed queue test independent of device codecs.
function wav() {
  const length = 8 * 8000;
  const bytes = Buffer.alloc(44 + length);
  bytes.write("RIFF");
  bytes.writeUInt32LE(length + 36, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(length, 40);
  bytes.fill(128, 44);
  return { name: "tone.wav", mime: "audio/wav", base64: bytes.toString("base64") };
}

test("mixed playback retires each inactive node and preserves the active one across views", async ({
  page,
}) => {
  const errors = watchConsole(page);
  await page.goto("http://localhost:4173");
  await dropFiles(page, [wav(), await fixture("direct-play.mp4"), { ...wav(), name: "other.wav" }]);
  const audio = page.locator("audio");
  const video = page.locator("video");
  await expect(audio).toHaveCount(1);
  await expect
    .poll(() => audio.evaluate((el: HTMLMediaElement) => el.currentTime))
    .toBeGreaterThan(0.05);
  const original = await audio.elementHandle();
  await audio.evaluate((node: HTMLMediaElement) => {
    node.playbackRate = 1.25;
    node.volume = 0.65;
  });
  await page.getByRole("button", { name: "Mute", exact: true }).click();
  await page.getByRole("button", { name: "Back to library" }).click();
  const mini = page.locator('[data-slot="mini-player-bar"]');
  await expect(mini.locator('[data-pd-component="AudioPlayer"]')).toBeVisible();
  expect(await original?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(
    true,
  );
  await mini.getByRole("button", { name: "Next", exact: true }).click();
  await expect
    .poll(() => video.evaluate((el: HTMLMediaElement) => el.currentTime))
    .toBeGreaterThan(0.05);
  const movie = await video.elementHandle();
  expect(
    await video.evaluate((n: HTMLMediaElement) => [n.muted, n.volume, n.playbackRate]),
  ).toEqual([true, 0.65, 1.25]);
  expect(
    await original?.evaluate((el: HTMLMediaElement) => el.paused && !el.hasAttribute("src")),
  ).toBe(true);
  await mini.getByRole("button", { name: "Now Playing" }).click();
  await expect(video).toBeVisible();
  expect(await movie?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(true);
  await video.evaluate((el: HTMLMediaElement) => {
    el.currentTime = el.duration - 0.1;
  });
  await expect(audio).toHaveCount(1);
  await expect
    .poll(() => audio.evaluate((el: HTMLMediaElement) => el.currentTime))
    .toBeGreaterThan(0.05);
  expect(await original?.evaluate((el: HTMLMediaElement) => el.isConnected && !el.paused)).toBe(
    true,
  );
  expect(
    await movie?.evaluate((el: HTMLMediaElement) => el.paused && !el.hasAttribute("src")),
  ).toBe(true);
  expect(
    await audio.evaluate((n: HTMLMediaElement) => [n.muted, n.volume, n.playbackRate]),
  ).toEqual([true, 0.65, 1.25]);
  await expect(page.locator("audio,video")).toHaveCount(1);
  expect(errors).toEqual([]);
});
