/**
 * What the desktop capability record has to get right.
 *
 * There is only one property worth a test, and it is not about any individual
 * value: **the record must be honest about which `false` is a platform fact and
 * which is work not yet done.** § 81 forbids the two being confused, and the
 * consequences are asymmetric — a `false` for a missing plugin is a UI that
 * correctly hides a setting, while a `false` for a missing implementation is a
 * UI that hides a feature the build is *supposed* to have and never says so.
 *
 * So the assertions below are mostly *documentation with a test attached*: each
 * names the field, and the day one of them flips, the failing test is the note
 * that says what else has to change in the same commit.
 *
 * ## What is not asserted
 *
 * That the shell actually has these plugins compiled in. That is
 * `src-tauri/Cargo.toml` and `capabilities/default.json`, and the shape of the
 * record is checked here against the code that reads it rather than against the
 * Rust that enables it. The `alwaysOnTop` case is the sharpest: the record says
 * `true` and this test cannot tell whether the ACL entry exists.
 */

import { describe, expect, it } from "vitest";
import { desktopCapabilities } from "./capabilities";
import type { PlatformCapabilities } from "../adapter";

const EVERYTHING: PlatformCapabilities = desktopCapabilities({
  probeEngine: "ffprobe",
  persistentStorage: true,
});

describe("desktopCapabilities", () => {
  it("carries every field of the contract", () => {
    // `PlatformCapabilities` is exhaustive by type, so this is a compile-time
    // property with a runtime edge: the list is written out so that a *new*
    // field added to the contract shows up here as a missing assertion rather
    // than as an `undefined` a UI reads as "no".
    expect(Object.keys(EVERYTHING).sort()).toEqual([
      "alwaysOnTop",
      "directoryScanning",
      "launchArguments",
      "mediaControls",
      "nativeDialogs",
      "notifications",
      "persistentStorage",
      "probeEngine",
      "proxiedNetwork",
      "revealInFolder",
      "singleInstance",
    ]);
    for (const [field, value] of Object.entries(EVERYTHING)) {
      expect(value, `${field} must be a boolean or a known engine`).not.toBeUndefined();
    }
  });

  it("reports the two facts it was given, and nothing else varies", () => {
    expect(EVERYTHING.probeEngine).toBe("ffprobe");
    expect(EVERYTHING.persistentStorage).toBe(true);

    // A machine with no ffprobe is a machine where "Convert" would appear and
    // fail, which is the difference this argument exists to carry.
    const bare = desktopCapabilities({ probeEngine: "none", persistentStorage: false });
    expect(bare.probeEngine).toBe("none");
    expect(bare.persistentStorage).toBe(false);
  });

  it("says yes to the five things the shell genuinely does", () => {
    // Each of these is a plugin or a capability in `src-tauri`, not a promise:
    // a native folder picker that grants a root, a storage-adjacent flag, the
    // OS's own dialogs, reveal-in-file-manager, always-on-top, and § 四十八's
    // `luma movie.mkv`.
    expect(EVERYTHING.directoryScanning).toBe(true);
    expect(EVERYTHING.nativeDialogs).toBe(true);
    expect(EVERYTHING.revealInFolder).toBe(true);
    expect(EVERYTHING.alwaysOnTop).toBe(true);
    expect(EVERYTHING.launchArguments).toBe(true);
  });

  it("says no to the three that are work not yet done", () => {
    // These are the ones a reader must not mistake for platform facts. The
    // desktop *could* have all three; this build does not, and the three
    // paragraphs in `capabilities.ts` say which plugin each is waiting for.
    expect(EVERYTHING.notifications).toBe(false);
    expect(EVERYTHING.mediaControls).toBe(false);
    expect(EVERYTHING.singleInstance).toBe(false);
  });

  it("answers `false` for `proxiedNetwork`, and that is a real answer", () => {
    // Not "this is a desktop" — "does the shell fetch URLs on the app's behalf".
    // Remote media is loaded by the WebView directly, and `luma://` serves local
    // files from a registry, so § 67's SSRF question does not land on Rust. The
    // day a localhost proxy exists for a codec the WebView cannot decode, this
    // flips in the same commit — and the test is where that is written down.
    expect(EVERYTHING.proxiedNetwork).toBe(false);
  });

  it("does not vary with anything but its two facts", () => {
    // All eight constants are constants of the *build*. If a future edit makes
    // one of them depend on the environment, it will be a fact about the
    // machine and will have to arrive as an argument like the other two.
    const other = desktopCapabilities({ probeEngine: "browser", persistentStorage: false });
    const differing = Object.keys(EVERYTHING).filter(
      (field) =>
        EVERYTHING[field as keyof PlatformCapabilities] !==
        other[field as keyof PlatformCapabilities],
    );

    expect(differing.sort()).toEqual(["persistentStorage", "probeEngine"]);
  });
});
