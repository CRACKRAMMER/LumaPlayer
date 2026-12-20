/**
 * The Tauri entry point for desktop and Android.
 *
 * The same application as the web build — `@luma/web`'s `App`, its screens, its
 * session — over a platform backend. Desktop uses the native adapter; Android
 * uses the File/Blob adapter because its document picker returns content URIs.
 * The native desktop choices are:
 *
 *  1. `createDesktopPlatformAdapter()` in place of the web one. It reaches Tauri
 *     for dialogs, storage, drag-and-drop and the shell's own diagnostics.
 *  2. `createLocalSourceResolver()`, which answers the one question the browser
 *     cannot: *what URL is this local file?* The shell registers the path and
 *     hands back an opaque id, and the resolver turns it into `luma://media/<id>`
 *     — a URL whose only meaning is "the file the shell already vetted". A
 *     `file:` path never reaches the element, which is what keeps the WebView
 *     from being pointed at arbitrary parts of the disk (§ 66).
 *
 * ## Why the adapter is built before the mount and not inside it
 *
 * It is asynchronous — the database opens, the bridge is probed for what this
 * build of the shell supports — and the app cannot render a library screen
 * before it exists. Awaiting here means the first paint is the real one, rather
 * than a spinner over a session that is not there yet.
 *
 * ## What is not here
 *
 * No try/catch around the adapter. If the shell cannot start, there is no app:
 * a caught error would leave a blank window with a message in a console nobody
 * opens, and the platform's own failure surface is a dialog the shell shows.
 */

import { createDesktopPlatformAdapter, createLocalSourceResolver } from "@luma/platform/desktop";
import { createWebPlatformAdapter } from "@luma/platform/web";
import { createSession, mount } from "@luma/web";

import "./styles.css";

async function main(): Promise<void> {
  // Android's document picker returns content URIs, not filesystem paths. The
  // desktop registry is path based, so use the File/Blob adapter until a native
  // Android document bridge can own those URI permissions and media streams.
  // This still runs inside Tauri, with the same playback UI and controller.
  if (/android/i.test(navigator.userAgent)) {
    mount(createSession({ platform: createWebPlatformAdapter() }));
    return;
  }

  const platform = await createDesktopPlatformAdapter();

  mount(
    createSession({
      platform,
      resolveLocalSource: createLocalSourceResolver(),
    }),
  );
}

void main();
