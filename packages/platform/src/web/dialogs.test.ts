/**
 * The browser's `DialogContract` (§ 三十八).
 *
 * Three things are asserted here, in this order of importance:
 *
 *  1. **Cancelling is not an error.** Dismissing a picker rejects with a
 *     `DOMException` named `AbortError`, and every call site would otherwise
 *     have to write a try/catch whose only job is to recognise it.
 *  2. **A read that refuses an oversized file throws, rather than returning
 *     empty.** Reporting "you cancelled" when the user picked a 40 MiB subtitle
 *     is a lie the app then cannot explain.
 *  3. **A picked folder is addressable by both the walk and the folder record.**
 *     `pickDirectory` registers the handle and hands back the *same* location the
 *     enumerator will be given, which is what makes a folder's identity and its
 *     items' locations agree.
 *
 * What jsdom cannot exercise, and what is therefore not asserted: a real
 * selection through `<input type=file>`. jsdom fires no `change` on a synthetic
 * click and its `FileList` cannot be written, so the fallback path is tested up
 * to the point where a person would have chosen a file — the input is built, the
 * cancel event is honoured — and no further. That gap is noted rather than
 * papered over with a mock.
 */

import { describe, expect, it, vi } from "vitest";
import type { FileSystemFileHandleLike } from "@luma/media-core";
import { isSecurityRefusal } from "../security/refusal";
import { MAX_SUBTITLE_BYTES } from "../security/limits";
import { UnsupportedOperationError } from "../contracts/system";
import { DirectoryRoots } from "./roots";
import { WebDialogAdapter, pickedFromFiles, type FileSystemAccessLike } from "./dialogs";
import { FakeDirectory } from "./testing/handles";

/** A `FileSystemFileHandle` the dialog's picker can return. */
function handleFor(name: string, content: string): FileSystemFileHandleLike {
  const bytes = new File([content], name);
  return {
    kind: "file",
    name,
    getFile: () => Promise.resolve(bytes),
  };
}

/** A picker that returns the given handles once. */
function fsWithHandles(
  handles: readonly FileSystemFileHandleLike[],
): FileSystemAccessLike & { calls: number } {
  const fs = {
    calls: 0,
    showOpenFilePicker: () => {
      fs.calls += 1;
      return Promise.resolve(handles);
    },
  };
  return fs;
}

/** A picker that rejects the way a dismissed one does. */
function abortingPicker(): FileSystemAccessLike {
  return {
    showOpenFilePicker: () => Promise.reject(new DOMException("The user aborted.", "AbortError")),
  };
}

