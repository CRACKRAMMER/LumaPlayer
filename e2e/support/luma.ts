/**
 * Shared plumbing for the end-to-end suite.
 *
 * ## Why the fixtures are read in Node and pushed into the page
 *
 * A drop is the only way to get real bytes into the web build without a native
 * file picker — `showDirectoryPicker` and `<input type="file">` cannot be driven
 * by Playwright, and `setInputFiles` would bypass the drop path entirely, which
 * is the path under test. So the file is read here, base64'd across the bridge,
 * and rebuilt as a real `File` inside the page, where a real `DataTransfer`
 * carries it to a real `drop` event.
 *
 * ## Why `DataTransfer` and not a hand-made object
 *
 * The platform adapter takes a *structural* view of the transfer — it is
 * deliberately not typed as the DOM `DataTransfer` so it can be tested in jsdom.
 * That makes it tempting to construct a look-alike in `page.evaluate` and skip
 * the browser's own type. Doing so would test the adapter against a shape only
 * this file believes in; a genuine `DataTransfer` is the thing the browser
 * actually hands a listener, and it is available in Chromium.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";

const HERE = dirname(fileURLToPath(import.meta.url));

/** `fixtures/generated`, as `scripts/generate-fixtures.mjs` writes it. */
export const FIXTURES = join(HERE, "..", "..", "fixtures", "generated");

/** As much of `manifest.json` as the tests read. */
export interface FixtureManifest {
  readonly media: readonly { readonly name: string; readonly path: string; readonly seconds: number }[];
  readonly subtitles: readonly {
    readonly name: string;
    readonly path: string;
    readonly present: readonly string[];
    readonly absent: readonly string[];
  }[];
  readonly playlist: { readonly name: string; readonly path: string };
  readonly notMedia: { readonly name: string; readonly path: string };
}

export async function readManifest(): Promise<FixtureManifest> {
  const text = await readFile(join(FIXTURES, "manifest.json"), "utf8");
  return JSON.parse(text) as FixtureManifest;
}

/** A fixture on its way into the page. */
export interface WireFile {
  readonly name: string;
  readonly mime: string;
  readonly base64: string;
}

/**
 * MIME types, guessed from the extension.
 *
 * Only `type` on the `File` — the platform classifies from the *bytes* and the
 * extension, and a browser reports a `File`'s type as `""` when it cannot tell.
 * The map matters for one thing only: a file whose type is empty is what a real
 * drag out of a file manager produces, and pretending otherwise would be
 * testing a tidier world than the one the app runs in.
 */
const MIME: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  vtt: "text/vtt",
  srt: "application/x-subrip",
  ass: "text/x-ssa",
  m3u: "audio/x-mpegurl",
  txt: "text/plain",
};

function mimeOf(name: string): string {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return MIME[extension] ?? "";
}

async function wire(path: string, name: string): Promise<WireFile> {
  const bytes = await readFile(join(FIXTURES, path));
  return { name, mime: mimeOf(name), base64: bytes.toString("base64") };
}

/** Read a fixture and hand back something that can cross into the page. */
export async function fixture(path: string, name?: string): Promise<WireFile> {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return wire(path, name ?? base);
}

/**
 * Dispatch a real `drop` on the window with the given files.
 *
 * On the window, not on an element, because that is where the web adapter binds
 * when no drop target was configured — the same place the browser delivers a
 * drop that lands outside the player. Dispatching on `body` would still reach it
 * by bubbling, but only by accident, and the accident would stop holding the day
 * someone calls `stopPropagation` on the way up.
 */
export async function dropFiles(page: Page, files: readonly WireFile[]): Promise<void> {
  await page.evaluate((incoming: readonly WireFile[]) => {
    const transfer = new DataTransfer();

    for (const entry of incoming) {
      const binary = atob(entry.base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      transfer.items.add(new File([bytes], entry.name, { type: entry.mime }));
    }

    window.dispatchEvent(
      new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }),
    );
  }, files);
}

/**
 * Collect everything the page logs, so a test can assert on the noise.
 *
 * Returns the live array rather than a copy: assertions are made after the
 * interaction that would have produced an error, and a snapshot taken at
 * subscribe time would always be empty.
 */
export function watchConsole(page: Page): string[] {
  const messages: string[] = [];

  page.on("console", (message) => {
    // Warnings are not collected. The production build emits none of React's,
    // and a rule that failed on "Download the React DevTools" would be a rule
    // about the toolchain rather than about Luma.
    if (message.type() === "error") messages.push(message.text());
  });
  page.on("pageerror", (error) => {
    messages.push(`${error.name}: ${error.message}`);
  });

  return messages;
}

/** The player's media element, once one exists. */
export function mediaElement(page: Page): ReturnType<Page["locator"]> {
  return page.locator('[data-slot="player-surface"] video');
}

/**
 * How far into the media the element is, in seconds.
 *
 * Read through `evaluate` and not from a locator's text, because there is no
 * text: the transport's clock is drawn elsewhere and is formatted. The element's
 * own `currentTime` is the browser's answer rather than the app's.
 */
export async function currentTime(page: Page): Promise<number> {
  return mediaElement(page).evaluate((node) => (node as HTMLVideoElement).currentTime);
}

/** The media element's reported duration. `NaN` until metadata has arrived. */
export async function duration(page: Page): Promise<number> {
  return mediaElement(page).evaluate((node) => (node as HTMLVideoElement).duration);
}
