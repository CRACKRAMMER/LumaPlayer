/**
 * Draw Luma's application icon, at every size the two shells ask for.
 *
 * ## Why this draws pixels instead of shipping a PNG
 *
 * A committed binary is a thing nobody can review and nobody can change: the
 * only way to alter it is to open an image editor, and the only way to know what
 * it contains is to look at it. This is a few dozen lines of arithmetic that
 * produce deterministic files, so the icon is code like everything else — the
 * shape is legible in the diff, and the palette comes from the design tokens
 * rather than from a colour picker (see `readPalette`).
 *
 * ## Who consumes what
 *
 *  - `src-tauri/icons/source.png` (1024) is the master. `pnpm tauri icon`
 *    derives every size and format the desktop bundles need — `.icns`, `.ico`,
 *    the PNG set, the Windows Store logos — from that one file.
 *  - `apps/web/public/icon-192.png`, `icon-512.png` and `maskable-512.png` are
 *    what `manifest.webmanifest` names, and what a browser paints on a home
 *    screen or an install prompt. `apple-touch-icon.png` is what iOS reads,
 *    which looks for that exact filename and ignores the manifest.
 *
 * ## Why every size is rendered rather than downscaled
 *
 * Rendering is a signed-distance field, so each size is evaluated at its own
 * resolution and the edges are antialiased against *that* pixel grid. A 512
 * downsampled from 1024 is a resampled photograph of a shape; this is the shape.
 * It costs one pass per target and removes a resampling step nobody would ever
 * have checked.
 *
 * ## The maskable icon is a different drawing
 *
 * A maskable icon is cropped by the launcher to whatever shape the platform
 * wants — a circle, a squircle, a teardrop — and only the middle 80% is
 * guaranteed to survive. The same plate that fills the frame nicely at 1024
 * would lose its corners, so the maskable target draws the plate inset inside
 * that safe area instead of at the edge.
 *
 * ## Why there is no PNG encoder here
 *
 * Node's `zlib` does the only part that is not arithmetic. A PNG is a signature,
 * an `IHDR`, an `IDAT` of zlib-compressed scanlines each prefixed with a filter
 * byte, and an `IEND`; the filter byte is 0 (None) for every row, which is what
 * makes this a straight transcription rather than an encoder.
 */

import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every icon this script writes.
 *
 * `extent` is how much of the half-width the plate fills. 0.94 is a plate that
 * nearly touches the frame — right for a launcher that shows the whole square.
 * 0.72 is the safe area a maskable icon is cropped to, and is what Android
 * needs to not cut the corners off.
 */
const TARGETS = [
  { file: "src-tauri/icons/source.png", size: 1024, extent: 0.94 },
  { file: "apps/web/public/icon-192.png", size: 192, extent: 0.94 },
  { file: "apps/web/public/icon-512.png", size: 512, extent: 0.94 },
  { file: "apps/web/public/maskable-512.png", size: 512, extent: 0.72 },
  { file: "apps/web/public/apple-touch-icon.png", size: 180, extent: 0.94 },
];

/**
 * The palette, read out of the design tokens rather than retyped.
 *
 * An icon is the one piece of the product that is *only* colour: there is no
 * layout, no type, no interaction to say what it belongs to, so an accent that
 * has drifted from the app's is not a detail — it is the whole mark being wrong.
 * Retyping four hex values here would compile, ship, and be noticed by nobody
 * until someone put the icon next to the app.
 *
 * It reads `tokens.css` rather than importing `schema.ts`, because this script
 * is plain Node with no build step and no TypeScript loader; `tokens.css` is the
 * committed rendering of the schema (`css.test.ts` fails the moment the two
 * disagree), and `check-styles.mjs` reads the same file the same way.
 *
 * Dark rather than light, because an application icon is not themed: it is one
 * image, shown against whatever the launcher paints, and dark is the palette the
 * player is in whenever it is playing something — which is the moment the icon
 * is on screen.
 */
function readPalette() {
  const css = readFileSync(resolve(ROOT, "packages/tokens/src/tokens.css"), "utf8")
    // Comments first: the file's own header shows `[data-theme="dark"] { … }` as
    // an example of how to override a token, and that example is the first thing
    // a naive search finds. `check-styles.mjs` strips them for the same reason.
    .replace(/\/\*[\s\S]*?\*\//g, "");

  // The attribute block, not the `prefers-color-scheme` one. Both hold the same
  // declarations, and the first is the one this reaches.
  const block = /\[data-theme="dark"\]\s*\{([\s\S]*?)\}/.exec(css);
  if (block === null) {
    throw new Error('tokens.css has no [data-theme="dark"] block to take the icon palette from');
  }

  const declared = new Map();
  for (const declaration of block[1].split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    declared.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
  }

  return (name) => {
    const value = declared.get(name);
    if (value === undefined) {
      throw new Error(`tokens.css's dark theme declares no ${name}`);
    }
    const hex = /^#([0-9a-f]{6})$/.exec(value);
    if (hex === null) {
      throw new Error(`${name} is ${value}, which is not a #rrggbb colour an icon can blend`);
    }
    const digits = hex[1];
    return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16));
  };
}

const palette = readPalette();
const BACKGROUND = palette("--color-background");
const SURFACE = palette("--color-surface");
const RIM = palette("--color-border");
const ACCENT = palette("--color-accent");
/** The glyph's highlight: the accent lifted toward white, so it reads as metal
 * rather than as flat colour. Derived, so any accent gets a lit edge. */
