/**
 * The architecture guards, tested.
 *
 * `eslint.config.js` enforces the dependency direction from
 * docs/ARCHITECTURE.md, and it is the only automated thing that does. It has
 * already failed silently twice:
 *
 *  1. `typescript-eslint` could not drive the TypeScript 7 native port, so
 *     ESLint parsed no TypeScript at all and every rule was vacuous.
 *  2. A generic "every package's source directory" block listed app imports and
 *     sat *after* the `@luma/ui` and headless-core blocks. Flat config replaces
 *     rather than merges a repeated rule, so the generic list became the only
 *     restriction — and `@luma/ui` importing `@tauri-apps/api/core` linted
 *     clean.
 *
 * Neither produced a single error anywhere in the build. A rule that can only
 * fail by being absent is worth asserting from the outside, which is what this
 * file does: it runs the real config over code that must be rejected, and over
 * code that must be accepted.
 *
 * The files below are linted as text and never written to disk, so a violation
 * here cannot leak into the repository.
 */

import { ESLint } from "eslint";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

let eslint: ESLint;

beforeAll(() => {
  // One instance for the file: constructing it re-reads and re-instantiates the
  // whole config, which is slow enough to matter across a few dozen cases.
  eslint = new ESLint({ cwd: repoRoot });
});

/** The ids of the rules a snippet of code violates at the given path. */
async function rulesViolated(source: string, relativePath: string): Promise<string[]> {
  const results = await eslint.lintText(source, {
    filePath: path.resolve(repoRoot, relativePath),
  });

  return results.flatMap((result) => result.messages.map((message) => message.ruleId ?? ""));
}

/** Assert that an import is refused in a package. */
async function expectRestricted(relativePath: string, specifier: string): Promise<void> {
  const source = `import ${JSON.stringify(specifier)};\nexport const probe = 1;\n`;
  const violated = await rulesViolated(source, relativePath);

  expect(violated, `${relativePath} should not be allowed to import ${specifier}`).toContain(
    "no-restricted-imports",
  );
}

/** Assert that an import is permitted in a package. */
async function expectAllowed(relativePath: string, specifier: string): Promise<void> {
  const source = `import ${JSON.stringify(specifier)};\nexport const probe = 1;\n`;
  const violated = await rulesViolated(source, relativePath);

  expect(violated, `${relativePath} should be allowed to import ${specifier}`).not.toContain(
    "no-restricted-imports",
  );
}

describe("the config parses the files it is pointed at", () => {
  // The first silent failure was a parser that could not read TypeScript, which
  // made every rule vacuous while still reporting success. If this regresses,
  // every assertion below would pass for the wrong reason — so it is asserted
  // first and directly.
  it("parses TypeScript without a syntax error", async () => {
    const results = await eslint.lintText("export const value: number = 1;\n", {
      filePath: path.resolve(repoRoot, "packages/media-core/src/__parse.ts"),
    });

    expect(results[0]?.messages.filter((message) => message.fatal === true)).toEqual([]);
  });

  it("parses TSX without a syntax error", async () => {
    const results = await eslint.lintText(
      "export const View = (props: { label: string }) => <span>{props.label}</span>;\n",
      { filePath: path.resolve(repoRoot, "packages/ui/src/__parse.tsx") },
    );

    expect(results[0]?.messages.filter((message) => message.fatal === true)).toEqual([]);
  });
});

describe("@luma/ui reusability", () => {
  const packagePath = "packages/ui/src/probe.ts";

  it.each([
    "@tauri-apps/api/core",
    "@tauri-apps/plugin-dialog",
    "@luma/media-core",
    "@luma/player-core",
    "@luma/media-ui",
    "@luma/platform",
    "@luma/library-core",
    "@luma/subtitles",
    "@luma/web",
    "@luma/desktop",
    "zustand",
    "hls.js",
    "dashjs",
  ])("refuses %s", async (specifier) => {
    await expectRestricted(packagePath, specifier);
  });

  it.each(["react", "react-dom", "@luma/tokens"])("still allows %s", async (specifier) => {
    await expectAllowed(packagePath, specifier);
  });

  it("applies to .tsx as well as .ts", async () => {
    await expectRestricted("packages/ui/src/probe.tsx", "@luma/media-core");
  });
});

describe("@luma/media-ui platform independence", () => {
  const packagePath = "packages/media-ui/src/probe.ts";

  it.each([
    "@tauri-apps/api/core",
    "@luma/platform",
    "@luma/library-core",
    "react-router-dom",
    "@tanstack/react-router",
    "@luma/web",
  ])("refuses %s", async (specifier) => {
    await expectRestricted(packagePath, specifier);
  });

  it.each(["react", "@luma/ui", "@luma/tokens", "@luma/media-core", "@luma/player-core"])(
    "still allows %s",
    async (specifier) => {
      await expectAllowed(packagePath, specifier);
    },
  );
});

describe("headless core packages", () => {
  // Every package in this list is headless: it runs in Node, in a worker and in
  // tests, and it learns about the platform only through an adapter the app
  // injects. The list is spelled out rather than derived so that adding a
  // package to the headless tier is a deliberate edit here too.
  const headless = ["player-core", "media-core", "subtitles", "library-core"] as const;

  it.each(headless)("%s refuses react", async (name) => {
    await expectRestricted(`packages/${name}/src/probe.ts`, "react");
  });

  it.each(headless)("%s refuses the UI and platform packages", async (name) => {
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/ui");
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/media-ui");
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/platform");
  });

  it.each(headless)("%s refuses the Tauri API and state libraries", async (name) => {
    await expectRestricted(`packages/${name}/src/probe.ts`, "@tauri-apps/api/core");
    await expectRestricted(`packages/${name}/src/probe.ts`, "zustand");
  });

  it.each(headless)("%s still allows its own dependencies", async (name) => {
    await expectAllowed(`packages/${name}/src/probe.ts`, "@luma/shared");
    await expectAllowed(`packages/${name}/src/probe.ts`, "@luma/media-core");
  });

  it("refuses React subpath imports, which a bare-name group would miss", async () => {
    // `react/jsx-runtime` is what the automatic JSX transform emits; blocking
    // only the bare specifier would let a core package JSX its way back in.
    await expectRestricted("packages/media-core/src/probe.ts", "react/jsx-runtime");
  });
});

describe("every package", () => {
  it.each([
    "tokens",
    "shared",
    "media-core",
    "player-core",
    "library-core",
    "subtitles",
    "platform",
    "ui",
    "media-ui",
  ])("%s refuses to import an application", async (name) => {
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/web");
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/desktop");
    await expectRestricted(`packages/${name}/src/probe.ts`, "@luma/showcase");
  });
});
