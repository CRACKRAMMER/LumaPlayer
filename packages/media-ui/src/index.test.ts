/**
 * The barrel against the modules it claims to re-export.
 *
 * `package.json` points `main`, `types` and `exports["."]` at `src/index.ts`.
 * Until this file existed, `src/index.ts` did not exist — every sibling package
 * had one and this one had been forgotten, so `import { PlayerRoot } from
 * "@luma/media-ui"` resolved to nothing while the subpaths worked, and nothing
 * anywhere failed. A declared entry point that is absent is exactly the kind of
 * gap a green test suite cannot see.
 *
 * So the assertion is not "the barrel loads". It is the one that keeps being
 * needed as the package grows: **every value a module exports is reachable from
 * the barrel**, computed rather than listed, so a module that gains an export
 * and a barrel that forgets it fail here instead of at a consumer's import.
 *
 * ## What this checks, and what it cannot
 *
 * Values only. A `verbatimModuleSyntax` `export type` leaves no runtime trace, so
 * the type surface is checked by `tsc` and by nothing here — a missing type
 * re-export would be a compile error in a consumer, which is a slower and later
 * failure than this file's, and it is the one real gap in the check.
 *
 * `src/testing/` is on the exclusion list on purpose: it is a supported entry
 * point as `@luma/media-ui/testing`, and it is absent from the barrel because a
 * barrel that re-exported `FakeEngine` would put a test double in the production
 * module graph of every consumer. `index.ts` itself is excluded for being the
 * subject.
 */

import { describe, expect, it } from "vitest";
import * as barrel from "./index";

/**
 * Modules whose exports are deliberately not in the barrel.
 *
 * Empty, and meant to stay that way: an entry here is a decision that a module's
 * public surface is not the package's, which is worth having to write down and
 * to read. `testing/` is excluded by pattern rather than listed here, because
 * the reason is the directory's whole purpose rather than one module's.
 */
const PRIVATE_MODULES: readonly string[] = [];

/**
 * Every module in the package, as Vite sees them.
 *
 * The negation is load-bearing rather than tidy: `eager: true` *imports* each
 * match, and a `.test.tsx` registers its `describe`/`it` at import time — so
 * globbing them collected every test in the package into this file. That is not
 * a hypothetical: it ran 311 tests here before the pattern was narrowed, and the
 * duplication would have grown with the package.
 *
 * `glob` is Vite's and not the language's, so its signature is declared rather
 * than pulled in: adding `vite/client` to this package's `types` would put a
 * bundler's globals in scope for every consumer's compiler, which a media
 * component library has no business doing. The declaration is legal here and
 * harmless because this file is a test — nothing imports it, so it is never part
 * of a consumer's program, and the augmentation reaches only this package's own
 * typecheck.
 *
 * It has to be a declaration rather than a cast: Vite replaces
 * `import.meta.glob` *lexically* during the transform, so binding it to another
 * name first fails with "Make sure to reference it by the full name".
 */
declare global {
  interface ImportMeta {
    glob(
      pattern: readonly string[],
      options: { readonly eager: true },
    ): Record<string, Record<string, unknown>>;
  }
}

const modules = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], {
  eager: true,
});

describe("the barrel", () => {
  it("is reachable as the package's declared entry point", async () => {
    // By package name, not by relative path: the subpaths resolving is not the
    // question — `exports["."]` is, and that is what was broken.
    const entry = await import("@luma/media-ui");

    expect(entry.PlayerRoot).toBeTypeOf("function");
    expect(entry.MediaTimeline).toBeTypeOf("function");
    expect(entry.SubtitleOverlay).toBeTypeOf("function");
  });

  it("keeps the test double on its own subpath, and out of the barrel", async () => {
    const engine = await import("@luma/media-ui/testing");

    expect(engine.FakeEngine).toBeTypeOf("function");
    // The other half of the doc's claim: the barrel is not a way around the
    // subpath. A `FakeEngine` reachable from `@luma/media-ui` would land in the
    // production bundle of every consumer that imports anything at all.
    expect("FakeEngine" in barrel).toBe(false);
    // And the React harness, which needs a devDependency to render, is on
    // neither path.
    expect("createTestPlayer" in barrel).toBe(false);
    expect("createTestPlayer" in engine).toBe(false);
  });

  it("re-exports every value its modules export", () => {
    const missing: string[] = [];

    for (const [path, module] of Object.entries(modules)) {
      if (path === "./index.ts" || path.startsWith("./testing/")) continue;
      if (PRIVATE_MODULES.includes(path)) continue;

      for (const [name, value] of Object.entries(module)) {
        if (name === "default") continue;
        // `undefined` as a value is a real export of a real name, so the check
        // is on the barrel's key set rather than on its values.
        if (!(name in barrel)) missing.push(`${name} (from ${path})`);
        else expect(barrel[name as keyof typeof barrel], name).toBe(value);
      }
    }

    expect(missing).toEqual([]);
  });

  it("exports nothing undefined, which would be a name that resolves to nothing", () => {
    for (const [name, value] of Object.entries(barrel)) {
      expect(value, `${name} is exported as undefined`).not.toBeUndefined();
    }
  });

  it("has no default export, so no consumer can import the package as a value", () => {
    expect("default" in barrel).toBe(false);
  });
});
