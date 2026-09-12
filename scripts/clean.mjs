#!/usr/bin/env node
/**
 * Remove build + test artefacts produced by the workspace.
 * Kept dependency-free so it works before `pnpm install`.
 */
import { rm, readdir, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const ROOT_TARGETS = [
  "coverage",
  "playwright-report",
  "test-results",
  "blob-report",
  ".vitest",
  "src-tauri/target",
];

const PKG_TARGETS = ["dist", "build", "coverage", "node_modules/.cache"];

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function remove(rel) {
  const abs = join(ROOT, rel);
  if (!(await exists(abs))) return false;
  await rm(abs, { recursive: true, force: true });
  return true;
}

let removed = 0;

for (const t of ROOT_TARGETS) {
  if (await remove(t)) {
    console.log(`removed ${t}`);
    removed++;
  }
}

for (const group of ["apps", "packages"]) {
  const groupDir = join(ROOT, group);
  if (!(await exists(groupDir))) continue;
  for (const entry of await readdir(groupDir)) {
    for (const t of PKG_TARGETS) {
      const rel = `${group}/${entry}/${t}`;
      if (await remove(rel)) {
        console.log(`removed ${rel}`);
        removed++;
      }
    }
  }
}

// tsc incremental state
for (const group of ["", "apps", "packages"]) {
  const dir = join(ROOT, group);
  if (!(await exists(dir))) continue;
  for (const entry of await readdir(dir)) {
    const candidate = join(dir, entry);
    if (!(await stat(candidate)).isDirectory()) continue;
    for (const f of await readdir(candidate).catch(() => [])) {
      if (f.endsWith(".tsbuildinfo")) {
        await remove(join(group, entry, f));
        console.log(`removed ${join(group, entry, f)}`);
        removed++;
      }
    }
  }
}

console.log(removed === 0 ? "nothing to clean" : `clean: ${removed} path(s) removed`);
