#!/usr/bin/env node
/**
 * Compile the design system's stylesheet with the real Tailwind compiler.
 *
 * Nothing else can check the thing that actually matters here: whether Tailwind
 * *accepts* what the stylesheet says. A stylesheet can name every token correctly
 * and still produce no utilities at all, and no TypeScript test would notice —
 * Tailwind does not warn about a class it never generated, so an unbridged token
 * renders as an unstyled element and looks like a component bug.
 *
 * So this runs the compiler. It builds a probe document containing one utility
 * per bridged token, compiles the real `styles.css` against it, and asserts the
 * utilities came out the other side pointing at the right custom property.
 *
 * Three failure modes are worth the whole script:
 *
 *  - **A missing utility.** The bridge stopped registering something — usually a
 *    token renamed in the schema and not in the stylesheet.
 *  - **A self-referential variable.** `@theme inline` (without `reference`)
 *    emits `--color-x: var(--color-x)` into a `@layer theme` block. It happens
 *    to lose the cascade to the unlayered `:root` in tokens.css, so the page
 *    looks *correct* while the declaration is a cycle — until the tokens move
 *    into a layer and every colour in the product silently becomes invalid at
 *    computed-value time. The check below is the only thing standing between
 *    that one-word regression and a very confusing afternoon.
 *  - **The design system going unscanned.** Deleting `@source "./"` from
 *    `styles.css` takes a compiled app from ~31 kB of stylesheet to ~9 kB, with
 *    every class a Luma component uses missing from it — and a successful build,
 *    because a missing utility is not an error. The page loads, and every button
 *    is unstyled. See the check near the bottom.
 *
 * ## Why the probe needs its own entry stylesheet
 *
 * Tailwind v4 has no `--content` flag; passing one is silently ignored. It finds
 * classes by scanning the directory tree of the CSS file it was given, filtered
 * by `.gitignore`. Pointed straight at `packages/ui/src/styles.css`, it scans
 * *that* directory — so the first version of this script "passed" against
 * utilities it had harvested from the class names quoted in comments and test
 * literals, and reported 55 tokens as unbridged that were bridged perfectly.
 *
 * The probe therefore writes a two-line entry stylesheet that imports the real
 * one and adds an explicit `@source` pointing at the probe document. That is
 * also the shape an app uses, so this exercises the same resolution an app gets.
 *
 * Run with `pnpm styles:check`; it is part of `pnpm verify`.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const stylesheetPath = join(root, "packages/ui/src/styles.css");
const tokensPath = join(root, "packages/tokens/src/tokens.css");
const tailwindBin = join(root, "node_modules/.bin/tailwindcss");

/**
 * The tokens the bridge is supposed to register.
 *
 * Read from the generated stylesheet rather than the TypeScript schema, because
 * this script is plain Node and the schema is TypeScript — and because the
 * stylesheet is what Tailwind actually reads. The regex is deliberately narrow:
 * it wants the custom properties *declared* in tokens.css, which is exactly the
 * set a utility can point at.
 */