const ACCENT_HI = blend(ACCENT, [255, 255, 255], 0.45);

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

/**
 * One drawing, at one size.
 *
 * Everything geometric is expressed as a fraction of `size`, so the shape is
 * identical at 180 and at 1024 and only the sampling changes. The glyph is built
 * per size because its own edges have to land on that size's pixel grid.
 */
function draw(size, extent) {
  const half = size / 2;
  const glyph = buildTriangle(size * 0.42);
  const pixels = new Array(size * size);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      // Sample at the pixel centre, so the shape is not offset by half a pixel.
      const x = px - half + 0.5;
      const y = py - half + 0.5;

      const plate = roundedSquareDistance(x, y, half * extent, size * 0.2);
      const plateCoverage = coverage(plate);
      if (plateCoverage <= 0) {
        pixels[py * size + px] = [0, 0, 0, 0];
        continue;
      }

      // The plate: a vertical gradient from the page colour to the panel colour,
      // with a rim one pixel wide so the icon reads as an object rather than as
      // a hole in the launcher. The rim is a fraction of the *size*, so it stays
      // visually one pixel-ish at every target rather than vanishing at 180.
      const t = (y + half) / size;
      let colour = blend(BACKGROUND, SURFACE, t);
      const rim = Math.abs(plate) - size * 0.004;
      colour = blend(colour, RIM, coverage(rim));

      // The glyph: a play triangle with a soft highlight along its upper edge,
      // so it reads as warm metal rather than as flat orange.
      const glyphCoverage = coverage(triangleDistance(glyph, x, y));
      if (glyphCoverage > 0) {
        const highlight = Math.min(Math.max(0.5 - (y + size * 0.1) / (size * 0.5), 0), 1);
        colour = blend(colour, blend(ACCENT, ACCENT_HI, highlight * 0.7), glyphCoverage);
      }

      pixels[py * size + px] = [colour[0], colour[1], colour[2], Math.round(plateCoverage * 255)];
    }
  }

  return pixels;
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
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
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
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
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
 * exactly that — a hollow triangle with a one-pixel border, which looks
 * intentional in a 64-pixel preview and is obviously wrong at 1024.
 *
 * The property asserted is *which* colour the centre is, not what that colour
 * is: the first draft of this checked "red above green above blue", which was
 * true of the amber glyph it was written against and false of every violet one.
 * A test that only passes for the palette it was written beside is not a test of
 * the shape. So the centre has to be nearer the accent than either plate colour,
 * which is exactly the difference between a filled glyph and a hollow one and
 * holds whatever the accent happens to be.
 */
function assertGlyphIsSolid(pixels, size) {
  const centre = pixels[Math.floor(size / 2) * size + Math.floor(size / 2)];
  const [r, g, b, a] = centre;
  if (a !== 255) {
    throw new Error(`the icon's centre must be opaque, got alpha ${a}`);
  }

  const distanceTo = (colour) => Math.hypot(r - colour[0], g - colour[1], b - colour[2]);
  // The glyph carries a highlight, so the centre is the accent lit slightly —
  // never exactly it. Nearest-of-three is the comparison that does not care.
  const glyph = distanceTo(ACCENT);
  const plate = Math.min(distanceTo(BACKGROUND), distanceTo(SURFACE));
  if (glyph >= plate) {
    throw new Error(
      `the icon's centre must be the glyph, got rgb(${r}, ${g}, ${b}) — ` +
        `${glyph.toFixed(0)} from the accent against ${plate.toFixed(0)} from the plate, ` +
        "which is what a hollow glyph looks like",
    );
  }
}

for (const target of TARGETS) {
  const pixels = draw(target.size, target.extent);
  // Every target, not just the master: the check is three comparisons, and the
  // failure it catches — a hollow glyph — renders at 180 as a coloured blob
  // that looks fine at a glance. It was caught at 1024, once, which is exactly
  // the size nobody looks at.
  assertGlyphIsSolid(pixels, target.size);

  const output = resolve(ROOT, target.file);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, encodePng(pixels, target.size));
  process.stdout.write(`Wrote ${target.file} (${String(target.size)}px)\n`);
}

// Generate native resources from the same master as the PWA. Tauri's default
// output includes iOS files, so stage them outside the repository.
const stage = mkdtempSync(join(tmpdir(), "luma-icons-"));
try {
  execFileSync(process.execPath, [
    resolve(ROOT, "node_modules/@tauri-apps/cli/tauri.js"),
    "icon",
    resolve(ROOT, "src-tauri/icons/source.png"),
    "--output",
    stage,
  ]);
  for (const name of readdirSync(stage)) {
    if (/\.(png|icns|ico)$/.test(name)) {
      copyFileSync(join(stage, name), resolve(ROOT, "src-tauri/icons", name));
    }
  }
  const android = join(stage, "android");
  const color = join(android, "values/ic_launcher_background.xml");
  writeFileSync(color, readFileSync(color, "utf8").replace("#fff<", "#0b0b10<"));
  cpSync(android, resolve(ROOT, "src-tauri/gen/android/app/src/main/res"), { recursive: true });
} finally {
  rmSync(stage, { force: true, recursive: true });
}
