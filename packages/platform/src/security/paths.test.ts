/**
 * The path guards (§ 66 "Path traversal").
 *
 * Two of them, with two different jobs: `joinLibraryLocation` refuses a directory
 * entry that is not a single component (the walk's guard, where a handle
 * implementation this package does not own reports the names), and
 * `assertRevealablePath` refuses anything but an absolute scheme-less path (the
 * guard for a string on its way to a shell).
 *
 * Both are tested by asserting the refusal, and the traversal one is tested with
 * the *location it would have produced* — `join("/library", "..", "secrets")`
 * spells out the escape, and it is the reason the check exists rather than a
 * comment about it.
 */

import { describe, expect, it } from "vitest";
import { isSecurityRefusal, type SecurityRefusal } from "./refusal";
import {
  assertRevealablePath,
  isAbsoluteFilesystemPath,
  isSinglePathSegment,
  joinLibraryLocation,
} from "./paths";

function refusalFrom(run: () => unknown): SecurityRefusal {
  try {
    run();
  } catch (error) {
    if (!isSecurityRefusal(error)) throw error;
    return error;
  }
  throw new Error("The test expected a refusal, and the guard allowed the value through.");
}

describe("isSinglePathSegment", () => {
  it("accepts a real name, and nothing that behaves like more than one", () => {
    expect(isSinglePathSegment("a.mkv")).toBe(true);
    expect(isSinglePathSegment("Season 1")).toBe(true);
    expect(isSinglePathSegment("Anime [1080p]")).toBe(true);

    expect(isSinglePathSegment("")).toBe(false);
    expect(isSinglePathSegment(".")).toBe(false);
    // The traversal itself: a directory entry reported with this name would
    // climb out of the root the user granted.
    expect(isSinglePathSegment("..")).toBe(false);
    expect(isSinglePathSegment("a/b")).toBe(false);
    expect(isSinglePathSegment("a\\b")).toBe(false);
    // An embedded NUL truncates a path inside the OS's own API, so the string
    // Luma checked and the string the filesystem opens are different files.
    expect(isSinglePathSegment("a\u0000b")).toBe(false);
    // Windows strips these, so `"a.mkv "` would open `a.mkv` — a different file
    // than the one named.
    expect(isSinglePathSegment(" a.mkv")).toBe(false);
    expect(isSinglePathSegment("a.mkv ")).toBe(false);
  });
});

describe("joinLibraryLocation", () => {
  it("joins components onto a root", () => {
    expect(joinLibraryLocation("/library", "Season 1", "Episode 2.mkv")).toBe(
      "/library/Season 1/Episode 2.mkv",
    );
    // Trailing separators on the root are collapsed rather than doubled.
    expect(joinLibraryLocation("/library/", "a.mkv")).toBe("/library/a.mkv");
    expect(joinLibraryLocation("/library", "a.mkv")).toBe("/library/a.mkv");
  });

  it("refuses a traversal, naming it as one", () => {
    const refusal = refusalFrom(() => joinLibraryLocation("/library", "..", "secrets"));
    expect(refusal.reason).toBe("traversal");
    // What the unguarded join is: every location under it inherits the escape,
    // and a location becomes an item's *identity* — so the damage is a library
    // row pointing outside the folder it claims to belong to.
    expect(["/library", "..", "secrets"].join("/")).toBe("/library/../secrets");
    // The refusal carries the redacted name, never the raw one (§ 88).
    expect(refusal.redacted).not.toContain("..");
  });

  it("refuses a separator smuggled into a segment, and an empty root", () => {
    expect(refusalFrom(() => joinLibraryLocation("/library", "a/b")).reason).toBe("traversal");
    expect(refusalFrom(() => joinLibraryLocation("", "a.mkv")).reason).toBe("malformed");
    expect(refusalFrom(() => joinLibraryLocation("/", "a.mkv")).reason).toBe("malformed");
  });
});

describe("isAbsoluteFilesystemPath", () => {
  it("accepts the rooted shapes and refuses everything with a scheme", () => {
    expect(isAbsoluteFilesystemPath("/home/ana/a.mkv")).toBe(true);
    expect(isAbsoluteFilesystemPath("\\\\server\\share\\a.mkv")).toBe(true);
    expect(isAbsoluteFilesystemPath("C:\\videos\\a.mkv")).toBe(true);
    expect(isAbsoluteFilesystemPath("c:/videos/a.mkv")).toBe(true);

    // A `file:` URL is not a path: callers that hold one run it through
    // `canonicalFilePath` first, which owns the `file:///C:/x` spelling.
    expect(isAbsoluteFilesystemPath("file:///home/ana/a.mkv")).toBe(false);
    expect(isAbsoluteFilesystemPath("https://example.com/a.mkv")).toBe(false);
    expect(isAbsoluteFilesystemPath("videos/a.mkv")).toBe(false);
    expect(isAbsoluteFilesystemPath("")).toBe(false);
  });
});

describe("assertRevealablePath", () => {
  it("accepts an absolute path and returns it, so the caller passes on what was checked", () => {
    expect(assertRevealablePath("/home/ana/a.mkv")).toBe("/home/ana/a.mkv");
    expect(assertRevealablePath("  /home/ana/a.mkv  ")).toBe("/home/ana/a.mkv");
  });

  it("refuses a URL, which is how 'reveal in folder' would become 'open an attacker's page'", () => {
    const refusal = refusalFrom(() => assertRevealablePath("https://example.com/x"));
    expect(refusal.reason).toBe("scheme");

    // A `file:` URL takes the same branch, and deliberately: it is not a path
    // until `canonicalFilePath` has made it one, and the caller that has not done
    // that is the caller this guard is for.
    expect(refusalFrom(() => assertRevealablePath("file:///home/ana/a.mkv")).reason).toBe("scheme");
    expect(refusalFrom(() => assertRevealablePath("javascript:alert(1)")).reason).toBe("scheme");
  });

  it("refuses a relative path, because it would resolve against the process's directory", () => {
    // `open -R a.mkv` reveals whatever `a.mkv` happens to mean to the shell that
    // runs it — which is not a thing the user chose.
    expect(refusalFrom(() => assertRevealablePath("a.mkv")).reason).toBe("relative");
    expect(refusalFrom(() => assertRevealablePath("./a.mkv")).reason).toBe("relative");
    expect(refusalFrom(() => assertRevealablePath("")).reason).toBe("malformed");
    expect(refusalFrom(() => assertRevealablePath("   ")).reason).toBe("malformed");
  });

  it("redacts what it refused, so a refusal cannot be the leak", () => {
    // § 88: a refusal about a local path is exactly the record that gets pasted
    // into a bug report, so the offending value is replaced with `redactPath`'s
    // digest-plus-extension form and the raw string is dropped.
    const refusal = refusalFrom(() => assertRevealablePath("Private/holiday.mp4"));
    expect(refusal.redacted).not.toContain("holiday");
    expect(refusal.message).not.toContain("holiday");
    expect(refusal.redacted?.endsWith(".mp4")).toBe(true);
  });
});
