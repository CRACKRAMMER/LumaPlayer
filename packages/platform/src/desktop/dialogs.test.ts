/**
 * What the desktop `DialogContract` has to get right, in this order of
 * importance:
 *
 *  1. **Cancelling is `[]`, `undefined` and `false`, never a throw.** The
 *     contract defines cancellation at the top and Rust returns `Ok(None)` for
 *     it, so a `try`/`catch` on this side could only ever swallow a real
 *     failure. Every dialog gets a case, because "the user pressed Escape" and
 *     "the user's answer did not arrive" must not look the same.
 *  2. **Every option the caller gave reaches Rust.** `title`, `multiple` and
 *     each filter are all fields the caller can set, and an option that is
 *     accepted and silently dropped is a contract that lies — § 107's
 *     "placeholder masquerading as done", one layer down. The three assertions
 *     here exist because all three were once dropped.
 *  3. **A picked file becomes a `FilePathSource` with `origin: "picker"`**, so
 *     history and resume keys distinguish it from a drop (§ 三十七) and from a
 *     file association (§ 四十八).
 *
 * ## What is not exercised, and what is therefore not asserted
 *
 * Nothing here opens a native dialog. The pickers run in Rust — `blocking_pick_file`
 * and its siblings — and there is no way to answer one from a jsdom process, so
 * the boundary under test is the `Bridge` seam: what this adapter asks for and
 * what it makes of the answer. The other half — that `add_filter`, `set_title`
 * and the `blocking_pick_file`/`blocking_pick_files` branch do what they say —
 * is asserted by construction in `commands/library.rs`'s own tests, which can
 * check the argument records without a display.
 *
 * The one thing no test in this repository covers is that a real GTK/AppKit/Win32
 * dialog appears at all. That is a manual check, it needs a display, and it is
 * recorded as NOT VERIFIED in `docs/KNOWN_LIMITATIONS.md` rather than implied by a green
 * suite.
 */

import { describe, expect, it } from "vitest";
import { DesktopDialogAdapter } from "./dialogs";
import { FakeShell } from "./testing/bridge";
import type { PlatformOs } from "../contracts/system";
import { MAX_SUBTITLE_BYTES } from "../security/limits";
import { MAX_PLAYLIST_BYTES } from "@luma/media-core";

/** One `OpenedMedia` as Rust sends it. */
function opened(name: string, path = `/mnt/films/${name}`, size = 1024) {
  return { id: `file:${name}`, path, name, size };
}

/**
 * A dialogs adapter over a scripted shell.
 *
 * `shell.bridge()` is the *real* `Bridge`, so a refusal in the script arrives
 * here as the `MediaError` an app would catch — not as the raw wire object a
 * fake that skipped the translation would produce.
 */
function dialogsOn(shell: FakeShell, os: PlatformOs = "linux"): DesktopDialogAdapter {
  return new DesktopDialogAdapter({
    bridge: shell.bridge(),
    mediaExtensions: ["mkv", "mp4", "mp3", "flac"],
    os,
  });
}

