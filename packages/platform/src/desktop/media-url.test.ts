/**
 * The frontend half of the `luma://` protocol.
 *
 * The other half is `src-tauri/src/protocol.rs`, and these two files are the one
 * pair in the repository that cannot be checked against each other by a
 * compiler: the scheme is a string in both, the id alphabet is a regexp in one
 * and a character loop in the other, and a mismatch produces a player that shows
 * a black rectangle and logs nothing. So the constants here are pinned against
 * the *values* Rust produces rather than against themselves — a real id from
 * `MediaRegistry::mint` (`m`, 8 hex of hash, 8 hex of counter) is the fixture,
 * and the tests below fail if either side drifts.
 *
 * ## What is not exercised
 *
 * That `register_media` accepts `{ request: { path } }`. These tests assert the
 * argument shape the Rust signature implies; nothing here would fail if the
 * command were named differently or the field were spelled `filePath`, because a
 * `FakeShell` answers to whatever it was scripted with. Keeping the two in step
 * is `lib.rs`'s `invoke_handler` list plus `RegisterArgs`, and this comment is
 * the note that says so.
 */

import { filePathSource, fileHandleSource } from "@luma/media-core";
import { describe, expect, it, vi } from "vitest";
import {
  MEDIA_SCHEME,
  createLocalSourceResolver,
  mediaUrl,
  resolveMediaStreamUrl,
} from "./media-url";
import { FakeShell, refuse } from "./testing/bridge";

/** An id as `MediaRegistry::mint` produces one. */
const REAL_ID = "m3f9a1c0d4e5b60700000001";

const PATH = filePathSource("/movies/film.mkv", { origin: "picker" });

function handle(name = "clip.webm"): ReturnType<typeof fileHandleSource> {
  return fileHandleSource(
    { kind: "file", name, getFile: () => Promise.resolve(new File(["x"], name)) },
    { origin: "picker" },
  );
}

