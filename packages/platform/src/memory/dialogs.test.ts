/**
 * `MemoryDialogAdapter` — scripted answers, and a record of the asking.
 *
 * The fake's whole value is that the *unscripted* state is the safe one: every
 * dialog answers "the user cancelled" until a test says otherwise, and `confirm`
 * answers `false`. That is asserted first and directly, because a default that
 * flipped would turn "the user dismissed the picker" into "the user deleted the
 * playlist" in every test that never scripted anything.
 *
 * The rest is about `dialogCalls`: a test that wants to know *what* the app asked
 * — which filters, which title, whether multi-select — has nowhere else to look.
 */

import { describe, expect, it } from "vitest";
import { filePathSource } from "@luma/media-core";
import type { PickedDirectory, PickedFile } from "../contracts/dialogs";
import { MemoryDialogAdapter } from "./dialogs";

/**
 * A picked file as the desktop-shaped backend would produce one.
 *
 * Built through `media-core`'s constructor rather than as an object literal: the
 * `id` and `extension` fields are the domain's, and a fixture that made them up
 * would let a test assert a source the rest of Luma could never receive.
 */
function pickedFile(name: string, size = 1024): PickedFile {
  const path = `/home/luma/Videos/${name}`;
  return { source: filePathSource(path, { origin: "picker", size }), name, size };
}

const directory: PickedDirectory = {
  root: "/home/luma/Videos",
  name: "Videos",
  caseInsensitive: false,
};

describe("the unscripted state", () => {
  it("answers 'the user cancelled' to everything", async () => {
    // Not an error and not `undefined` for the list-returning methods: the
    // contract makes cancellation an ordinary outcome, and a fake whose default
    // was a populated picker would make every test that forgot to script one
    // proceed as if files had been chosen.
    const dialogs = new MemoryDialogAdapter();
    await expect(dialogs.openFiles()).resolves.toEqual([]);
    await expect(dialogs.openSubtitle()).resolves.toBeUndefined();
    await expect(dialogs.openPlaylist()).resolves.toBeUndefined();
    await expect(dialogs.pickDirectory()).resolves.toBeUndefined();
    await expect(dialogs.saveText({ suggestedName: "x.m3u", text: "#EXTM3U" })).resolves.toBe(false);
  });

  it("answers 'no' to a confirmation, which is the destructive-prompt default", async () => {
    // Every confirmation in Luma guards something destructive. A fake that
    // approved by default would let a showcase walk through a delete, and a test
    // would be asserting against a UI that auto-confirmed.
    const dialogs = new MemoryDialogAdapter();
    await expect(
      dialogs.confirm({ title: "Delete playlist", message: "This cannot be undone.", destructive: true }),
    ).resolves.toBe(false);
  });
});

describe("scripting", () => {
  it("answers the same way every time until the script changes", async () => {
    // The choice the header states: a *consumed* script makes the second call
    // return "cancelled", which reads in a failure message like a bug in the code
    // under test rather than an exhausted fixture.
    const dialogs = new MemoryDialogAdapter();
    dialogs.script({ files: [pickedFile("Episode 1.mkv")] });
    await expect(dialogs.openFiles()).resolves.toHaveLength(1);
    await expect(dialogs.openFiles()).resolves.toHaveLength(1);

    dialogs.script({ files: [pickedFile("Episode 1.mkv"), pickedFile("Episode 2.mkv")] });
    await expect(dialogs.openFiles()).resolves.toHaveLength(2);
  });

  it("leaves answers it was not told about alone", async () => {
    // `script` is a patch, not a replacement: scripting a confirmation should not
    // silently unscript the picker a test set up earlier.
    const dialogs = new MemoryDialogAdapter();
    dialogs.script({ files: [pickedFile("a.mkv")], confirmed: true });
    dialogs.script({ directory });
    await expect(dialogs.openFiles()).resolves.toHaveLength(1);
    await expect(dialogs.confirm({ title: "t", message: "m" })).resolves.toBe(true);
    await expect(dialogs.pickDirectory()).resolves.toEqual(directory);
  });

  it("returns to the initial state on reset, answers and record both", async () => {
    // Both halves matter: a test that resets between scenarios and finds the old
    // calls still recorded would assert against the wrong scenario's asking.
    const dialogs = new MemoryDialogAdapter();
    dialogs.script({ files: [pickedFile("a.mkv")], confirmed: true, saved: true });
    await dialogs.openFiles({ multiple: true });
    await dialogs.saveText({ suggestedName: "x.m3u", text: "#EXTM3U" });

    dialogs.reset();
    expect(dialogs.dialogCalls).toEqual([]);
    expect(dialogs.savedText).toBeUndefined();
    await expect(dialogs.openFiles()).resolves.toEqual([]);
    await expect(dialogs.confirm({ title: "t", message: "m" })).resolves.toBe(false);
  });
});

describe("the record", () => {
  it("records every call in order, with the options it was given", async () => {
    const dialogs = new MemoryDialogAdapter();
    await dialogs.openFiles({ multiple: true, filters: [{ extensions: [".mkv"] }] });
    await dialogs.openSubtitle();
    await dialogs.openPlaylist();
    await dialogs.pickDirectory({ title: "Choose a library folder" });
    await dialogs.saveText({ suggestedName: "playlist.m3u", text: "#EXTM3U" });

    expect(dialogs.dialogCalls.map((call) => call.method)).toEqual([
      "openFiles",
      "openSubtitle",
      "openPlaylist",
      "pickDirectory",
      "saveText",
    ]);
    expect(dialogs.dialogCalls[0]?.options).toEqual({
      multiple: true,
      filters: [{ extensions: [".mkv"] }],
    });
  });

  it("records the default options when a caller passes none", async () => {
    // `openFiles()` defaults to `{}` rather than `undefined`, so a test asserting
    // on `call.options.multiple` does not have to guard for the absent case and
    // silently pass when the app forgot to ask for multi-select.
    const dialogs = new MemoryDialogAdapter();
    await dialogs.openFiles();
    expect(dialogs.dialogCalls[0]).toEqual({ method: "openFiles", options: {} });
  });

  it("keeps the last text it was asked to write, so an export can be inspected", async () => {
    // The one dialog whose *input* is the interesting part: a playlist export is
    // a string the app built, and `savedText` is how a test reads it without a
    // filesystem.
    const dialogs = new MemoryDialogAdapter();
    dialogs.script({ saved: true });
    await expect(
      dialogs.saveText({ suggestedName: "Mix.m3u", text: "#EXTM3U\n/home/ana/a.mkv\n", mimeType: "audio/x-mpegurl" }),
    ).resolves.toBe(true);
    expect(dialogs.savedText).toBe("#EXTM3U\n/home/ana/a.mkv\n");

    // Overwritten, not accumulated: "what did the app hand over last" is the
    // question, and the record of the call itself is `dialogCalls`.
    await dialogs.saveText({ suggestedName: "Other.m3u", text: "#EXTM3U" });
    expect(dialogs.savedText).toBe("#EXTM3U");
  });

  it("returns the same directory the walk will be addressed with", async () => {
    // `PickedDirectory.root` is a *location*, and the value handed back here is
    // the one the enumerator is walked from — the memory backend uses one string
    // for both, so a folder picked here is scannable with no conversion.
    const dialogs = new MemoryDialogAdapter();
    dialogs.script({ directory });
    const picked = await dialogs.pickDirectory();
    expect(picked?.root).toBe(directory.root);
    expect(picked?.caseInsensitive).toBe(false);
  });
});
