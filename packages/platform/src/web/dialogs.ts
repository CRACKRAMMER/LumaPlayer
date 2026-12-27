/**
 * The browser's `DialogContract` (§ 三十八).
 *
 * ## Two paths, one result type
 *
 * Where the File System Access API exists, a pick is answered with a
 * `FileSystemFileHandle` — a source that can be re-read and re-opened later in
 * the session. Where it does not (Firefox, Safari), a pick is answered with a
 * `File` from an `<input type=file>`, which is in memory and cannot be. Both
 * become a `MediaSource`, because `media-core` already models both variants and
 * nothing downstream should care; `openFiles` returns handles when it can,
 * because the difference is exactly "can this be opened again".
 *
 * ## Cancelling, and the one thing that throws
 *
 * Dismissing a picker rejects with a `DOMException` named `AbortError`. That is
 * a cancel, not a failure, and it is turned into the contract's empty result —
 * `[]`, `undefined`, `false` — here, at the edge, so no call site has to write a
 * try/catch whose only job is to recognise it.
 *
 * A picker that throws anything else propagates. And a *read* that refuses an
 * oversized file throws a `SecurityRefusal` rather than returning empty: the
 * user picked a file, and reporting that as "you cancelled" would be a lie the
 * app then cannot explain.
 *
 * ## What is read, and how much
 *
 * Subtitles and playlists are read as text through `security/limits.ts`, which
 * checks the reported size *and* caps the slice. A playlist is bounded by
 * media-core's own `MAX_PLAYLIST_BYTES`, because that is the limit its parser
 * enforces — reading more than the parser will accept would only move the
 * refusal later. There is no download here beyond what the picker handed us:
 * no URL is fetched on the user's behalf, which is what keeps § 67's SSRF
 * question off this path entirely.
 */

import {
  blobSource,
  fileHandleSource,
  isPlaylistExtension,
  isSubtitleExtension,
  mediaKindFromExtension,
  type FileSystemFileHandleLike,
} from "@luma/media-core";
import { basename, extensionOf } from "@luma/shared";
import type {
  ConfirmOptions,
  DialogContract,
  DialogFilter,
  PickedDirectory,
  PickedFile,
  PickedPlaylist,
  PickedSubtitle,
  PickFilesOptions,
  SaveTextOptions,
} from "../contracts/dialogs";
import { UnsupportedOperationError } from "../contracts/system";
import { MAX_PLAYLIST_BYTES, MAX_SUBTITLE_BYTES, readTextCapped } from "../security/limits";
import type { DirectoryHandleLike, DirectoryRoots } from "./roots";

/** A writable stream, as much of one as `saveText` uses. */
export interface WritableLike {
  write(data: BlobPart): Promise<void>;
  close(): Promise<void>;
}

/** A file handle a save picker returns. */
export interface SaveFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  createWritable(options?: { keepExistingData?: boolean }): Promise<WritableLike>;
}

export interface OpenPickerOptions {
  readonly multiple?: boolean;
  readonly types?: readonly PickerType[];
  readonly excludeAcceptAllOption?: boolean;
  readonly id?: string;
}

export interface SavePickerOptions {
  readonly suggestedName?: string;
  readonly types?: readonly PickerType[];
  readonly id?: string;
}

export interface PickerType {
  readonly description?: string;
  /** MIME type → extensions, the shape the File System Access API takes. */
  readonly accept: Readonly<Record<string, readonly string[]>>;
}

/**
 * The File System Access entry points, injected.
 *
 * Structural and optional because the API is not in every browser and not in
 * jsdom: a test supplies the three functions it wants to exercise, and a
 * Firefox build supplies none and gets the `<input>` path.
 */
export interface FileSystemAccessLike {
  showOpenFilePicker?(options?: OpenPickerOptions): Promise<readonly FileSystemFileHandleLike[]>;
  showDirectoryPicker?(options?: { id?: string; mode?: "read" | "readwrite" }): Promise<DirectoryHandleLike>;
  showSaveFilePicker?(options?: SavePickerOptions): Promise<SaveFileHandleLike>;
}

export interface WebDialogOptions {
  /** Defaults to the globals. */
  readonly fs?: FileSystemAccessLike;
  readonly doc?: Document;
  /** Where a picked directory registers its handle. Without it, `pickDirectory` throws. */
  readonly roots?: DirectoryRoots;
  /** Defaults to `window.confirm`. Injected so a test can answer. */
  readonly confirm?: (options: ConfirmOptions) => boolean;
}

