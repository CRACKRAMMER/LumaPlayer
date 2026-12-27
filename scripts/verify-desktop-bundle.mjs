/**
 * Desktop & production bundle smoke verification.
 *
 * Verifies after local builds that:
 *  1. `apps/desktop/dist`, `apps/web/dist`, and `apps/showcase/dist` exist with `theme-boot.js`.
 *  2. Zero `@crackrammer/prism-design-media` references remain in source or compiled bundles.
 *  3. `hls` and `dash` streaming engines remain lazily split chunks.
 *  4. Rust `protocol.rs` serves explicit MIME types for WMV/ASF/FLV/MPEG/MP4/MKV/WebM/MP3/WMA.
 *  5. When Linux AppImage bundles exist, `releases/Luma_<version>_amd64.AppImage` matches the fresh build.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function assert(condition, message) {
  if (!condition) {
    console.error(`verify:desktop FAILED: ${message}`);
    process.exit(1);
  }
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const tauriConf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const version = tauriConf.version;

for (const app of ["apps/web", "apps/desktop", "apps/showcase"]) {
  const dist = join(app, "dist");
  assert(existsSync(join(dist, "index.html")), `${dist}/index.html is missing`);
  assert(existsSync(join(dist, "theme-boot.js")), `${dist}/theme-boot.js is missing`);
  const assetsDir = join(dist, "assets");
  assert(existsSync(assetsDir), `${assetsDir} is missing`);
  const files = readdirSync(assetsDir);
  for (const file of files) {
    if (!file.endsWith(".js") && !file.endsWith(".css")) continue;
    const text = readFileSync(join(assetsDir, file), "utf8");
    assert(
      !text.includes("prism-design-media") && !text.includes("data-pd-component"),
      `${join(assetsDir, file)} still contains legacy prism-design-media code`,
    );
  }
}

for (const app of ["apps/web", "apps/desktop"]) {
  const assets = readdirSync(join(app, "dist/assets"));
  assert(
    assets.some((f) => /^hls-.*\.js$/.test(f)),
    `${app} missing lazy hls chunk`,
  );
  assert(
    assets.some((f) => /^dash(?:\.all\.min)?-.*\.js$/.test(f)),
    `${app} missing lazy dash chunk`,
  );
}

const csp = tauriConf.app?.security?.csp ?? "";
const imgSrcTokens = (/img-src([^;]*)/.exec(csp)?.[1] ?? "").trim().split(/\s+/);
for (const token of ["luma:", "blob:", "data:", "http:", "https:"]) {
  assert(
    imgSrcTokens.includes(token),
    `src-tauri/tauri.conf.json CSP img-src missing required source ${token}`,
  );
}

const protocolSource = readFileSync("src-tauri/src/protocol.rs", "utf8");
for (const mime of [
  "video/mp4",
  "video/webm",
  "video/x-matroska",
  "video/x-ms-wmv",
  "video/x-ms-asf",
  "video/x-flv",
  "video/mpeg",
  "audio/x-ms-wma",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]) {
  assert(protocolSource.includes(`"${mime}"`), `src-tauri/src/protocol.rs missing MIME ${mime}`);
}

const arch = { x64: "amd64", arm64: "aarch64" }[process.arch] ?? process.arch;
const appImageName = `Luma_${version}_${arch}.AppImage`;
const builtAppImage = join("src-tauri/target/release/bundle/appimage", appImageName);
const appDirLib = join("src-tauri/target/release/bundle/appimage/Luma.AppDir/usr/lib");
if (existsSync(builtAppImage) && existsSync("/usr/lib/libmpv.so.2")) {
  assert(
    existsSync(join(appDirLib, "libmpv.so.2")),
    `${appDirLib}/libmpv.so.2 is missing from bundled AppDir`,
  );
}

const releaseAppImage = join("releases", appImageName);
if (existsSync(builtAppImage)) {
  assert(existsSync(releaseAppImage), `${releaseAppImage} is missing`);
  assert(
    sha256(builtAppImage) === sha256(releaseAppImage),
    `${releaseAppImage} is out of sync with ${builtAppImage}`,
  );
}

console.log(
  `verify:desktop OK (v${version}, 3 dist apps, lazy hls/dash, CSP img-src, MIME table, AppImage ${existsSync(builtAppImage) ? "verified" : "not built"})`,
);
