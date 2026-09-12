/**
 * The URL guards (§ 66, § 67).
 *
 * Every test here asserts a *refusal*, because a guard is only worth its lines
 * when it says no. Where a refusal is the whole point, the test also pins down
 * what the unguarded call would have done — `new URL` strips the control
 * character, `classifyExternalLocation` would have accepted the `file:` URL as a
 * network location — so that a reviewer deleting the guard can see exactly what
 * comes back through the hole.
 *
 * The `javascript:` case is the one that matters most: it is the difference
 * between "Luma opened a link" and "attacker-authored script ran in Luma's own
 * origin", and on the desktop it is a string on its way to a shell.
 */

import { describe, expect, it } from "vitest";
import { schemeOf } from "@luma/media-core";
import { isSecurityRefusal, type SecurityRefusal } from "./refusal";
import {
  NETWORK_SCHEMES,
  assertExternalLink,
  classifyExternalLocation,
  redactedLocation,
} from "./url";

/** The refusal a call throws, so the reason can be asserted rather than the fact. */
function refusalFrom(run: () => unknown): SecurityRefusal {
  try {
    run();
  } catch (error) {
    if (!isSecurityRefusal(error)) throw error;
    return error;
  }
  throw new Error("The test expected a refusal, and the guard allowed the value through.");
}

describe("assertExternalLink", () => {
  it("accepts http and https, and returns the parsed URL the caller should use", () => {
    const https = assertExternalLink("https://example.com/watch?v=1", "The link");
    expect(https.protocol).toBe("https:");
    // The string form is what was validated, so it is what must be passed on.
    expect(https.href).toBe("https://example.com/watch?v=1");

    // Surrounding whitespace is what a copy-paste produces; it is trimmed
    // rather than refused, and the trimmed form is what the URL parses to.
    expect(assertExternalLink("  http://example.com/a.m3u8  ", "The link").href).toBe(
      "http://example.com/a.m3u8",
    );
  });

  it("refuses javascript:, data: and file:, and says which scheme was the problem", () => {
    // The one that would execute: `openExternal("javascript:...")` navigates the
    // app's own window and runs the code in Luma's origin.
    const script = refusalFrom(() => assertExternalLink("javascript:alert(1)", "The link"));
    expect(script.reason).toBe("scheme");
    expect(script.message).toContain("javascript:");

    expect(refusalFrom(() => assertExternalLink("data:text/html,<script>x</script>", "x")).reason).toBe(
      "scheme",
    );
    // A `file:` URL on the desktop is a local file read in a context the app does
    // not control — the "File URL exposure" item § 66 names.
    expect(refusalFrom(() => assertExternalLink("file:///etc/passwd", "x")).reason).toBe("scheme");
    expect(refusalFrom(() => assertExternalLink("ftp://example.com/x", "x")).reason).toBe("scheme");
  });

  it("refuses a scheme whatever its case, because the URL parser lowercases it", () => {
    // `JaVaScRiPt:` is the obfuscation a case-sensitive check misses.
    expect(refusalFrom(() => assertExternalLink("JaVaScRiPt:alert(1)", "x")).reason).toBe("scheme");
    expect(refusalFrom(() => assertExternalLink("JAVASCRIPT:alert(1)", "x")).reason).toBe("scheme");
  });

  it("refuses a control character before parsing, not after", () => {
    const smuggled = "https://example.com/a\nb";
    // What the guard is defending: `new URL` silently *removes* the newline, so
    // a value that was validated and a value that was echoed are two different
    // strings — which is how a second line reaches a log, a header or a shell
    // argument. The parse alone would have accepted this.
    expect(new URL(smuggled).href).toBe("https://example.com/ab");

    const refusal = refusalFrom(() => assertExternalLink(smuggled, "The link"));
    expect(refusal.reason).toBe("malformed");
    expect(refusal.message).toContain("control character");

    expect(refusalFrom(() => assertExternalLink("https://example.com/a\u0000b", "x")).reason).toBe(
      "malformed",
    );
    expect(refusalFrom(() => assertExternalLink("https://example.com/\u001b[31m", "x")).reason).toBe(
      "malformed",
    );
  });

  it("refuses embedded credentials, because they would reach the OS and every proxy", () => {
    const refusal = refusalFrom(() =>
      assertExternalLink("https://ana:hunter2@example.com/private", "The link"),
    );
    expect(refusal.reason).toBe("credentials");
    // § 88: the redacted form is what a caller may log, and the password is not
    // in it. The message is written to be safe on its own, too.
    expect(refusal.redacted).toBe("https://example.com/private");
    expect(refusal.message).not.toContain("hunter2");
  });

  it("refuses a relative link rather than resolving it against the app's own origin", () => {
    // Resolving this would navigate the app's window to a resource the caller
    // never validated.
    expect(refusalFrom(() => assertExternalLink("index.html", "The link")).reason).toBe("relative");
    expect(refusalFrom(() => assertExternalLink("/settings", "x")).reason).toBe("relative");
    // Protocol-relative: a URL by every appearance, and `new URL` refuses it
    // without a base — which is exactly the answer we want.
    expect(refusalFrom(() => assertExternalLink("//example.com/x", "x")).reason).toBe("relative");
  });

  it("refuses an empty link, which is a button that does nothing", () => {
    expect(refusalFrom(() => assertExternalLink("", "The link")).reason).toBe("malformed");
    expect(refusalFrom(() => assertExternalLink("   ", "The link")).reason).toBe("malformed");
  });

  it("names only the two network schemes, in one place", () => {
    expect([...NETWORK_SCHEMES]).toEqual(["http:", "https:"]);
  });
});

