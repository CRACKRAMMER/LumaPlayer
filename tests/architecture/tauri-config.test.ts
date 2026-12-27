/**
 * The three places the desktop build names itself, kept in step.
 *
 * `src-tauri/tauri.conf.json` is the shell's description of the frontend: where
 * the dev server is, where the built files go, and which commands build them.
 * Every one of those is a string that the frontend cannot check at runtime and
 * cannot adapt to — and every one of them fails the same way, which is a Tauri
 * window showing a blank page while the frontend is perfectly healthy somewhere
 * else. Nothing in either build logs a word about it.
 *
 * So this file reads both sides and asserts they agree. It is the same kind of
 * guard as `boundaries.test.ts` — not a test of behaviour, but a test of two
 * files that have no other mechanism to stay in agreement.
 *
 * ## Why it also reads the CSP
 *
 * A `luma://media/<id>` URL is how the desktop plays a local file, and the
 * capability to load one comes from the CSP's `media-src`. A policy without the
 * scheme produces the same blank window as a wrong port, and the connection
 * between "the protocol handler exists" and "the CSP allows its scheme" is not
 * visible from either file alone.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

interface TauriConfig {
  readonly bundle: { readonly icon: readonly string[] };
  readonly build: {
    readonly devUrl?: string;
    readonly frontendDist?: string;
    readonly beforeDevCommand?: string;
    readonly beforeBuildCommand?: string;
  };
  readonly app: {
    readonly security: { readonly csp: string | null };
    readonly windows: readonly { readonly title?: string }[];
  };
}

function readJson<T>(relative: string): T {
  return JSON.parse(readFileSync(path.join(repoRoot, relative), "utf8")) as T;
}

const config = readJson<TauriConfig>("src-tauri/tauri.conf.json");

/** The port a Vite config serves on, read as text rather than imported. */
function vitePort(relative: string): string {
  const source = readFileSync(path.join(repoRoot, relative), "utf8");
  const port = /port:\s*(\d+)/.exec(source)?.[1];
  if (port === undefined) throw new Error(`${relative} declares no server port`);
  return port;
}

