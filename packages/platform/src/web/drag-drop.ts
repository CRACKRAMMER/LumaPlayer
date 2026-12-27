/**
 * The web `DragDropContract` (§ 三十七).
 *
 * ## The classification is separated from the DOM on purpose
 *
 * `classifyDrop` takes a *structural* view of a `DataTransfer` and returns the
 * contract's payload; it never touches an event, an element or a listener. Two
 * things fall out of that: the classification is testable without synthesising a
 * `DragEvent`, and the listener lifecycle below — the part that leaks if it is
 * wrong — is a separate, much smaller piece of code.
 *
 * ## What is read from a drop, and how much
 *
 * A drop is untrusted input in the same sense a download is: the bytes were
 * chosen by whoever produced the drag, which on a web page can be another
 * origin's content. So the same limits as everywhere else apply —
 *
 *  - a file is classified from at most `SNIFF_BYTES` of its prefix, through
 *    `media-core`'s `classifyBytes`, and a subtitle or playlist is read with
 *    `readTextCapped` under the same ceilings the picker path uses
 *    (`security/limits.ts` argues why both the `size` check and the slice cap
 *    are applied);
 *  - `text/plain` and `text/uri-list` are capped at `MAX_DROP_TEXT_BYTES`,
 *    because a string drag has no `File.size` to consult first — the cap *is*
 *    the check.
 *
 * ## URLs, and the `javascript:` case
 *
 * A dragged link arrives in `text/uri-list` (RFC 2483) alongside `text/plain`.
 * Each entry goes through `classifyExternalLocation`, the same guard
 * `openExternal` and the OS launch arguments use: http and https only, absolute,
 * no embedded credentials, no control characters. A `javascript:` entry is
 * therefore refused *here*, before any caller could be tempted to navigate to
 * "the thing the user dragged in". A refused entry becomes a `blocked-scheme`
 * rejection rather than a silent drop, because a link that does nothing when
 * dropped is indistinguishable from a broken app.
 *
 * ## Rejections do not throw
 *
 * A drop handler runs inside a DOM event. An exception thrown there goes nowhere
 * a user can see, and the file simply does not open. Every refusal is therefore
 * a value in `payload.rejected`, and a read that fails becomes an `unreadable`
 * entry — carrying a *name*, never a path (§ 88).
 */

import {
  blobSource,
  classifyBytes,
  fileHandleSource,
  isPlaylistExtension,
  schemeOf,
  type FileSystemFileHandleLike,
  type MediaKind,
} from "@luma/media-core";
import { extensionOf, redactPath } from "@luma/shared";
import type { DirectoryRoots } from "./roots";
import type {
  DragDropContract,
  DropPayload,
  DropTargetKind,
  RejectedDrop,
} from "../contracts/drag-drop";
import type { PickedFile, PickedPlaylist, PickedSubtitle } from "../contracts/dialogs";
import { Subscribers } from "../internal/subscribers";
import { isSecurityRefusal } from "../security/refusal";
import {
  MAX_PLAYLIST_BYTES,
  MAX_SUBTITLE_BYTES,
  SNIFF_BYTES,
  readTextCapped,
  type ByteSource,
} from "../security/limits";
import { classifyExternalLocation, redactedLocation } from "../security/url";

/**
 * Largest string a drop may carry.
 *
 * A `text/plain` payload is a filename, a URL or a snippet of text; 1 MiB is far
 * past any real one and still small enough that a hostile page cannot push the
 * tab over by dragging a megabyte-long string onto it. Unlike a file there is no
 * `Blob.size` to consult first — `getData` returns the finished string — so the
 * read happens and the cap is the refusal: an over-long string is rejected, not
 * silently truncated, because a truncated path or URL is a *wrong* path or URL,
 * and a silent truncation in a security-relevant field is how a caller that
 * trusts it gets misled.
 */
export const MAX_DROP_TEXT_BYTES = 1024 * 1024;

/** A dropped file: a `File` in the browser, and the same shape over IPC. */
export interface DropFileLike extends ByteSource {
  readonly name: string;
  readonly type?: string;
  readonly lastModified?: number;
  slice(start?: number, end?: number): Blob;
}

/**
 * The `DataTransfer` surface a drop is classified from.
 *
 * Structural, not the DOM type: `DataTransfer` is not constructible in jsdom,
 * and the desktop's IPC payload arrives as a plain record. Only the three
 * members actually used are declared.
 */
export interface DropDataTransferLike {
  readonly files?: ArrayLike<DropFileLike> | Iterable<DropFileLike>;
  /** `getData(format)` — the empty string for a format that is not present. */
  getData(format: string): string;
  /** Which formats are present, so a read that would return `""` is skipped. */
  readonly types?: readonly string[];
}

