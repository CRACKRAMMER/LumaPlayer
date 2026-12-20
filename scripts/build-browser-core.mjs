// Local verification archive. Keep platform SDKs and optional streaming engines out.
import { build } from "vite";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";
const outDir = resolve("dist/player-browser");
const packages = ["player-core", "media-core", "shared"].map((name) => {
  const { version, license } = JSON.parse(
    readFileSync("packages/" + name + "/package.json", "utf8"),
  );
  return { name: "@luma/" + name, version, license };
});
const run = (bin, args) => execFileSync(bin, args, { encoding: "utf8" }).trim();
await build({
  configFile: false,
  build: {
    outDir,
    emptyOutDir: true,
    lib: {
      entry: "packages/player-core/src/browser.ts",
      formats: ["es"],
      fileName: () => "index.js",
    },
  },
});
run("tsc", [
  "-p",
  "packages/player-core",
  "--emitDeclarationOnly",
  "--declaration",
  "--declarationMap",
  "false",
  "--composite",
  "false",
  "--noEmit",
  "false",
  "--rootDir",
  "packages/player-core/src",
  "--outDir",
  "dist/browser-types",
]);
copyFileSync("dist/browser-types/browser.d.ts", outDir + "/index.d.ts");
if (/\bimport\b/.test(readFileSync(outDir + "/index.d.ts", "utf8")))
  throw Error("Unexpected declaration dependency");
writeFileSync(
  outDir + "/package.json",
  JSON.stringify(
    {
      name: "@luma/player-browser",
      private: true,
      version: packages[0].version,
      license: packages[0].license,
      type: "module",
      main: "./index.js",
      types: "./index.d.ts",
      sideEffects: false,
    },
    null,
    2,
  ),
);
writeFileSync(
  outDir + "/sources.json",
  JSON.stringify(
    {
      commit: run("git", ["rev-parse", "HEAD"]),
      modified: !!run("git", ["status", "--porcelain", "--", "packages"]),
      packages,
    },
    null,
    2,
  ),
);
console.log(
  run("npm", ["pack", outDir, "--ignore-scripts", "--pack-destination", "dist", "--silent"]),
);