describe("openFiles", () => {
  it("maps a picked file to a source with origin `picker`", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", [
      opened("Holiday.mkv", "/mnt/films/Holiday.mkv", 4_000_000_000),
    ]);

    const picked = await dialogsOn(shell).openFiles();

    expect(picked).toHaveLength(1);
    expect(picked[0]?.name).toBe("Holiday.mkv");
    expect(picked[0]?.size).toBe(4_000_000_000);
    expect(picked[0]?.source).toMatchObject({
      kind: "file",
      scheme: "file",
      path: "/mnt/films/Holiday.mkv",
      origin: "picker",
      displayName: "Holiday.mkv",
    });
  });

  it("is an empty list when the user cancelled", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);
    await expect(dialogsOn(shell).openFiles()).resolves.toEqual([]);
  });

  it("sends the caller's filters as separate, normalised filters", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    await dialogsOn(shell).openFiles({
      filters: [
        { description: "Video files", extensions: [".MKV", "mp4"] },
        { description: "Audio files", extensions: ["MP3", "mp3"] },
      ],
    });

    // Separate entries, not one merged list: the native dialog offers a chooser
    // and this is what that chooser is built from. Normalised here and again in
    // Rust — `canonical_extensions` — because the renderer is input.
    expect(shell.lastRequest("pick_and_open_files")["filters"]).toEqual([
      { description: "Video files", extensions: ["mkv", "mp4"] },
      { description: "Audio files", extensions: ["mp3"] },
    ]);
  });

  it("falls back to the media list when the caller gave no filters", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    await dialogsOn(shell).openFiles();

    expect(shell.lastRequest("pick_and_open_files")["filters"]).toEqual([
      { description: "Media", extensions: ["mkv", "mp4", "mp3", "flac"] },
    ]);
  });

  it("falls back rather than opening a picker that matches nothing", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    // Every extension normalised away — a caller bug. Rust would drop each
    // filter and open an unfiltered dialog showing every file on the disk,
    // which is not what "open media" asked for.
    await dialogsOn(shell).openFiles({ filters: [{ extensions: [".", ""] }] });

    expect(shell.lastRequest("pick_and_open_files")["filters"]).toEqual([
      { description: "Media", extensions: ["mkv", "mp4", "mp3", "flac"] },
    ]);
  });

  it("leaves a nameless filter nameless, for Rust to label", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    await dialogsOn(shell).openFiles({ filters: [{ extensions: ["mkv"] }] });

    // `""` rather than a label invented here. Rust substitutes "Files"; a second
    // fallback on this side is how the two drift apart.
    expect(shell.lastRequest("pick_and_open_files")["filters"]).toEqual([
      { description: "", extensions: ["mkv"] },
    ]);
  });

  it("resolves `multiple` here, from the contract's default", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    // The contract says `false`, and the desktop's Rust default is `true` (what
    // the command did before the field existed). Resolving it here is what keeps
    // the two from disagreeing invisibly.
    await dialogsOn(shell).openFiles();
    expect(shell.lastRequest("pick_and_open_files")["multiple"]).toBe(false);

    await dialogsOn(shell).openFiles({ multiple: true });
    expect(shell.lastRequest("pick_and_open_files")["multiple"]).toBe(true);
  });

  it("sends a title when asked for one, and omits the key when not", async () => {
    const shell = new FakeShell().answersWith("pick_and_open_files", []);

    await dialogsOn(shell).openFiles({ title: "Add something to the queue" });
    expect(shell.lastRequest("pick_and_open_files")["title"]).toBe(
      "Add something to the queue",
    );

    await dialogsOn(shell).openFiles();
    expect("title" in shell.lastRequest("pick_and_open_files")).toBe(false);
  });
});

describe("the text dialogs", () => {
  it("reads a subtitle under the subtitle limit", async () => {
    const shell = new FakeShell().answersWith("pick_and_read_text", {
      name: "Holiday.srt",
      text: "1\n00:00:01,000 --> 00:00:02,000\nHello\n",
    });

    const picked = await dialogsOn(shell).openSubtitle();

    expect(picked?.name).toBe("Holiday.srt");
    expect(picked?.text).toContain("Hello");
    expect(shell.lastRequest("pick_and_read_text")).toMatchObject({
      description: "Subtitle files",
      title: "Open a subtitle",
      maxBytes: MAX_SUBTITLE_BYTES,
    });
  });

  it("reads a playlist under the playlist limit", async () => {
    const shell = new FakeShell().answersWith("pick_and_read_text", {
      name: "Road trip.m3u",
      text: "#EXTM3U\n#EXTINF:213,Artist - Title\n/mnt/music/a.flac\n",
    });

    await dialogsOn(shell).openPlaylist();

    expect(shell.lastRequest("pick_and_read_text")).toMatchObject({
      description: "Playlist files",
      maxBytes: MAX_PLAYLIST_BYTES,
    });
    // The two limits are different numbers, and sending the subtitle one for a
    // playlist would be a real bug that a shared helper makes easy.
    expect(MAX_SUBTITLE_BYTES).not.toBe(MAX_PLAYLIST_BYTES);
  });

  it("offers the playlist extensions the parser accepts", async () => {
    const shell = new FakeShell().answersWith("pick_and_read_text", null);

    await dialogsOn(shell).openPlaylist();

    const extensions = shell.lastRequest("pick_and_read_text")["extensions"];
    expect(extensions).toContain("m3u");
    expect(extensions).toContain("m3u8");
  });

  it("is `undefined` when the user cancelled", async () => {
    const shell = new FakeShell().answersWith("pick_and_read_text", null);

    await expect(dialogsOn(shell).openSubtitle()).resolves.toBeUndefined();
    await expect(dialogsOn(shell).openPlaylist()).resolves.toBeUndefined();
  });

  it("reports an oversized file without claiming a kind it does not have", async () => {
    const shell = new FakeShell().refuses("pick_and_read_text", {
      kind: "oversize",
      message: "That file is larger than the 16777216 byte limit for this kind of file.",
    });

    // `oversize` has no counterpart in media-core's taxonomy, so the kind reads
    // `unknown` and the *rule* survives in `details.refusal`. The fallback kind
    // passed to `bridge.call` is `subtitle-parse` and is deliberately not used
    // here: it applies only to `tool`, where Rust genuinely cannot say which
    // program failed. The message is asserted because Rust wrote it to be shown,
    // and it names the limit rather than the path.
    await expect(dialogsOn(shell).openSubtitle()).rejects.toMatchObject({
      kind: "unknown",
      details: { refusal: "oversize" },
      message: "That file is larger than the 16777216 byte limit for this kind of file.",
    });
  });
});