const URI_LIST = "text/uri-list";
const PLAIN_TEXT = "text/plain";

/**
 * Turn a drop into the contract's payload.
 *
 * Async because classifying a file needs its leading bytes: `.m3u8` is both a
 * playlist and an HLS manifest, and a `.mkv` whose contents are something else
 * is not a video. `media-core`'s `classifyBytes` owns that decision; this
 * function only decides which reader to apply to the answer.
 */
export interface ClassifyDropOptions {
  /** Optional handle store bridge so dropped files persist across reloads on Chromium. */
  readonly roots?: DirectoryRoots;
}

export async function classifyDrop(
  dataTransfer: DropDataTransferLike,
  target: DropTargetKind,
  options: ClassifyDropOptions = {},
): Promise<DropPayload> {
  const media: PickedFile[] = [];
  const subtitles: PickedSubtitle[] = [];
  const playlists: PickedPlaylist[] = [];
  const rejected: RejectedDrop[] = [];

  const fileList = toArray(dataTransfer.files);
  const handlePromises = (dataTransfer as SnapshotDataTransfer).fileHandlePromises;
  const resolvedHandles =
    handlePromises === undefined
      ? undefined
      : await Promise.all(handlePromises.map((p) => p.catch(() => undefined)));

  for (let i = 0; i < fileList.length; i += 1) {
    const file = fileList[i]!;
    const name = displayNameOf(file);
    let prefix: Uint8Array | undefined;
    try {
      prefix = await readPrefix(file);
    } catch {
      prefix = undefined;
    }

    const kind: MediaKind = classifyBytes(prefix, extensionOf(name)).kind;

    if (kind === "subtitle" || kind === "playlist") {
      const text = await readText(file, name, rejected);
      if (text === undefined) continue;
      if (kind === "subtitle") subtitles.push({ name, text });
      else playlists.push({ name, text });
      continue;
    }

    if (kind === "video" || kind === "audio" || kind === "image") {
      const handle = resolvedHandles?.[i];
      if (handle !== undefined && handle.kind === "file" && options.roots !== undefined) {
        const persistedId = await options.roots.registerFileHandle(handle);
        media.push({
          source: fileHandleSource(handle, {
            origin: "drop",
            displayName: name,
            size: file.size,
            ...(persistedId === undefined ? {} : { id: persistedId }),
          }),
          name,
        });
        continue;
      }
      if (isBlobBacked(file)) {
        media.push({ source: blobSource(file, { origin: "drop", displayName: name }), name });
      } else {
        rejected.push({ name, reason: "unreadable", detail: "The dropped item carried no data." });
      }
      continue;
    }

    rejected.push({
      name,
      reason: "unsupported-type",
      detail: `Luma does not know what a ${extensionOf(name) || "file"} file is.`,
    });
  }

  const text = dropText(dataTransfer, rejected);
  return {
    target,
    media,
    subtitles,
    playlists,
    rejected,
    ...(text === undefined ? {} : { text }),
  };
}

/**
 * The text half of a drop, and the URL guard.
 *
 * `text/plain` wins when it carries something, because that is what dragging a
 * selection or a path out of a file manager produces. `text/uri-list` is read on
 * *every* drop that carries one, even when `text/plain` wins, so that a blocked
 * scheme is reported rather than hidden behind a plausible-looking plain text.
 */
function dropText(
  dataTransfer: DropDataTransferLike,
  rejected: RejectedDrop[],
): string | undefined {
  const uriList = readFormat(dataTransfer, URI_LIST, rejected);
  let firstAllowed: string | undefined;

  if (uriList !== undefined) {
    for (const line of uriList.split(/\r?\n/)) {
      // RFC 2483: `#` starts a comment and blank lines separate entries.
      // Skipping them is not a security decision — a comment reaches nothing.
      const entry = line.trim();
      if (entry === "" || entry.startsWith("#")) continue;

      const location = classifyExternalLocation(entry);
      // On the web, `file:` URLs and local paths cannot be opened over the network.
      if (location === undefined || location.kind !== "url") {
        rejected.push({
          name: redactedLocation(entry),
          reason: "blocked-scheme",
          detail: "Luma opens http and https links only.",
        });
        continue;
      }
      firstAllowed ??= location.location;
    }
  }

  const plain = readFormat(dataTransfer, PLAIN_TEXT, rejected);
  if (plain !== undefined && plain.trim() !== "") {
    const trimmed = plain.trim();
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
      rejected.push({
        name: redactedLocation(trimmed),
        reason: "blocked-scheme",
        detail: "Luma opens http and https links only.",
      });
      return firstAllowed;
    }
    const plainScheme = schemeOf(trimmed);
    if (plainScheme !== undefined) {
      const location = classifyExternalLocation(trimmed);
      if (location === undefined || location.kind !== "url") {
        rejected.push({
          name: redactedLocation(trimmed),
          reason: "blocked-scheme",
          detail: "Luma opens http and https links only.",
        });
        return firstAllowed;
      }
      return location.location;
    }
    return plain;
  }
  return firstAllowed;
}