describe("openFiles", () => {
  it("returns a handle-backed source, which is the one that can be reopened", async () => {
    const fs = fsWithHandles([handleFor("Episode 1.mkv", "x")]);
    const dialogs = new WebDialogAdapter({ fs });

    const picked = await dialogs.openFiles();
    expect(picked).toHaveLength(1);
    expect(picked[0]?.name).toBe("Episode 1.mkv");
    // The distinction the two variants exist for: a handle can be re-read later
    // in the session, a `File` from an `<input>` cannot.
    expect(picked[0]?.source.kind).toBe("handle");
    expect(picked[0]?.source.origin).toBe("picker");
  });

  it("passes the caller's filters on as picker types, and keeps the escape hatch", async () => {
    const seen: unknown[] = [];
    const fs: FileSystemAccessLike = {
      showOpenFilePicker: (options) => {
        seen.push(options);
        return Promise.resolve([]);
      },
    };
    await new WebDialogAdapter({ fs }).openFiles({
      multiple: true,
      filters: [{ description: "Subtitles", extensions: ["srt", "vtt"] }],
    });

    const options = seen[0] as { multiple: boolean; excludeAcceptAllOption: boolean; types: unknown[] };
    expect(options.multiple).toBe(true);
    expect(options.types).toEqual([{ description: "Subtitles", accept: { "text/plain": [".srt", ".vtt"] } }]);
    // Without this, the filter is only a pre-selection suggestion. With it, a
    // file the user *has* cannot be chosen at all — which is why the default
    // filter is wide and callers narrow it deliberately.
    expect(options.excludeAcceptAllOption).toBe(false);
  });

  it("treats a dismissed picker as an empty result, not as an error", async () => {
    const dialogs = new WebDialogAdapter({ fs: abortingPicker() });
    await expect(dialogs.openFiles()).resolves.toEqual([]);
  });

  it("propagates a picker failure that is not a cancellation", async () => {
    // A permission policy, a broken runtime: the caller must hear about it, and
    // turning it into "the user cancelled" would hide a real failure.
    const fs: FileSystemAccessLike = {
      showOpenFilePicker: () => Promise.reject(new DOMException("Blocked.", "SecurityError")),
    };
    await expect(new WebDialogAdapter({ fs }).openFiles()).rejects.toMatchObject({
      name: "SecurityError",
    });
  });

  it("builds an <input type=file> when the runtime has no picker, and honours cancel", async () => {
    // Firefox and Safari land here. What is asserted is the input's own shape —
    // jsdom cannot produce a selection, so the `change` path is exercised by
    // `pickedFromFiles` below instead of by a mock.
    const created = captureInputs();
    const dialogs = new WebDialogAdapter({ fs: {}, doc: document });
    const pending = dialogs.openFiles({ multiple: true, filters: [{ extensions: ["mkv", "mp4"] }] });

    const input = created[0];
    expect(input?.type).toBe("file");
    expect(input?.multiple).toBe(true);
    expect(input?.accept).toBe(".mkv,.mp4");

    input?.dispatchEvent(new Event("cancel"));
    await expect(pending).resolves.toEqual([]);
  });
});

describe("openSubtitle and openPlaylist", () => {
  it("reads a subtitle as text", async () => {
    const text = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n";
    const dialogs = new WebDialogAdapter({ fs: fsWithHandles([handleFor("Episode 1.vtt", text)]) });
    expect(await dialogs.openSubtitle()).toEqual({ name: "Episode 1.vtt", text });
  });

  it("reads a playlist as text", async () => {
    const text = "#EXTM3U\n#EXTINF:1,One\na.mkv\n";
    const dialogs = new WebDialogAdapter({ fs: fsWithHandles([handleFor("Mix.m3u", text)]) });
    expect(await dialogs.openPlaylist()).toEqual({ name: "Mix.m3u", text });
  });

  it("refuses an oversized subtitle instead of returning undefined", async () => {
    // "undefined" means the user cancelled. Reporting an oversized file that way
    // is a lie the app then cannot explain — the user picked a file and Luma
    // silently did nothing.
    const huge = new File(["x"], "Enormous.srt");
    Object.defineProperty(huge, "size", { value: MAX_SUBTITLE_BYTES + 1 });
    const handle: FileSystemFileHandleLike = {
      kind: "file",
      name: "Enormous.srt",
      getFile: () => Promise.resolve(huge),
    };

    let failure: unknown;
    try {
      await new WebDialogAdapter({ fs: fsWithHandles([handle]) }).openSubtitle();
    } catch (error) {
      failure = error;
    }
    expect(isSecurityRefusal(failure)).toBe(true);
    if (!isSecurityRefusal(failure)) throw failure;
    expect(failure.reason).toBe("oversize");
    expect(failure.message).toContain("That subtitle file");
  });

  it("returns undefined for a dismissed picker, for both", async () => {
    const dialogs = new WebDialogAdapter({ fs: abortingPicker() });
    await expect(dialogs.openSubtitle()).resolves.toBeUndefined();
    await expect(dialogs.openPlaylist()).resolves.toBeUndefined();
  });
});