describe("mediaUrl", () => {
  it("builds the one URL shape the protocol handler answers", () => {
    expect(MEDIA_SCHEME).toBe("luma");
    expect(mediaUrl(REAL_ID)).toBe(`luma://media/${REAL_ID}`);
  });

  it.each(["http", "https"])("uses the %s WebView2 origin without encoding path separators", scheme => {
    vi.stubGlobal("__TAURI_INTERNALS__", {
      convertFileSrc: (path: string, protocol: string) =>
        `${scheme}://${protocol}.localhost/${encodeURIComponent(path)}`,
    });
    try {
      expect(mediaUrl(REAL_ID)).toBe(`${scheme}://luma.localhost/media/${REAL_ID}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses an id that is not one, loudly", () => {
    // The failure this exists for is a scheme or alphabet changed on one side
    // only. A URL built anyway would be fetched, 404, and surface as a media
    // error against the file the user just opened — the least diagnosable shape
    // this bug can take.
    for (const bad of ["", "film.mkv", "/etc/passwd", "M3F9A1C0", "mZZZ", `m${"a".repeat(64)}`]) {
      expect(() => mediaUrl(bad), bad).toThrow(/media id Luma does not recognise/);
    }
  });

  it("describes a rejected id instead of quoting it back", () => {
    // A shell that returned a path by mistake must not have that path reach a
    // log line: this message is written for a bug report, and § 88 is about what
    // a bug report may contain.
    expect(() => mediaUrl("/home/someone/Movies/film.mkv")).toThrow(/punctuation/);
    expect(() => mediaUrl("/home/someone/Movies/film.mkv")).not.toThrow(/Movies/);
  });

  it("accepts every length the Rust handler accepts, and no more", () => {
    // `protocol.rs::is_well_formed_id` admits `m` plus one to sixty-three hex
    // digits. Being stricter here would refuse an id the shell calls valid, on a
    // file the user can see.
    expect(mediaUrl("ma")).toBe("luma://media/ma");
    expect(mediaUrl(`m${"f".repeat(63)}`)).toBe(`luma://media/m${"f".repeat(63)}`);
    expect(() => mediaUrl(`m${"f".repeat(64)}`)).toThrow();
  });
});

describe("createLocalSourceResolver", () => {
  it("registers the path and answers with the URL for the id it got", async () => {
    const shell = new FakeShell().answersWith("register_media", { id: REAL_ID, path: PATH.path });
    const resolve = createLocalSourceResolver(shell.transport());

    expect(await resolve(PATH)).toBe(`luma://media/${REAL_ID}`);
    // The argument shape `RegisterArgs` implies: the command takes one struct,
    // so the path is nested rather than a bare `path` key.
    expect(shell.lastRequest("register_media")).toEqual({ path: "/movies/film.mkv" });
  });

  it("asks again on every load rather than remembering an id", async () => {
    const shell = new FakeShell().answersWith("register_media", { id: REAL_ID });
    const resolve = createLocalSourceResolver(shell.transport());

    await resolve(PATH);
    await resolve(PATH);
    await resolve(filePathSource("/movies/film.mkv", { origin: "library" }));

    // Three loads, three registrations. `MediaRegistry::clear` runs when
    // playback ends — which is exactly when a queue entry is about to be played
    // again — so a remembered URL can name a registration that is gone, and the
    // user gets an error on a file sitting right there. Asking again returns the
    // same id, because registration is idempotent per canonical path.
    expect(shell.callsTo("register_media")).toHaveLength(3);
  });

  it("declines a handle, which has no path to register", async () => {
    const shell = new FakeShell().answersWith("register_media", { id: REAL_ID });
    const resolve = createLocalSourceResolver(shell.transport());

    // `undefined` is a supported answer, not a failure: the engine then reports
    // its own refusal, which suggests the picker. Inventing a URL here would
    // send the shell a path that does not exist.
    expect(await resolve(handle())).toBeUndefined();
    expect(shell.callsTo("register_media")).toHaveLength(0);
  });

  it("lets the shell's refusal through with its own kind intact", async () => {
    const shell = new FakeShell().refuses("register_media", {
      kind: "scope",
      message: "That file is outside the folders this session was granted access to.",
    });
    const resolve = createLocalSourceResolver(shell.transport());

    // The engine turns this rejection into the `load-failed` error, so the
    // shell's message is what the user reads. A resolver that caught and
    // re-labelled it would replace a fixable "you have not shared that folder"
    // with a generic failure.
    await expect(resolve(PATH)).rejects.toMatchObject({
      kind: "permission",
      message: /outside the folders/,
    });
  });

  it("prefers a validated loopback streamUrl from register_media and rejects invalid ones", async () => {
    const token = "a".repeat(64);
    const validStream = `http://127.0.0.1:43210/media/${REAL_ID}?t=${token}`;
    const shell = new FakeShell().answersWith("register_media", {
      id: REAL_ID,
      path: PATH.path,
      streamUrl: validStream,
    });
    const resolve = createLocalSourceResolver(shell.transport());

    expect(await resolve(PATH)).toBe(validStream);
    expect(resolveMediaStreamUrl(REAL_ID, validStream)).toBe(validStream);
    // Reject non-loopback hosts, mismatched ids, or missing tokens and fall back to luma://.
    expect(resolveMediaStreamUrl(REAL_ID, `http://192.168.1.2:43210/media/${REAL_ID}?t=${token}`)).toBe(
      `luma://media/${REAL_ID}`,
    );
    expect(resolveMediaStreamUrl(REAL_ID, `http://127.0.0.1:43210/media/mdeadbeef?t=${token}`)).toBe(
      `luma://media/${REAL_ID}`,
    );
    expect(resolveMediaStreamUrl(REAL_ID, `http://127.0.0.1:43210/media/${REAL_ID}`)).toBe(
      `luma://media/${REAL_ID}`,
    );
  });

  it("turns a malformed id from the shell into a rejection, not a URL", async () => {
    const shell = new FakeShell().answersWith("register_media", { id: "not-an-id" });
    const resolve = createLocalSourceResolver(shell.transport());

    await expect(resolve(PATH)).rejects.toThrow(/media id Luma does not recognise/);
  });
});