describe("the Tauri configuration", () => {
  it("keeps Android user data out of backups and limits shared files to camera captures", () => {
    const nativeRoot = path.join(repoRoot, "src-tauri/gen/android/app/src/main");
    const manifest = readFileSync(path.join(nativeRoot, "AndroidManifest.xml"), "utf8");
    const paths = readFileSync(path.join(nativeRoot, "res/xml/file_paths.xml"), "utf8");
    expect(manifest).toContain('android:allowBackup="false"');
    expect(paths).toContain('path="Pictures/"');
    expect(paths).not.toMatch(/<(?:root-path|external-path|cache-path)\b/);
    expect(paths).not.toMatch(/path="(?:\.|\/|)"/);
  });

  it("serves the desktop WebView on a different port from the showcase", () => {
    expect(vitePort("apps/desktop/vite.config.ts")).not.toBe(
      vitePort("apps/showcase/vite.config.ts"),
    );
  });

  it("ships the same ICO in the Windows app, installer and uninstaller", () => {
    const { bundle } = readJson<{
      bundle: { windows: { nsis: { installerIcon: string; uninstallerIcon: string } } };
    }>("src-tauri/tauri.windows.conf.json");
    const { installerIcon, uninstallerIcon } = bundle.windows.nsis;
    expect(config.bundle.icon).toContain(installerIcon);
    expect(uninstallerIcon).toBe(installerIcon);
    expect(installerIcon).toBe("icons/icon.ico");
    const ico = readFileSync(path.join(repoRoot, "src-tauri", installerIcon));
    expect(ico.readUInt32LE(0)).toBe(0x00010000);
    expect(ico.readUInt16LE(4)).toBeGreaterThan(1);
  });

  it("points devUrl at the port the desktop dev server actually uses", () => {
    // Vite's default is to take the next free port, so a mismatch here is not
    // hypothetical: it is what happens the second time `pnpm dev` runs.
    expect(config.build.devUrl).toBe(`http://localhost:${vitePort("apps/desktop/vite.config.ts")}`);
  });

  it("pins that port, so Vite cannot quietly move off it", () => {
    // `strictPort` is the other half of the assertion above. Without it the port
    // in the config is a *preference*, and a busy port turns a correct-looking
    // pair of files into a blank window.
    const source = readFileSync(path.join(repoRoot, "apps/desktop/vite.config.ts"), "utf8");
    expect(source).toMatch(/strictPort:\s*true/);
  });

  it("loads the frontend the desktop app builds, not the web app's", () => {
    // `apps/web/dist` would also be a working Vite build — of an app with no
    // Tauri bridge in it. The failure is subtle: it renders, and every command
    // fails.
    expect(config.build.frontendDist).toBe("../apps/desktop/dist");
  });

  it("builds the frontend through pnpm, and through the right filter", () => {
    for (const command of [config.build.beforeDevCommand, config.build.beforeBuildCommand]) {
      expect(command).toContain("pnpm");
      expect(command).toContain("@luma/desktop");
    }
  });

  it("allows the media scheme its own handler serves", () => {
    // Both halves of one feature: `protocol.rs` registers `luma:` and this
    // policy is what lets an element load it. A CSP without it is a black
    // rectangle with no error anywhere.
    const csp = config.app.security.csp;
    expect(csp).toBeTypeOf("string");
    if (csp === null) throw new Error("unreachable");

    // scheme-source syntax, so the check is on the scheme and not on a host.
    const mediaSrc = /media-src([^;]*)/.exec(csp)?.[1] ?? "";
    expect(mediaSrc.trim().split(/\s+/)).toEqual(
      expect.arrayContaining(["luma:", "https:", "http:", "blob:"]),
    );

    // Native raster image viewing loads local files through the loopback media
    // server (`http://127.0.0.1:<port>/media/...`) as well as `luma:` and blobs.
    const imgSrc = /img-src([^;]*)/.exec(csp)?.[1] ?? "";
    expect(imgSrc.trim().split(/\s+/)).toEqual(
      expect.arrayContaining(["luma:", "https:", "http:", "blob:", "data:"]),
    );
  });

  it("keeps the desktop window maximized and Android sized by its host", () => {
    expect(config.app.windows[0]).toMatchObject({ maximized: true });
    const mobile = readJson<TauriConfig>("src-tauri/tauri.android.conf.json");
    expect(mobile.app.windows[0]).toMatchObject({ maximized: false, dragDropEnabled: false });
  });

  it("keeps remote media separate from executable code and native file access", () => {
    expect(config.app).toMatchObject({
      withGlobalTauri: false,
      security: { assetProtocol: { enable: false } },
    });
    const directives = (config.app.security.csp ?? "").split(";").map((d) => d.trim());
    expect(directives).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ]),
    );
  });

  it("keeps Android cleartext traffic and debugging limited to development builds", () => {
    const build = readFileSync(
      path.join(repoRoot, "src-tauri/gen/android/app/build.gradle.kts"),
      "utf8",
    );
    const manifest = readFileSync(
      path.join(repoRoot, "src-tauri/gen/android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain('android:usesCleartextTraffic="${usesCleartextTraffic}"');
    expect(build).toContain('manifestPlaceholders["usesCleartextTraffic"] = "false"');
    const release = build.split('getByName("release")')[1];
    expect(release).toBeDefined();
    expect(release).not.toMatch(/is(?:Jni)?Debuggable\s*=\s*true|usesCleartextTraffic.*"true"/);
    expect(release).toContain("isMinifyEnabled = true");
  });

  it("has a window to render into", () => {
    expect(config.app.windows.length).toBeGreaterThan(0);
    expect(config.app.windows[0]?.title).toBe("Luma");
  });
});