describe("classifyExternalLocation", () => {
  it("accepts an absolute http or https URL", () => {
    expect(classifyExternalLocation("https://example.com/stream.m3u8")).toEqual({
      kind: "url",
      location: "https://example.com/stream.m3u8",
    });
  });

  it("accepts a file: URL as a path, never as a URL", () => {
    // This is how a desktop file manager hands a file over, and it is the one
    // place `file:` is allowed through — as a path, which `canonicalFilePath`
    // turns into a location. Nothing may point a network client at one.
    expect(classifyExternalLocation("file:///home/ana/a.mkv")).toEqual({
      kind: "path",
      location: "file:///home/ana/a.mkv",
    });
  });

  it("refuses a location that is neither an absolute path nor a network URL", () => {
    expect(classifyExternalLocation("javascript:alert(1)")).toBeUndefined();
    expect(classifyExternalLocation("data:text/html,x")).toBeUndefined();
    expect(classifyExternalLocation("ftp://example.com/x")).toBeUndefined();
    // Relative: it would resolve against the process's working directory, which
    // is not a thing the user chose.
    expect(classifyExternalLocation("videos/a.mkv")).toBeUndefined();
    expect(classifyExternalLocation("./a.mkv")).toBeUndefined();
    expect(classifyExternalLocation("")).toBeUndefined();
    // The URL guard's other rules reach here too: an argument that embedded
    // credentials is not a URL Luma will open.
    expect(classifyExternalLocation("https://ana:hunter2@example.com/x")).toBeUndefined();
    expect(classifyExternalLocation("https://example.com/a\nb")).toBeUndefined();
  });

  it("accepts the absolute path shapes a desktop hands over", () => {
    expect(classifyExternalLocation("/home/ana/a.mkv")).toEqual({
      kind: "path",
      location: "/home/ana/a.mkv",
    });
    expect(classifyExternalLocation("\\\\server\\share\\a.mkv")).toEqual({
      kind: "path",
      location: "\\\\server\\share\\a.mkv",
    });
    expect(classifyExternalLocation("D:\\videos\\a.mkv")).toEqual({
      kind: "path",
      location: "D:\\videos\\a.mkv",
    });
  });

  it("reads a drive letter as a path, not as a scheme", () => {
    // media-core owns this rule, and the guard inherits it rather than writing a
    // second `split(":")` that would disagree. A naive scheme check reads `C:` as
    // a scheme named "c" and refuses every file on the C drive.
    expect(schemeOf("C:\\videos\\a.mkv")).toBeUndefined();
    expect(schemeOf("c:/videos/a.mkv")).toBeUndefined();
    expect(classifyExternalLocation("C:\\videos\\a.mkv")?.kind).toBe("path");
  });
});

describe("redactedLocation", () => {
  it("uses the path redaction for a path and the URL redaction for a URL", () => {
    // § 88: a local path must not be written down. `redactPath` keeps the
    // extension and a digest and nothing else — not even the folder name.
    const path = redactedLocation("/home/ana/Private/holiday.mp4");
    expect(path).not.toContain("ana");
    expect(path).not.toContain("holiday");
    expect(path.endsWith(".mp4")).toBe(true);

    // A URL keeps its origin and path — that is what makes a report useful — and
    // loses the credentials, the fragment, and the query's *contents*: the `?…`
    // mark says "there was a query", which is the only part a report needs. A
    // signed stream URL's token is the thing that must not be written down.
    const url = redactedLocation("https://ana:pw@example.com/x?token=abc#frag");
    expect(url).not.toContain("pw");
    expect(url).not.toContain("abc");
    expect(url).not.toContain("frag");
    expect(url).toBe("https://example.com/x?%E2%80%A6");
  });
});