/** Read one string format, recording an oversize rejection when over the cap. */
function readFormat(
  dataTransfer: DropDataTransferLike,
  format: string,
  rejected: RejectedDrop[],
): string | undefined {
  if (dataTransfer.types !== undefined && !dataTransfer.types.includes(format)) return undefined;
  const value = dataTransfer.getData(format);
  if (value === "") return undefined;
  // Bytes, not characters: a string of multi-byte characters is longer than its
  // `.length` says, and the limit is about what the tab has to hold.
  if (new TextEncoder().encode(value).byteLength > MAX_DROP_TEXT_BYTES) {
    rejected.push({
      name: format,
      reason: "oversize",
      detail: "The dropped text is larger than Luma will read.",
    });
    return undefined;
  }
  return value;
}

/** The first `SNIFF_BYTES` of a dropped file. */
async function readPrefix(file: DropFileLike): Promise<Uint8Array | undefined> {
  const buffer = await file.slice(0, SNIFF_BYTES).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Read a subtitle or a playlist, recording a refusal instead of throwing.
 *
 * The ceiling is picked the same way the picker picks it: a playlist by
 * media-core's own `MAX_PLAYLIST_BYTES` — the limit its parser enforces anyway,
 * so reading further would only move the refusal later — and everything else by
 * `MAX_SUBTITLE_BYTES`.
 */
async function readText(
  file: DropFileLike,
  name: string,
  rejected: RejectedDrop[],
): Promise<string | undefined> {
  const maxBytes = isPlaylistExtension(extensionOf(name)) ? MAX_PLAYLIST_BYTES : MAX_SUBTITLE_BYTES;
  try {
    return await readTextCapped(file, maxBytes, "That file");
  } catch (error) {
    rejected.push(
      isOversize(error)
        ? { name, reason: "oversize", detail: "The file is larger than Luma will read." }
        : { name, reason: "unreadable", detail: "The file could not be read." },
    );
    return undefined;
  }
}

/**
 * Whether a refusal came from a size guard rather than from the runtime.
 *
 * `SecurityRefusal.reason`, not `kind`: the reason is the union the guards
 * actually set, and matching on a field nothing writes would silently report
 * every oversized file as "could not be read" — the two are different sentences
 * to a user, and the difference is "pick a smaller file" versus "this file is
 * broken". The predicate is used rather than a duck-typed field read so a
 * refusal from some other layer cannot be mistaken for one of ours.
 */
function isOversize(error: unknown): boolean {
  return isSecurityRefusal(error) && error.reason === "oversize";
}

/**
 * A display name, never a path.
 *
 * A real `File.name` is already a bare filename, but the structural type admits
 * anything, and a drop is untrusted input: a payload that carried
 * `/home/someone/private/movie.mkv` in `name` would put a local path into a
 * field the UI renders and a bug report may quote (§ 88).
 */
function displayNameOf(file: DropFileLike): string {
  const tail = file.name.split(/[/\\]/).pop();
  return tail === undefined || tail === "" ? redactPath(file.name) : tail;
}

function toArray(
  files: ArrayLike<DropFileLike> | Iterable<DropFileLike> | undefined,
): readonly DropFileLike[] {
  if (files === undefined) return [];
  return isIterable(files) ? [...files] : [...Array.from(files)];
}

function isIterable(value: object): value is Iterable<DropFileLike> {
  return typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function";
}

/**
 * Whether a dropped item is backed by a real `Blob`.
 *
 * Structural rather than `instanceof Blob`, which fails across realms: a file
 * dragged in from another window, or arriving over the desktop's IPC, is not an
 * instance of *this* realm's `Blob` and is still readable. `arrayBuffer` is the
 * member nothing else in `DropFileLike` has.
 */
function isBlobBacked(file: DropFileLike): file is DropFileLike & Blob {
  return typeof (file as { arrayBuffer?: unknown }).arrayBuffer === "function";
}

// --- The DOM half ----------------------------------------------------------

/** The element events are bound to. `undefined` binds to the global object. */
export interface DropTargetElement {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

/**
 * `dragover` and `drop` on one target.
 *
 * Kept apart from the classification because the failure modes are different.
 * The classification can be wrong about a file; the lifecycle can *leak* — a
 * listener that outlives the app keeps the whole store alive through its
 * closure — which is why this returns the removal function and `dispose` calls
 * it.
 *
 * `dragover` calls `preventDefault()`, which is not optional: without it the
 * element is not a drop target, the `drop` event never fires, and the browser
 * loads the file *itself* — navigating away from the app. That is the one
 * behaviour here that is load-bearing rather than cosmetic.
 */
export function attachDropTarget(
  element: DropTargetElement | undefined,
  target: DropTargetKind,
  deliver: (payload: DropPayload) => void,
  options: ClassifyDropOptions = {},
): () => void {
  const bind = element ?? (globalThis as unknown as DropTargetElement);

  const onDragOver = (event: unknown): void => {
    const candidate = event as {
      preventDefault?: () => void;
      dataTransfer?: { dropEffect?: string } | null;
    };
    candidate.preventDefault?.();
    if (candidate.dataTransfer !== undefined && candidate.dataTransfer !== null) {
      candidate.dataTransfer.dropEffect = "copy";
    }
  };

  const onDrop = (event: unknown): void => {
    const candidate = event as {
      preventDefault?: () => void;
      dataTransfer?: DropDataTransferLike | null;
    };
    candidate.preventDefault?.();
    const dataTransfer = candidate.dataTransfer;
    if (dataTransfer === null || dataTransfer === undefined) return;
    // Snapshot files and text synchronously BEFORE returning/awaiting: browsers
    // clear `DataTransfer` into protected mode as soon as the drop event finishes.
    const snapshot = snapshotDataTransfer(dataTransfer);
    void classifyDrop(snapshot, target, options)
      .then(deliver)
      .catch(() => undefined);
  };

  bind.addEventListener("dragover", onDragOver);
  bind.addEventListener("drop", onDrop);

  return () => {
    bind.removeEventListener("dragover", onDragOver);
    bind.removeEventListener("drop", onDrop);
  };
}

interface DataTransferItemWithHandle {
  readonly kind?: string;
  getAsFileSystemHandle?(): Promise<FileSystemFileHandleLike | { readonly kind: string } | null>;
}

interface SnapshotDataTransfer extends DropDataTransferLike {
  readonly fileHandlePromises?: readonly Promise<FileSystemFileHandleLike | undefined>[];
}

function snapshotDataTransfer(source: DropDataTransferLike): SnapshotDataTransfer {
  const files = toArray(source.files);
  const types = source.types === undefined ? undefined : [...source.types];
  const captured = new Map<string, string>();
  for (const format of [URI_LIST, PLAIN_TEXT]) {
    if (types !== undefined && !types.includes(format)) continue;
    const value = source.getData(format);
    if (value !== "") captured.set(format, value);
  }
  const rawItems = (source as { items?: ArrayLike<DataTransferItemWithHandle> }).items;
  let fileHandlePromises: Promise<FileSystemFileHandleLike | undefined>[] | undefined;
  if (rawItems !== undefined && rawItems.length > 0) {
    fileHandlePromises = [];
    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i];
      if (item?.kind === "file" && typeof item.getAsFileSystemHandle === "function") {
        fileHandlePromises.push(
          item
            .getAsFileSystemHandle()
            .then((h) => (h !== null && h.kind === "file" ? (h as FileSystemFileHandleLike) : undefined))
            .catch(() => undefined),
        );
      } else if (item?.kind === "file") {
        fileHandlePromises.push(Promise.resolve(undefined));
      }
    }
  }
  return {
    files,
    ...(types === undefined ? {} : { types }),
    ...(fileHandlePromises === undefined ? {} : { fileHandlePromises }),
    getData: (format: string) => captured.get(format) ?? "",
  };
}

export class WebDragDropAdapter implements DragDropContract {
  private readonly subscribers = new Subscribers<DropPayload>();
  private readonly roots: DirectoryRoots | undefined;
  private detach: (() => void) | undefined;

  constructor(options: ClassifyDropOptions = {}) {
    this.roots = options.roots;
  }

  /** Begin listening. Returns the detach function; `dispose` calls it. */
  attach(element?: DropTargetElement, target: DropTargetKind = "window"): () => void {
    this.detach?.();
    this.detach = attachDropTarget(
      element,
      target,
      (payload) => this.emit(payload),
      this.roots === undefined ? {} : { roots: this.roots },
    );
    return this.detach;
  }

  subscribe(handler: (payload: DropPayload) => void): () => void {
    return this.subscribers.add(handler);
  }

  /** Deliver a payload to every subscriber, isolating a throwing one. */
  emit(payload: DropPayload): void {
    this.subscribers.emit(payload);
  }

  dispose(): void {
    this.detach?.();
    this.detach = undefined;
    this.subscribers.clear();
  }
}
