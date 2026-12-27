import { deflateSync } from "node:zlib";

import { expect, type Locator, type Page } from "@playwright/test";

import type { WireFile } from "./luma";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function boxesOverlap(a: Box, b: Box, tolerance = 1): boolean {
  return (
    a.x < b.x + b.width - tolerance &&
    a.x + a.width > b.x + tolerance &&
    a.y < b.y + b.height - tolerance &&
    a.y + a.height > b.y + tolerance
  );
}

/**
 * Verifies that the application shell fills 100% of the viewport with no
 * horizontal overflow, no blank void beneath the root container, and no double
 * root scrollbar.
 */
export async function assertViewportFilled(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  expect(viewport, "viewport must be defined").not.toBeNull();

  const metrics = await page.evaluate(() => {
    const html = document.documentElement;
    const shell = document.querySelector<HTMLElement>('[data-slot="app-shell"]');
    const rect = shell?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      clientHeight: html.clientHeight,
      scrollWidth: html.scrollWidth,
      scrollHeight: html.scrollHeight,
      shell: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
    };
  });

  expect(metrics.shell, "app-shell must be rendered").not.toBeNull();
  expect(Math.abs(metrics.clientHeight - metrics.innerHeight)).toBeLessThanOrEqual(2);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 2);
  expect(metrics.shell!.x).toBeLessThanOrEqual(1);
  expect(metrics.shell!.y).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics.shell!.width - metrics.innerWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs(metrics.shell!.height - metrics.innerHeight)).toBeLessThanOrEqual(2);
}

/**
 * Verifies overlay/dialog integrity:
 * - visible and completely inside the viewport
 * - zero horizontal overflow
 * - exactly ONE close button matching `closeLabel` (no duplicate Close + X)
 * - close button never overlaps a visible dialog title
 */
export async function assertDialogIntegrity(
  page: Page,
  dialog: Locator,
  closeLabel: string,
): Promise<void> {
  await expect(dialog).toBeVisible();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  // Wait for slide-in / entrance transform transitions (e.g. Drawers) to settle inside the viewport.
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      if (box === null) return false;
      return (
        box.x >= -2 &&
        box.y >= -2 &&
        box.x + box.width <= viewport!.width + 2 &&
        box.y + box.height <= viewport!.height + 2
      );
    })
    .toBe(true);

  const overflowX = await dialog.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflowX).toBeLessThanOrEqual(2);

  const closeButtons = dialog.getByRole("button", { name: closeLabel, exact: true });
  await expect(closeButtons).toHaveCount(1);
  const closeBox = await closeButtons.first().boundingBox();
  expect(closeBox, "close button must be visible").not.toBeNull();

  const title = dialog.locator('[data-slot="dialog-title"]').first();
  if ((await title.count()) > 0 && (await title.isVisible())) {
    const titleBox = await title.boundingBox();
    // Skip sr-only titles (1x1px clip box).
    if (titleBox !== null && titleBox.width > 4 && titleBox.height > 4) {
      expect(
        boxesOverlap(titleBox, closeBox!),
        `Dialog title (${JSON.stringify(titleBox)}) must not overlap close button (${JSON.stringify(closeBox)})`,
      ).toBe(false);
    }
  }
}

/**
 * Verifies that `overlay` floats over the lower portion of `stage` rather than
 * stacking outside/below it.
 */
export async function assertElementOverlapsBottomOf(
  overlay: Locator,
  stage: Locator,
): Promise<void> {
  const overlayBox = await overlay.boundingBox();
  const stageBox = await stage.boundingBox();
  expect(overlayBox, "overlay bounding box").not.toBeNull();
  expect(stageBox, "stage bounding box").not.toBeNull();

  expect(overlayBox!.width).toBeGreaterThanOrEqual(stageBox!.width * 0.85);
  expect(overlayBox!.y).toBeGreaterThanOrEqual(stageBox!.y + stageBox!.height * 0.45);
  expect(overlayBox!.y + overlayBox!.height).toBeLessThanOrEqual(
    stageBox!.y + stageBox!.height + 2,
  );
}