function bridgedTokens() {
  const css = readFileSync(tokensPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const names = new Set();
  for (const [, name] of css.matchAll(/(--(?:color|radius)-[a-z0-9-]+)\s*:/g)) names.add(name);
  return [...names].sort();
}

/** The Tailwind utilities a token of this name should produce. */
function utilitiesFor(token) {
  if (token.startsWith("--radius-")) return [`rounded-${token.slice("--radius-".length)}`];
  const name = token.slice("--color-".length);
  return [`bg-${name}`, `text-${name}`, `border-${name}`];
}

const tokens = bridgedTokens();
if (tokens.length === 0) {
  console.error("styles:check — parsed no tokens out of packages/tokens/src/tokens.css");
  process.exit(1);
}

const expected = tokens.map((token) => ({ token, utilities: utilitiesFor(token) }));

const workDir = mkdtempSync(join(tmpdir(), "luma-styles-"));
const probePath = join(workDir, "probe.html");
const entryPath = join(workDir, "entry.css");
const outPath = join(workDir, "out.css");

writeFileSync(
  probePath,
  `<div class="${expected.flatMap((entry) => entry.utilities).join(" ")}"></div>\n`,
);
writeFileSync(
  entryPath,
  // `@import` takes a path relative to the importing file, which is why the
  // import is computed rather than hard-coded to `packages/ui/src/styles.css`.
  `@import ${JSON.stringify(relative(workDir, stylesheetPath))};\n@source "./probe.html";\n`,
);

try {
  execFileSync(tailwindBin, ["-i", entryPath, "-o", outPath], {
    // The probe directory, not the repository root — and that is load-bearing.
    //
    // Tailwind's automatic source detection starts from the working directory, so
    // a compile run from the repository root quietly scans every package,
    // including the design system, and finds all of its class names on its own.
    // That hides the failure this check exists for: an app compiles with its own
    // working directory, and `node_modules` — through which every workspace
    // package is reached — is ignored, so the design system is invisible to it.
    // Running from the probe directory puts the compiler in an app's position.
    cwd: workDir,
    stdio: ["ignore", "ignore", "pipe"],
  });
} catch (error) {
  console.error("styles:check — Tailwind failed to compile packages/ui/src/styles.css");
  console.error(error.stderr?.toString() ?? String(error));
  process.exit(1);
}

const compiled = readFileSync(outPath, "utf8");
const source = readFileSync(stylesheetPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const problems = [];

// Each expected utility must exist and must point at its own token.
for (const { token, utilities } of expected) {
  for (const utility of utilities) {
    const rule = new RegExp(`\\.${utility}\\s*\\{[^}]*var\\(${token}\\)`);
    if (!rule.test(compiled)) problems.push(`${utility} → expected a rule using var(${token})`);
  }
}

// The cycle. `--color-x: var(--color-x)` compiles fine and is always wrong.
// Note this catches *any* self-reference, including one an app writes by hand.
for (const [, name, value] of compiled.matchAll(
  /(--(?:color|radius)-[a-z0-9-]+)\s*:\s*var\((--[a-z0-9-]+)\)/g,
)) {
  if (name === value) problems.push(`${name} is declared as var(${name}) — a cycle`);
}

// The bridge's own spelling. A cycle-free result is the evidence that
// `reference` is doing its job; this asserts the intent, so that a future edit
// which reaches the same output by a different route has to say so here.
if (!source.includes("@theme reference inline")) {
  problems.push("the bridge is not `@theme reference inline` — see the file's header");
}

// Tailwind and the tokens are each imported exactly once. A second
// `@import "tailwindcss"` duplicates every preflight rule in the output.
if (source.match(/@import\s+"tailwindcss"/g)?.length !== 1) {
  problems.push('expected exactly one @import "tailwindcss"');
}
if (source.match(/@import\s+"@luma\/tokens\/css"/g)?.length !== 1) {
  problems.push('expected exactly one @import "@luma/tokens/css"');
}

// And the tokens themselves have to have survived the import, or every utility
// above resolves to nothing at runtime — which the utility check cannot see,
// because the rule would still be exactly the shape it is looking for.
if (!/--color-background:\s*#[0-9a-f]{3,8}/i.test(compiled)) {
  problems.push("tokens.css did not reach the output — @import may not have resolved");
}

// The design system has to have been scanned for its own class names.
//
// This probe's entry stylesheet lives in a temporary directory, so Tailwind's
// automatic detection — which starts from the CSS file it was given, and ignores
// `node_modules`, through which every workspace package is reached — sees the
// temp directory and nothing else. Every class a Luma component uses arrives
// only because `styles.css` declares `@source "./"` for its own tree.
//
// `transition-colors` is not one of the probe's utilities and appears in
// `components/button/button.tsx`, so its presence in this output can only have
// come from scanning that file. Measured cost of losing it: an app's stylesheet
// drops from ~31 kB to ~9 kB, silently, and every Luma component renders bare.
//
// Two probes and not one, because they fail for different reasons.
// `pointer-events-auto` appears in exactly one file,
// `components/feedback/toast.tsx`, which is two directories down. It is what
// proves the scan *recurses*: a `@source` narrowed to a single level would still
// find Button and lose every component below it. Both classes were checked to be
// absent from the probe's own stylesheet, so neither can be satisfied by
// accident.
const COMPONENT_CLASSES = [
  { className: "transition-colors", where: "components/button/button.tsx" },
  { className: "pointer-events-auto", where: "components/feedback/toast.tsx (nested)" },
];

for (const { className, where } of COMPONENT_CLASSES) {
  // The trailing character class is `[,{]` — a rule either ends the selector
  // list (`,`) or opens a block (`{`). Not `[,{]}`: that would demand an empty
  // rule, which no compiled stylesheet contains, so the check would fail on
  // every healthy tree and be turned off within a week.
  if (!new RegExp(`\\.${className}\\s*[,{]`).test(compiled)) {
    problems.push(
      `${className} is used by ${where} but was not compiled — is \`@source "./"\` ` +
        `still in packages/ui/src/styles.css, and still recursive?`,
    );
  }
}

if (problems.length > 0) {
  console.error(`styles:check — ${problems.length} problem(s):\n`);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  console.error(
    `\nSee the header of this script, then packages/ui/src/styles.css.` +
      `\nThe probe and its compiler output are in ${workDir}.`,
  );
  process.exit(1);
}

const utilityCount = expected.reduce((sum, entry) => sum + entry.utilities.length, 0);
console.log(
  `styles:check ✓ ${utilityCount} token utilities across ${tokens.length} tokens, ` +
    `${COMPONENT_CLASSES.length} component probes, compiled by tailwindcss ${readVersion(compiled)}`,
);

/**
 * The compiler's version, so a green run says which compiler agreed.
 *
 * Taken from the banner the compiler writes into its own output — the only
 * source that cannot disagree with what actually ran. Reading it off disk was
 * tried first and does not work here: `tailwindcss` itself is not resolvable
 * from the workspace root, because pnpm hoists only the `@tailwindcss/cli`
 * binary, and the check cheerfully reported "(version unknown)".
 */
function readVersion(output) {
  return /\btailwindcss v(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? "(version unknown)";
}
