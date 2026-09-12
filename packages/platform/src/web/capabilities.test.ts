/**
 * The web capability record (§ 一百零八).
 *
 * Two kinds of assertion, and the second is the one worth keeping:
 *
 *  - **Detection.** Each field is answered from the injected environment, so the
 *    tests hand in an object with the one property under test and nothing else.
 *    That is also what makes the "a value that is not a function is not a
 *    capability" case assertable at all — `showDirectoryPicker: "yes"` is what a
 *    polyfill-that-never-loaded looks like.
 *  - **The `false`s.** Every field that is honestly `false` on the web is a
 *    control a screen hides. A field that quietly flipped to `true` would show a
 *    "Show in folder" button that throws, so each one is pinned with the reason
 *    it is false rather than left to a reader to verify.
 */

import { describe, expect, it } from "vitest";
import { WEB_MEDIA_TOOLS, detectCapabilities } from "./capabilities";

/** The interesting subset of a full-featured browser global. */
function fullEnvironment(): Record<string, unknown> {
  return {
    indexedDB: {},
    Notification: class {},
    showDirectoryPicker: () => Promise.resolve({}),
    showSaveFilePicker: () => Promise.resolve({}),
    navigator: { storage: {}, mediaSession: {} },
  };
}

describe("detectCapabilities", () => {
  it("reports what a full-featured browser offers", () => {
    expect(detectCapabilities(fullEnvironment())).toMatchObject({
      directoryScanning: true,
      persistentStorage: true,
      notifications: true,
      mediaControls: true,
      probeEngine: "browser",
    });
  });

  it("reports every capability as absent for an empty environment", () => {
    // A WebView with a reduced global object, or a test. Nothing throws, and
    // nothing is optimistically `true`.
    expect(detectCapabilities({})).toEqual({
      directoryScanning: false,
      persistentStorage: false,
      nativeDialogs: false,
      revealInFolder: false,
      notifications: false,
      mediaControls: false,
      alwaysOnTop: false,
      launchArguments: false,
      singleInstance: false,
      proxiedNetwork: false,
      probeEngine: "browser",
    });
  });

  it("does not read a non-function as a File System Access entry point", () => {
    // The failure this catches: a polyfill that assigned a promise or a flag, or
    // a page that defined the name itself. Calling it would throw inside a scan.
    expect(detectCapabilities({ showDirectoryPicker: "yes" }).directoryScanning).toBe(false);
    expect(detectCapabilities({ showDirectoryPicker: null }).directoryScanning).toBe(false);
    expect(detectCapabilities({ showDirectoryPicker: () => undefined }).directoryScanning).toBe(true);
  });

  it("treats a null IndexedDB as absent, because a null is not a database", () => {
    expect(detectCapabilities({ indexedDB: null }).persistentStorage).toBe(false);
    expect(detectCapabilities({ indexedDB: undefined }).persistentStorage).toBe(false);
  });

  it("answers the navigator questions through the injected navigator", () => {
    expect(detectCapabilities({ navigator: {} }).mediaControls).toBe(false);
    expect(detectCapabilities({ navigator: { mediaSession: null } }).mediaControls).toBe(false);
    expect(detectCapabilities({ navigator: { mediaSession: {} } }).mediaControls).toBe(true);
  });

  it("says a browser does not proxy its own network", () => {
    // Load-bearing for § 67: with no proxy, the URL guards in `security/url.ts`
    // are the only thing between a user-supplied URL and the network, and the
    // desktop implementation — which *does* proxy, and therefore does have SSRF
    // to consider — is the one that reports `true` here.
    expect(detectCapabilities(fullEnvironment()).proxiedNetwork).toBe(false);
  });

  it("has no media tools at all, which is what cannot be run here", () => {
    // § 六十四, and the web half of "no arbitrary shell execution": a browser has
    // no process to spawn, so the tool list is empty and no code path in this
    // backend can build a command line. A non-empty list here would be a
    // capability the desktop has and the web must not pretend to.
    expect(WEB_MEDIA_TOOLS).toEqual([]);
  });

  it("reads the global object when no environment is given, and does not throw", () => {
    // jsdom has an `indexedDB` (via `fake-indexeddb`) and no directory picker, so
    // this asserts the shapes that must survive a real global object rather than
    // a particular set of values — the point is that the default argument is the
    // runtime and not a stub.
    const detected = detectCapabilities();
    expect(detected.directoryScanning).toBe(false);
    expect(typeof detected.persistentStorage).toBe("boolean");
    expect(detected.probeEngine).toBe("browser");
  });
});