describe("pickDirectory", () => {
  it("reports whether the folder distinguishes case, from the OS", async () => {
    const granted = { path: "/mnt/films", name: "films" };

    const windowsShell = new FakeShell().answersWith("pick_and_grant_folder", granted);
    await expect(dialogsOn(windowsShell, "windows").pickDirectory()).resolves.toEqual({
      root: "/mnt/films",
      name: "films",
      caseInsensitive: true,
    });

    const macShell = new FakeShell().answersWith("pick_and_grant_folder", granted);
    await expect(dialogsOn(macShell, "macos").pickDirectory()).resolves.toMatchObject({
      caseInsensitive: true,
    });

    // The guess, and the one with a known miss: a case-insensitive filesystem
    // mounted on Linux. See `caseInsensitiveFor`.
    const linuxShell = new FakeShell().answersWith("pick_and_grant_folder", granted);
    await expect(dialogsOn(linuxShell, "linux").pickDirectory()).resolves.toMatchObject({
      caseInsensitive: false,
    });
  });

  it("sends a title when asked for one, and an empty request otherwise", async () => {
    const shell = new FakeShell().answersWith("pick_and_grant_folder", null);

    await dialogsOn(shell).pickDirectory({ title: "Add a folder to the library" });
    expect(shell.lastRequest("pick_and_grant_folder")).toEqual({
      title: "Add a folder to the library",
    });

    // `{}` and not `undefined`: the command's argument struct is a required
    // parameter, so the key has to be present even when it carries no fields.
    await dialogsOn(shell).pickDirectory();
    expect(shell.lastRequest("pick_and_grant_folder")).toEqual({});
  });

  it("is `undefined` when the user cancelled", async () => {
    const shell = new FakeShell().answersWith("pick_and_grant_folder", null);
    await expect(dialogsOn(shell).pickDirectory()).resolves.toBeUndefined();
  });
});

describe("saveText", () => {
  it("takes the extension from the suggested name", async () => {
    const shell = new FakeShell().answersWith("save_text", true);

    await expect(
      dialogsOn(shell).saveText({ suggestedName: "Holiday.m3u", text: "#EXTM3U\n" }),
    ).resolves.toBe(true);
    expect(shell.lastRequest("save_text")).toMatchObject({
      suggestedName: "Holiday.m3u",
      extension: "m3u",
    });
  });

  it("falls back to the MIME type when the name has no extension", async () => {
    const shell = new FakeShell().answersWith("save_text", true);

    await dialogsOn(shell).saveText({
      suggestedName: "Holiday",
      text: "#EXTM3U\n",
      mimeType: "application/vnd.apple.mpegurl",
    });

    expect(shell.lastRequest("save_text")["extension"]).toBe("m3u8");
  });

  it("sends no extension at all rather than inventing one", async () => {
    const shell = new FakeShell().answersWith("save_text", false);

    await dialogsOn(shell).saveText({ suggestedName: "Notes", text: "hello" });

    // Rust appends nothing for an empty extension, and the user names the file
    // themselves. A `txt` invented here would be a name they did not choose.
    expect(shell.lastRequest("save_text")["extension"]).toBe("");
    await expect(
      dialogsOn(new FakeShell().answersWith("save_text", false)).saveText({
        suggestedName: "Notes",
        text: "hello",
      }),
    ).resolves.toBe(false);
  });
});

describe("confirm", () => {
  it("carries every field the caller can set", async () => {
    const shell = new FakeShell().answersWith("confirm", true);

    await dialogsOn(shell).confirm({
      title: "Delete this playlist?",
      message: "The queue will be emptied. This cannot be undone.",
      confirmLabel: "Delete",
      destructive: true,
    });

    expect(shell.lastRequest("confirm")).toEqual({
      title: "Delete this playlist?",
      message: "The queue will be emptied. This cannot be undone.",
      confirmLabel: "Delete",
      destructive: true,
    });
  });

  it("defaults `destructive` rather than sending nothing", async () => {
    const shell = new FakeShell().answersWith("confirm", false);

    await dialogsOn(shell).confirm({ title: "Discard?", message: "The change is lost." });

    // An explicit `false` rather than an absent key: the Rust side styles the
    // affirmative button from this flag, and "absent" and "not destructive"
    // being different values is a distinction with no meaning.
    expect(shell.lastRequest("confirm")).toEqual({
      title: "Discard?",
      message: "The change is lost.",
      destructive: false,
    });
    expect("confirmLabel" in shell.lastRequest("confirm")).toBe(false);
  });
});