describe("pickDirectory", () => {
  it("registers the handle and returns the location the walk will be given", async () => {
    const roots = new DirectoryRoots();
    const handle = new FakeDirectory("Videos");
    const dialogs = new WebDialogAdapter({
      fs: { showDirectoryPicker: () => Promise.resolve(handle) },
      roots,
    });

    const picked = await dialogs.pickDirectory();
    expect(picked).toEqual({ root: "/@luma-fsa/Videos", name: "Videos", caseInsensitive: false });
    // The property that matters: one registry, so `walk(picked.root)` finds the
    // handle the picker just returned, and `libraryFolderFromPath(picked.root)`
    // produces the identity the items under it will carry.
    expect(roots.rootFor(picked?.root ?? "")).toBe(handle);
  });

  it("says a browser has no volume to be case-insensitive about", async () => {
    // Presuming case-insensitivity would merge `A.mkv` and `a.mkv`, and merging
    // two real files is the unrecoverable direction.
    const dialogs = new WebDialogAdapter({
      fs: { showDirectoryPicker: () => Promise.resolve(new FakeDirectory("Videos")) },
      roots: new DirectoryRoots(),
    });
    expect((await dialogs.pickDirectory())?.caseInsensitive).toBe(false);
  });

  it("throws where there is no picker or nowhere to register the handle", async () => {
    // A folder Luma cannot walk is worse than no folder: the capability record
    // says `directoryScanning`, and a UI that ignored it hears about it here.
    await expect(
      new WebDialogAdapter({ fs: {}, roots: new DirectoryRoots() }).pickDirectory(),
    ).rejects.toBeInstanceOf(UnsupportedOperationError);

    const withPicker = new WebDialogAdapter({
      fs: { showDirectoryPicker: () => Promise.resolve(new FakeDirectory("Videos")) },
    });
    await expect(withPicker.pickDirectory()).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  it("returns undefined when the user dismisses the folder picker", async () => {
    const dialogs = new WebDialogAdapter({
      fs: {
        showDirectoryPicker: () => Promise.reject(new DOMException("Aborted", "AbortError")),
      },
      roots: new DirectoryRoots(),
    });
    await expect(dialogs.pickDirectory()).resolves.toBeUndefined();
  });
});

describe("saveText", () => {
  it("writes through the save picker and reports that it landed", async () => {
    const written: BlobPart[] = [];
    let closed = false;
    const dialogs = new WebDialogAdapter({
      fs: {
        showSaveFilePicker: () =>
          Promise.resolve({
            kind: "file" as const,
            name: "Mix.m3u",
            createWritable: () =>
              Promise.resolve({
                write: (data: BlobPart) => {
                  written.push(data);
                  return Promise.resolve();
                },
                close: () => {
                  closed = true;
                  return Promise.resolve();
                },
              }),
          }),
      },
    });

    expect(await dialogs.saveText({ suggestedName: "Mix.m3u", text: "#EXTM3U" })).toBe(true);
    expect(written).toHaveLength(1);
    expect(closed).toBe(true);
  });

  it("reports false when the save picker is dismissed, and writes nothing", async () => {
    const dialogs = new WebDialogAdapter({
      fs: {
        showSaveFilePicker: () => Promise.reject(new DOMException("Aborted", "AbortError")),
      },
    });
    expect(await dialogs.saveText({ suggestedName: "a.m3u", text: "x" })).toBe(false);
  });

  it("falls back to a download anchor, which cannot report failure", async () => {
    const anchors: HTMLAnchorElement[] = [];
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (tag === "a") anchors.push(element as HTMLAnchorElement);
      return element;
    });
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    try {
      const dialogs = new WebDialogAdapter({ fs: {}, doc: document });
      // `true` is optimistic and cannot be otherwise: the browser gives no
      // completion signal for a download, which is why a caller that needs to
      // know the file landed must use the picker path above.
      expect(await dialogs.saveText({ suggestedName: "Mix.m3u", text: "#EXTM3U" })).toBe(true);

      const anchor = anchors[0];
      expect(anchor?.download).toBe("Mix.m3u");
      expect(anchor?.rel).toBe("noopener");
      expect(anchor?.href.startsWith("blob:")).toBe(true);
      expect(clicked).toHaveBeenCalledTimes(1);
      // Released immediately: the browser has taken the blob by the time
      // `click()` returns, and holding the URL would leak the document for as
      // long as the tab lives.
      expect(revoked).toHaveBeenCalledWith(anchor?.href);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("throws where there is no picker and no document to build an anchor from", async () => {
    // Neither half of the fallback exists: not a picker, and not a document.
    // jsdom always has a `document`, so it is stubbed away rather than the
    // adapter being reached into.
    vi.stubGlobal("document", undefined);
    try {
      await expect(
        new WebDialogAdapter({ fs: {} }).saveText({ suggestedName: "a.m3u", text: "#EXTM3U" }),
      ).rejects.toBeInstanceOf(UnsupportedOperationError);
    } finally {
      vi.unstubAllGlobals();
    }

    // And with a document, the fallback is taken rather than refused.
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    try {
      expect(
        await new WebDialogAdapter({ fs: {}, doc: document }).saveText({
          suggestedName: "a.m3u",
          text: "#EXTM3U",
        }),
      ).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("confirm", () => {
  it("delegates to the injected asker, which is how a test answers it", async () => {
    const asked: string[] = [];
    const dialogs = new WebDialogAdapter({
      confirm: (options) => {
        asked.push(options.title);
        return true;
      },
    });
    expect(await dialogs.confirm({ title: "Delete?", message: "It is gone for good." })).toBe(true);
    expect(asked).toEqual(["Delete?"]);
  });

  it("uses the runtime's own confirm, and refuses to guess when there is none", async () => {
    const native = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      const dialogs = new WebDialogAdapter();
      expect(
        await dialogs.confirm({ title: "Delete?", message: "Gone.", confirmLabel: "Delete" }),
      ).toBe(true);
      // A native confirm has one button whose text the platform owns, so the
      // label the caller asked for is appended to the text instead — the only
      // place it can go.
      expect(native.mock.calls[0]?.[0]).toBe("Delete?\n\nGone.\n\n[Delete]");

      // No label asked for: nothing is appended, rather than an empty bracket.
      await dialogs.confirm({ title: "Delete?", message: "Gone." });
      expect(native.mock.calls[1]?.[0]).toBe("Delete?\n\nGone.");
    } finally {
      vi.restoreAllMocks();
    }

    vi.stubGlobal("confirm", undefined);
    try {
      await expect(
        new WebDialogAdapter().confirm({ title: "Delete?", message: "Gone." }),
      ).rejects.toBeInstanceOf(UnsupportedOperationError);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("pickedFromFiles", () => {
  it("derives the size and modification time from the blob itself", async () => {
    const picked = pickedFromFiles([new File(["1234"], "a.mkv", { lastModified: 42 })]);
    expect(picked[0]?.size).toBe(4);
    expect(picked[0]?.modifiedAt).toBe(42);
    expect(picked[0]?.source.kind).toBe("blob");
    expect(picked[0]?.name).toBe("a.mkv");
  });

  it("takes the basename, so a path in the name cannot reach the UI", async () => {
    const picked = pickedFromFiles([new File(["x"], "/home/ana/Private/holiday.mp4")]);
    expect(picked[0]?.name).toBe("holiday.mp4");
  });

  it("names a nameless file from its MIME type, and refuses to invent an extension", () => {
    // A dropped-then-picked blob can have no name. `video/mp4` implies `mp4`;
    // `application/octet-stream` implies nothing, and a made-up extension would
    // be a lie in the one field the user reads.
    expect(pickedFromFiles([new File(["x"], "", { type: "video/mp4" })])[0]?.name).toBe("Untitled.mp4");
    expect(pickedFromFiles([new File(["x"], "", { type: "" })])[0]?.name).toBe("Untitled");
    expect(pickedFromFiles([new File(["x"], "", { type: "application/octet-stream" })])[0]?.name).toBe(
      "Untitled",
    );
  });
});

/**
 * Collect the `<input>` elements the fallback creates.
 *
 * The click is stubbed out because a click on a detached input does nothing in
 * jsdom — which is the part of this path a test genuinely cannot drive.
 */
function captureInputs(): HTMLInputElement[] {
  const created: HTMLInputElement[] = [];
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const element = createElement(tag);
    if (tag === "input") created.push(element as HTMLInputElement);
    return element;
  });
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
  return created;
}
