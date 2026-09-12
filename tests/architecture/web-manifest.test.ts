/**
 * The web manifest has to agree with the app it describes.
 *
 * A manifest is JSON in `public/`: nothing imports it, nothing typechecks it,
 * and a browser reads it only when someone installs the app — which is to say
 * never during development. It is the ideal place for a claim to sit and quietly
 * become false, and it shipped that way once: `manifest.webmanifest` was linked
 * from `index.html` before it existed, and the set of icons it was supposed to
 * name were never generated.
 *
 * ## What is asserted, and why each one is not paranoia
 *
 *  - **The colours are the page colour.** `background_color` is what the OS
 *    paints behind the splash and `theme_color` is the title bar of the
 *    installed window. Both are `--color-background`, and the value is retyped
 *    here because JSON cannot hold a `var()`. Retyping a token is exactly the
 *    drift `@luma/tokens` exists to prevent, so the copy is checked.
 *  - **Every icon resolves.** A manifest that names a file nobody generated
 *    installs an app with a blank icon, and the install prompt is the *only*
 *    place it shows.
 *  - **Every icon is named by something.** The reverse direction, which is the
 *    one that actually rots: the icon script writes five files, three go in the
 *    manifest, and the fourth is referenced from HTML instead — so a new target
 *    added to the script and wired into neither is a file that ships and is
 *    never seen.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { TOKENS, tokenValue } from "@luma/tokens";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const PUBLIC_DIR = "apps/web/public";
const MANIFEST = `${PUBLIC_DIR}/manifest.webmanifest`;
const INDEX_HTML = "apps/web/index.html";

function read(relative: string): string {
  return readFileSync(path.join(repoRoot, relative), "utf8");
}

interface ManifestIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: string;
  readonly purpose?: string;
}

interface Manifest {
  readonly name: string;
  readonly start_url: string;
  readonly scope: string;
  readonly display: string;
  readonly background_color: string;
  readonly theme_color: string;
  readonly icons: readonly ManifestIcon[];
}

const manifest = JSON.parse(read(MANIFEST)) as Manifest;
const html = read(INDEX_HTML);

/** A manifest icon's `/icon-192.png` as the path it has on disk. */
function onDisk(src: string): string {
  return src.startsWith("/") ? `${PUBLIC_DIR}${src}` : `${PUBLIC_DIR}/${src}`;
}

describe("the web app manifest", () => {
  it("paints the page colour the tokens define", () => {
    const page = tokenValue(TOKENS["--color-background"], "dark");

    // Dark rather than light, because a manifest has no theme: it is one value
    // for an OS that has not asked yet, and a light splash flashing before a
    // dark player is the worse of the two mistakes.
    expect(manifest.background_color).toBe(page);
    expect(manifest.theme_color).toBe(page);
  });

  it.each(manifest.icons.map((icon) => [icon.src, icon] as const))(
    "names %s, which exists",
    (src, icon) => {
      expect(() => read(onDisk(src))).not.toThrow();

      // The declared size and the file's own must agree: a manifest that says
      // 512x512 about a 192px file installs a blurry icon and reports nothing.
      const png = readFileSync(path.join(repoRoot, onDisk(src)));
      expect(png.readUInt32BE(16)).toBe(Number(icon.sizes.split("x")[0]));
      expect(png.readUInt32BE(20)).toBe(Number(icon.sizes.split("x")[1]));
    },
  );

  it("offers a maskable icon, not only square ones", () => {
    // Android crops to its own shape; without a maskable icon it crops a square
    // one and takes the corners off the plate.
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  });

  it("declares a 192 and a 512, which is what an install prompt asks for", () => {
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
  });

  it("is linked from the page that is installed", () => {
    expect(html).toContain(`rel="manifest" href="/manifest.webmanifest"`);
  });

  it("leaves no icon in public/ that nothing names", () => {
    const named = new Set(manifest.icons.map((icon) => onDisk(icon.src)));
    const elsewhere = ["/apple-touch-icon.png"].map(onDisk);

    const orphans = readdirSync(path.join(repoRoot, PUBLIC_DIR))
      .filter((entry) => entry.endsWith(".png"))
      .map((entry) => `${PUBLIC_DIR}/${entry}`)
      .filter((entry) => !named.has(entry) && !elsewhere.includes(entry));

    expect(orphans).toEqual([]);
  });

  it("links the Apple touch icon, which iOS reads instead of the manifest", () => {
    // iOS ignores `icons` entirely and looks for this exact filename at the
    // root. Generating the file and not linking it is a silent no-op, which is
    // how it was shipped the first time.
    expect(html).toContain(`rel="apple-touch-icon" href="/apple-touch-icon.png"`);
  });
});