/**
 * What the pickers *offer* — a filter, not a guard.
 *
 * `media-core` owns what a file *is*: `mediaKindFromPath`, `isSubtitleExtension`
 * and `classifyBytes` decide that from the real bytes, after the pick. Nothing
 * here is a security boundary, and a file whose extension is missing from this
 * list is not refused — it is merely not pre-selected, and every picker below
 * still offers "All files" (`excludeAcceptAllOption: false`). So the list is a
 * short one covering the formats a person actually has, rather than a
 * hundred-line copy of `media-core`'s tables that would silently drift.
 */
const SUBTITLE_EXTENSIONS = ["srt", "vtt", "ass", "ssa", "sub", "lrc"];
const PLAYLIST_EXTENSIONS = ["m3u", "m3u8", "pls", "xspf"];
const MEDIA_EXTENSIONS = [
  "mp4",
  "m4v",
  "mkv",
  "webm",
  "mov",
  "avi",
  "wmv",
  "flv",
  "ts",
  "m2ts",
  "mp3",
  "m4a",
  "aac",
  "flac",
  "wav",
  "ogg",
  "opus",
  "wma",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "avif",
  "gif",
];

/**
 * Where a web library's roots live, in one sentence: the browser gives a
 * directory *handle* and no path, so a picked directory is registered and
 * addressed by a session-scoped location. See `roots.ts`.
 */
export class WebDialogAdapter implements DialogContract {
  private readonly options: WebDialogOptions;

  constructor(options: WebDialogOptions = {}) {
    this.options = options;
  }

  async openFiles(options: PickFilesOptions = {}): Promise<readonly PickedFile[]> {
    const filters = options.filters ?? [
      { description: "Media", extensions: MEDIA_EXTENSIONS },
    ];
    const fs = this.fs();

    if (fs.showOpenFilePicker !== undefined) {
      const handles = await this.run(() =>
        fs.showOpenFilePicker?.({
          multiple: options.multiple ?? false,
          types: filters.map(toPickerType),
          // Without this, every picker offers an "All files" escape hatch and
          // the filters are a suggestion. With it, a file the user *has* cannot
          // be chosen if its extension is not listed — which is why the default
          // filter is wide and callers pass a narrower one deliberately.
          excludeAcceptAllOption: false,
        }),
      );
      if (handles === undefined) return [];
      const results: PickedFile[] = [];
      for (const handle of handles) {
        const persistedId =
          this.options.roots !== undefined
            ? await this.options.roots.registerFileHandle(handle)
            : undefined;
        results.push({
          source: fileHandleSource(handle, {
            origin: "picker",
            displayName: handle.name,
            ...(persistedId === undefined ? {} : { id: persistedId }),
          }),
          name: handle.name,
        });
      }
      return results;
    }

    const files = await this.pickWithInput({
      multiple: options.multiple ?? false,
      extensions: filters.flatMap((filter) => filter.extensions),
    });
    return pickedFromFiles(files);
  }

  async openSubtitle(): Promise<PickedSubtitle | undefined> {
    const file = await this.pickOneTextFile(SUBTITLE_EXTENSIONS);
    if (file === undefined) return undefined;
    const name = nameOf(file);
    return { name, text: await readTextCapped(file, MAX_SUBTITLE_BYTES, "That subtitle file") };
  }

  async openPlaylist(): Promise<PickedPlaylist | undefined> {
    const file = await this.pickOneTextFile(PLAYLIST_EXTENSIONS);
    if (file === undefined) return undefined;
    const name = nameOf(file);
    // Bounded by the parser's own limit; `media-core.parsePlaylist` owns what a
    // playlist may contain, and reading past what it accepts would only move the
    // refusal from here to there.
    return { name, text: await readTextCapped(file, MAX_PLAYLIST_BYTES, "That playlist") };
  }

  async pickDirectory(): Promise<PickedDirectory | undefined> {
    const fs = this.fs();
    if (fs.showDirectoryPicker === undefined || this.options.roots === undefined) {
      throw new UnsupportedOperationError(
        "pickDirectory",
        "This browser cannot grant Luma access to a folder.",
      );
    }

    const handle = await this.run(() => fs.showDirectoryPicker?.({ mode: "read" }));
    if (handle === undefined) return undefined;

    return {
      root: await this.options.roots.registerAsync(handle),
      name: handle.name,
      // A browser exposes one namespace with exact names; there is no volume to
      // ask. `false` is the safe answer as well as the honest one: presuming
      // case-insensitivity would merge `A.mkv` and `a.mkv` on a case-sensitive
      // store, and merging two real files is the unrecoverable direction.
      caseInsensitive: false,
    };
  }

