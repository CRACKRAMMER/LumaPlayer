// Reproduce the 32-unit Luma waveform used in the player header at each
// platform's native resolution. Android and iOS apply their own outer mask.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const master = resolve(root, "src-tauri/icons/luma.svg");
const svg = readFileSync(master, "utf8");
const color = /<rect[^>]*fill="(#[a-f0-9]{6})"/i.exec(svg)?.[1];
if (!color) throw new Error("Missing Luma icon background");
const stage = mkdtempSync(join(tmpdir(), "luma-icons-"));
const render = (input, dir, ...options) =>
  execFileSync(process.execPath, [
    resolve(root, "node_modules/@tauri-apps/cli/tauri.js"),
    "icon",
    input,
    "--output",
    dir,
    ...options,
  ]);

try {
  const native = join(stage, "native");
  render(master, native);
  // Tauri emits ICNS resources in hash-map order. Sort the complete chunks
  // by type so regenerating an unchanged SVG leaves a clean checkout.
  const icns = join(native, "icon.icns");
  const bytes = readFileSync(icns);
  const chunks = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > bytes.length) throw new Error("Invalid ICNS chunk");
    chunks.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  chunks.sort((a, b) => a.readUInt32BE(0) - b.readUInt32BE(0));
  writeFileSync(icns, Buffer.concat([bytes.subarray(0, 8), ...chunks]));

  for (const name of readdirSync(native)) {
    if (/\.(png|icns|ico)$/.test(name)) {
      copyFileSync(join(native, name), resolve(root, "src-tauri/icons", name));
    }
  }
  const android = join(native, "android");
  const background = join(android, "values/ic_launcher_background.xml");
  writeFileSync(
    background,
    `<resources>\n  <color name="ic_launcher_background">${color}</color>\n</resources>\n`,
  );
  cpSync(android, resolve(root, "src-tauri/gen/android/app/src/main/res"), { recursive: true });

  const square = join(stage, "square.svg");
  writeFileSync(square, svg.replace('rx="10"', 'rx="0"'));
  render(master, stage, "--png", "1024", "--png", "512", "--png", "192");
  copyFileSync(join(stage, "1024x1024.png"), resolve(root, "src-tauri/icons/source.png"));
  const web = resolve(root, "apps/web/public");
  for (const size of [192, 512]) {
    copyFileSync(join(stage, size + "x" + size + ".png"), join(web, "icon-" + size + ".png"));
  }
  render(square, stage, "--png", "180", "--png", "512");
  copyFileSync(join(stage, "180x180.png"), join(web, "apple-touch-icon.png"));
  copyFileSync(join(stage, "512x512.png"), join(web, "maskable-512.png"));
} finally {
  rmSync(stage, { force: true, recursive: true });
}