/**
 * Verifies that `element` spans 100% of the viewport width edge-to-edge.
 */
export async function assertFullWidth(page: Page, element: Locator): Promise<void> {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const box = await element.boundingBox();
  expect(box, "element must have a bounding box").not.toBeNull();
  expect(box!.x).toBeLessThanOrEqual(2);
  expect(Math.abs(box!.width - viewport!.width)).toBeLessThanOrEqual(2);
}

/**
 * Verifies the desktop shell layout invariant:
 * - Left `[data-slot="sidebar"]` spans 100% of the window height top-to-bottom.
 * - `element` (e.g. `MiniPlayerBar`) aligns flush with `#luma-main` (left edge
 *   against the sidebar divider, right edge against the window edge).
 */
export async function assertAlignedWithMain(page: Page, element: Locator): Promise<void> {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  // The sidebar animates its width when returning from the player. Separate
  // Playwright calls can sample different frames even inside Promise.all.
  const { sidebarBox, mainBox, elBox } = await element.evaluate((dock) => {
    function box(node: Element | null) {
      if (!node?.getClientRects().length) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    }
    return {
      sidebarBox: box(document.querySelector('[data-slot="sidebar"]')),
      mainBox: box(document.getElementById("luma-main")),
      elBox: box(dock),
    };
  });

  expect(sidebarBox, "desktop sidebar must be visible").not.toBeNull();
  expect(mainBox, "#luma-main must be visible").not.toBeNull();
  expect(elBox, "docked element must be visible").not.toBeNull();

  // Sidebar occupies 100% full window height.
  expect(sidebarBox!.y).toBeLessThanOrEqual(2);
  expect(Math.abs(sidebarBox!.height - viewport!.height)).toBeLessThanOrEqual(2);

  // MiniPlayerBar aligns edge-to-edge with `#luma-main` and reaches window right edge.
  expect(Math.abs(elBox!.x - mainBox!.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(elBox!.width - mainBox!.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(elBox!.x + elBox!.width - viewport!.width)).toBeLessThanOrEqual(2);
}

/**
 * Verifies that a `<video>` element has decoded real video frames with non-zero
 * intrinsic dimensions.
 */
export async function assertVideoHasDecodedFrame(video: Locator, timeout = 15_000): Promise<void> {
  await expect
    .poll(
      () =>
        video.evaluate((el: HTMLVideoElement) => ({
          readyState: el.readyState,
          width: el.videoWidth,
          height: el.videoHeight,
        })),
      { timeout, message: "video element must decode a real video frame" },
    )
    .toEqual(
      expect.objectContaining({
        readyState: expect.any(Number),
        width: expect.any(Number),
        height: expect.any(Number),
      }),
    );

  await expect
    .poll(
      () =>
        video.evaluate(
          (el: HTMLVideoElement) => el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0,
        ),
      { timeout, message: "videoWidth and videoHeight must be > 0" },
    )
    .toBe(true);
}

/**
 * Generates an in-memory PCM WAV fixture independent of host codecs.
 */
export function createSyntheticWav(name = "tone.wav", seconds = 8): WireFile {
  const length = seconds * 8000;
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
  return { name, mime: "audio/wav", base64: bytes.toString("base64") };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  let crc = 0xffffffff;
  for (const byte of crcInput) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a valid in-memory RGBA PNG image independent of external fixtures.
 */
export function createSyntheticPng(name = "sample.png", width = 64, height = 48): WireFile {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const idx = row + 1 + x * 4;
      raw[idx] = 124;
      raw[idx + 1] = 58;
      raw[idx + 2] = 237;
      raw[idx + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  const png = Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return { name, mime: "image/png", base64: png.toString("base64") };
}