  async saveText(options: SaveTextOptions): Promise<boolean> {
    const fs = this.fs();
    const safeName = sanitiseDownloadName(options.suggestedName);
    const blob = new Blob([options.text], {
      type: options.mimeType ?? "text/plain;charset=utf-8",
    });

    if (fs.showSaveFilePicker !== undefined) {
      const handle = await this.run(() =>
        fs.showSaveFilePicker?.({ suggestedName: safeName }),
      );
      if (handle === undefined) return false;
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    }

    const doc = this.doc();
    if (doc === undefined) {
      throw new UnsupportedOperationError("saveText", "There is nowhere to save a file here.");
    }
    // The fallback the browser has always had: an object URL and a download
    // attribute. Defer revocation so Safari/Firefox/Chromium have time to start
    // reading the blob URL asynchronously before it is invalidated.
    const url = URL.createObjectURL(blob);
    const anchor = doc.createElement("a");
    anchor.href = url;
    anchor.download = safeName;
    anchor.rel = "noopener";
    anchor.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 60_000);
    return true;
  }

  async confirm(options: ConfirmOptions): Promise<boolean> {
    const ask = this.options.confirm ?? defaultConfirm;
    return ask(options);
  }

  // --- Plumbing ------------------------------------------------------------

  private fs(): FileSystemAccessLike {
    return this.options.fs ?? (globalThis as FileSystemAccessLike);
  }

  private doc(): Document | undefined {
    return this.options.doc ?? (globalThis as { document?: Document }).document;
  }

  /** Open a picker and treat `AbortError` as a cancel. See the header. */
  private async run<T>(open: () => Promise<T> | undefined): Promise<T | undefined> {
    try {
      const pending = open();
      return pending === undefined ? undefined : await pending;
    } catch (error) {
      if (isAbortError(error)) return undefined;
      throw error;
    }
  }

  /** One text file, through whichever picker this runtime has. */
  private async pickOneTextFile(extensions: readonly string[]): Promise<File | undefined> {
    const fs = this.fs();
    if (fs.showOpenFilePicker !== undefined) {
      const handles = await this.run(() =>
        fs.showOpenFilePicker?.({
          multiple: false,
          types: [toPickerType({ extensions })],
        }),
      );
      const handle = handles?.[0];
      return handle === undefined ? undefined : await handle.getFile();
    }

    const files = await this.pickWithInput({ multiple: false, extensions });
    return files[0];
  }

  /** The `<input type=file>` fallback: a picker the runtime owns, driven by a click. */
  private pickWithInput(options: {
    readonly multiple: boolean;
    readonly extensions: readonly string[];
  }): Promise<readonly File[]> {
    const doc = this.doc();
    if (doc === undefined) {
      throw new UnsupportedOperationError(
        "openFiles",
        "This runtime has no file picker and no document to build one from.",
      );
    }

    return new Promise<readonly File[]>((resolve) => {
      const input = doc.createElement("input");
      input.type = "file";
      input.multiple = options.multiple;
      if (options.extensions.length > 0) {
        input.accept = options.extensions.map((extension) => `.${extension}`).join(",");
      }

      let settled = false;
      let focusTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (files: readonly File[]): void => {
        if (settled) return;
        settled = true;
        if (focusTimer !== undefined) clearTimeout(focusTimer);
        input.removeEventListener("change", onChange);
        input.removeEventListener("cancel", onCancel);
        globalThis.removeEventListener?.("focus", onWindowFocus);
        resolve(files);
      };
      const onChange = (): void => {
        finish(input.files === null ? [] : [...input.files]);
      };
      const onCancel = (): void => {
        finish([]);
      };
      // Fallback for WebViews/browsers that do not dispatch `<input>` `cancel`.
      const onWindowFocus = (): void => {
        if (focusTimer !== undefined) clearTimeout(focusTimer);
        focusTimer = setTimeout(() => {
          if (!settled) finish(input.files === null ? [] : [...input.files]);
        }, 400);
      };

      input.addEventListener("change", onChange);
      input.addEventListener("cancel", onCancel);
      globalThis.addEventListener?.("focus", onWindowFocus, { once: true });
      input.click();
    });
  }
}

