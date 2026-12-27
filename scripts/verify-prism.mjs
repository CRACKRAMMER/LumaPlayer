// GitHub release v1.1.0, asset prism-design-1.1.0.tar.gz, SHA256SUMS.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url));
const manifest = JSON.parse(read("apps/web/package.json"));
const releasePackages = new Map([
  [
    "@crackrammer/prism-design-media",
    "54f04764084c6a5df1905ba9f117087238c93f1ddb14b46574d75f087efdaf28",
  ],
]);

for (const [name, digest] of releasePackages) {
  const path =
    "vendor/" + name.slice(1).replace("/", "-") + "-1.1.0-" + digest.slice(0, 10) + ".tgz";
  if (manifest.dependencies[name] !== undefined && manifest.dependencies[name] !== "file:../../" + path) {
    throw new Error(name + " must use the pinned GitHub release archive");
  }
  if (createHash("sha256").update(read(path)).digest("hex") !== digest) {
    throw new Error("PrismDesign archive checksum mismatch for " + path);
  }
  console.log(name + " v1.1.0 verified");
}
