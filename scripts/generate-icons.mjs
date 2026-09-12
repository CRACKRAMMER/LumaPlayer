/**
 * Draw Luma's application icon, and write it as a 1024×1024 PNG.
 *
 * ## Why this draws pixels instead of shipping a PNG
 *
 * A committed binary is a thing nobody can review and nobody can change: the
 * only way to alter it is to open an image editor, and the only way to know what
 * it contains is to look at it. This is forty lines of arithmetic that produce a
 * deterministic file, so the icon is code like everything else — the shape is
 * legible in the diff, and adjusting the accent colour is a one-line change.
 *
 * `pnpm tauri icon` then derives every size and format the bundles need
 * (`.icns`, `.ico`, the PNG set, the Windows Store logos) from this one file.
 *
 * ## Why there is no PNG encoder here
 *
 * Node's `zlib` does the only part that is not arithmetic. A PNG is a signature,
 * an `IHDR`, an `IDAT` of zlib-compressed scanlines each prefixed with a filter
 * byte, and an `IEND`; the filter byte is 0 (None) for every row, which is what
 * makes this a straight transcription rather than an encoder.
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const OUTPUT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../src-tauri/icons/source.png',
);

/**
 * The palette, read from the design tokens' own values rather than retyped.
 *
 * These are `@luma/tokens`' dark-surface and accent colours. Duplicated as
 * numbers because tokens are CSS custom properties and a PNG encoder cannot
 * read CSS; `check-styles.mjs` is where drift between the two would surface, and
 * an icon whose accent no longer matches the app is a thing a person notices.
 */
const BACKGROUND = [0x0b, 0x0d, 0x12];
const RIM = [0x2a, 0x2f, 0x3d];
const ACCENT = [0xf5, 0x9e, 0x0b];
const ACCENT_HI = [0xff, 0xd0, 0x66];

/** A rounded square's signed distance, negative inside. */
function roundedSquareDistance(x, y, half, radius) {
  const dx = Math.abs(x) - (half - radius);
  const dy = Math.abs(y) - (half - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - radius;
}

/**
 * The play glyph: three half-planes, each with a normal that points inward.
 *
 * Built once rather than per pixel, because the inward direction of an edge is a
 * property of the shape and computing it 1 048 576 times would be both wasteful
 * and a chance to get the sign wrong one pixel at a time.
 *
 * The sign is the thing to get right. The first version of this took the
 * distance to the nearest edge and reported its magnitude, which for a point in
 * the middle of the triangle is *large* — so the glyph rendered as a one-pixel
 * outline with a hole in it. It looked deliberate enough to pass a glance and is
 * exactly what `assertGlyphIsSolid` below now refuses to let through.
 */
function buildTriangle(size) {
  const width = size * 0.866;
  const vertices = [
    [-width / 2, -size / 2], // top left
    [width / 2, 0], // apex, pointing right
    [-width / 2, size / 2], // bottom left
  ];
  const centroid = [
    (vertices[0][0] + vertices[1][0] + vertices[2][0]) / 3,
    (vertices[0][1] + vertices[1][1] + vertices[2][1]) / 3,
  ];

  return vertices.map((from, index) => {
    const to = vertices[(index + 1) % vertices.length];
    const ex = to[0] - from[0];
    const ey = to[1] - from[1];
    const length = Math.hypot(ex, ey);
    let nx = -ey / length;
    let ny = ex / length;
    // Point the normal at the centroid. Which side the perpendicular lands on
    // depends on the winding, and the winding is not worth remembering.
    if (nx * (centroid[0] - from[0]) + ny * (centroid[1] - from[1]) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { from, nx, ny };
  });
}

/** Signed distance to the glyph, negative inside. */
function triangleDistance(edges, x, y) {
  let nearest = Infinity;
  for (const edge of edges) {
    const distance = edge.nx * (x - edge.from[0]) + edge.ny * (y - edge.from[1]);
    if (distance < nearest) nearest = distance;
  }
  // Positive inside for a convex polygon, so negate to match the convention.
  return -nearest;
}

/** Antialiasing: how much of a pixel is inside, from its distance in pixels. */
function coverage(distance) {
  return Math.min(Math.max(0.5 - distance, 0), 1);
}

function blend(base, top, alpha) {
  return [
    Math.round(base[0] + (top[0] - base[0]) * alpha),
    Math.round(base[1] + (top[1] - base[1]) * alpha),
    Math.round(base[2] + (top[2] - base[2]) * alpha),
  ];
}

const GLYPH = buildTriangle(SIZE * 0.42);

/** One pixel of the icon, as `[r, g, b, a]`. */
function pixel(px, py) {
  const half = SIZE / 2;
  // Sample at the pixel centre, so the shape is not offset by half a pixel.
  const x = px - half + 0.5;
  const y = py - half + 0.5;

  const plate = roundedSquareDistance(x, y, half * 0.94, SIZE * 0.2);
  const plateCoverage = coverage(plate);
  if (plateCoverage <= 0) return [0, 0, 0, 0];

  // The plate: a vertical gradient of the surface colour, with a rim one pixel
  // wide so the icon reads as an object rather than as a hole in the launcher.
  const t = (y + half) / SIZE;
  let colour = blend(BACKGROUND, [0x16, 0x1a, 0x24], t);
  const rim = Math.abs(plate) - SIZE * 0.004;
  colour = blend(colour, RIM, coverage(rim));

  // The glyph: a play triangle with a soft highlight along its upper edge, so
  // it reads as warm metal rather than as flat orange.
  const glyphCoverage = coverage(triangleDistance(GLYPH, x, y));
  if (glyphCoverage > 0) {
    const highlight = Math.min(Math.max(0.5 - (y + SIZE * 0.1) / (SIZE * 0.5), 0), 1);
    colour = blend(colour, blend(ACCENT, ACCENT_HI, highlight * 0.7), glyphCoverage);
  }

  return [colour[0], colour[1], colour[2], Math.round(plateCoverage * 255)];
}

/** Encode RGBA rows as a PNG. */
function encodePng(pixels, size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    raw[offset] = 0; // filter: None
    offset += 1;
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixels[y * size + x];
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
      offset += 4;
    }
  }

  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The CRC-32 every PNG chunk carries. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Assert the glyph is a solid, and not the outline of one.
 *
 * This exists because the first version of the shape arithmetic produced
 * exactly that — a hollow triangle with a warm one-pixel border, which looks
 * intentional in a 64-pixel preview and is obviously wrong at 1024. A check
 * that the middle of the glyph is the accent colour is three lines, and it is
 * the difference between noticing and shipping it.
 */
function assertGlyphIsSolid(pixels) {
  const centre = pixels[Math.floor(SIZE / 2) * SIZE + Math.floor(SIZE / 2)];
  const [r, g, b, a] = centre;
  if (a !== 255) {
    throw new Error(`the icon's centre must be opaque, got alpha ${a}`);
  }
  // Warm: red above green above blue, which no shade of the plate colour is.
  if (!(r > g && g > b && r > 0x80)) {
    throw new Error(
      `the glyph's centre must be the accent colour, got rgb(${r}, ${g}, ${b}) — ` +
        'a hollow glyph would read as the plate here',
    );
  }
}

const pixels = new Array(SIZE * SIZE);
for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    pixels[y * SIZE + x] = pixel(x, y);
  }
}
assertGlyphIsSolid(pixels);

mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, encodePng(pixels, SIZE));
process.stdout.write(`Wrote ${OUTPUT}\n`);