/**
 * Turn picked `File`s into the contract's `PickedFile`s.
 *
 * Exported because it is the whole of the fallback path that can be tested: the
 * click-and-wait above needs a real browser, this does not. Drag and drop builds
 * the same shape from its own reader (`web/drag-drop.ts`) with a different
 * `origin`, because the origin is what tells history and resume which gesture
 * produced the source.
 */
export function pickedFromFiles(files: Iterable<File>): readonly PickedFile[] {
  const picked: PickedFile[] = [];
  for (const file of files) {
    // `blobSource` derives `size`, `modifiedAt` and the MIME type from the blob
    // itself, so passing them again would be a second, weaker answer.
    picked.push({
      source: blobSource(file, { origin: "picker", displayName: nameOf(file) }),
      name: nameOf(file),
      size: file.size,
      modifiedAt: file.lastModified,
    });
  }
  return picked;
}

/** The file's own name. A nameless file falls back to whatever its MIME type implies. */
function nameOf(file: File): string {
  const name = basename(file.name);
  if (name !== "") return name;
  const extension = extensionFromMime(file.type);
  return extension === "" ? "Untitled" : `Untitled.${extension}`;
}

/**
 * An extension a MIME type implies, when it plainly implies one.
 *
 * Only the subtype is used (`video/mp4` → `mp4`), with the long Tailwind of
 * real-world MIME types — `video/x-matroska`, `application/octet-stream`,
 * `audio/mpeg` — deliberately not translated: a table of a hundred special
 * cases would be a second, worse copy of `media-core`'s own extension rules, and
 * it would still be wrong for the files that matter. `""` means "no idea", and
 * the caller shows a name with no extension rather than a made-up one.
 */
function extensionFromMime(type: string): string {
  const subtype = (type.split(";")[0] ?? "").split("/")[1]?.trim().toLowerCase() ?? "";
  return /^[a-z0-9]{1,12}$/.test(subtype) ? subtype : "";
}

function toPickerType(filter: DialogFilter): PickerType {
  const accept: Record<string, string[]> = {};
  for (const extension of filter.extensions) {
    const mime = mimeForExtension(extension);
    const bucket = accept[mime] ?? [];
    bucket.push(`.${extension}`);
    accept[mime] = bucket;
  }
  return { ...(filter.description === undefined ? {} : { description: filter.description }), accept };
}

/**
 * A MIME type to file the extension under in a picker's `accept` map.
 *
 * The picker matches on the *extensions*; the MIME key is the bucket they hang
 * from, and browsers refuse a key that is not a valid MIME type. So the coarse
 * families are used where they exist and `text/plain` for the text formats
 * (subtitles, playlists) that have no such family — the alternative is a table
 * of a hundred specific MIME types maintained in the platform layer, which is
 * `media-core`'s kind of question and not this package's.
 */
function mimeForExtension(extension: string): string {
  // `text/plain` for both text kinds, and the coarse families otherwise — the
  // classification is media-core's, so the family is read from it rather than
  // guessed from a second list here.
  if (isSubtitleExtension(extension) || isPlaylistExtension(extension)) return "text/plain";
  switch (mediaKindFromExtension(extension)) {
    case "image":
      return "image/*";
    case "audio":
      return "audio/*";
    default:
      return "video/*";
  }
}

/**
 * Whether a rejection is the picker being dismissed.
 *
 * Both a `DOMException` and a plain error object are accepted: some runtimes
 * reject with a structured clone of one, and the name is the only stable part.
 */
function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | null | undefined)?.name === "AbortError";
}

/** Strip path separators, control characters and Windows-illegal characters from download filenames. */
function sanitiseDownloadName(suggestedName: string): string {
  const cleaned = suggestedName
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 128);
  return cleaned === "" ? "download.txt" : cleaned;
}

/** `window.confirm`, wrapped so `ConfirmOptions` maps onto its two arguments. */
function defaultConfirm(options: ConfirmOptions): boolean {
  const ask = (globalThis as { confirm?: (message: string) => boolean }).confirm;
  if (ask === undefined) {
    throw new UnsupportedOperationError("confirm", "There is no way to ask for confirmation here.");
  }
  const detail = options.confirmLabel === undefined ? "" : `\n\n[${options.confirmLabel}]`;
  return ask(`${options.title}\n\n${options.message}${detail}`);
}
