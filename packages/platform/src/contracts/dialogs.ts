/**
 * File and folder selection (§ 三十八), plus the two prompts the app cannot
 * render for itself.
 *
 * ## What a dialog returns is a `MediaSource`, not a path
 *
 * This is the whole point of putting dialogs behind the adapter. The web can
 * hand back three different things depending on what the browser supports — a
 * `FileSystemFileHandle` (File System Access API), a `File` (an `<input
 * type=file>`), or, on the desktop, an absolute path — and everything
 * downstream must not care. `media-core` already models all three as
 * `MediaSource` variants, so the adapter's job is one conversion at the edge,
 * exactly as § Media Sources requires.
 *
 * ## Cancelling is not an error
 *
 * Every method returns an empty result when the user dismisses the picker:
 * `[]`, `undefined` or `false`. Throwing would force every call site to write a
 * try/catch whose only purpose is to swallow a `DOMException` named
 * `AbortError`, and "cancel" is a completely ordinary outcome of opening a
 * dialog. The one thing that *does* throw is a runtime that cannot show the
 * dialog at all — that is a bug or a missing capability, and it should be loud.
 *
 * ## Sizes are reported, never trusted
 *
 * `size` and `modifiedAt` come from the runtime and are used for the file
 * fingerprint (`diffScan`). They are advisory: a browser's `File.size` is
 * exact, but the desktop's path-based picker produces neither until the file is
 * stat'ed, which is why both are optional rather than zero defaults.
 */

import type { MediaSource } from "@luma/media-core";

/** A file the user picked, already normalised into a source. */
export interface PickedFile {
  readonly source: MediaSource;
  /** Display name, also carried on the source; repeated because callers sort by it. */
  readonly name: string;
  readonly size?: number;
  readonly modifiedAt?: number;
}

/**
 * A subtitle file, as text.
 *
 * Text and not a parsed document: parsing (and every limit that makes parsing
 * untrusted input safe, § 68) belongs to `@luma/subtitles`. The platform's only
 * job is to read a bounded number of bytes off a disk.
 */
export interface PickedSubtitle {
  readonly name: string;
  readonly text: string;
}

/** A playlist document, as text. `media-core`'s `parsePlaylist` owns the parse (§ 69). */
export interface PickedPlaylist {
  readonly name: string;
  readonly text: string;
}

/**
 * A directory the user granted access to, as the scanner will address it.
 *
 * `root` is a *location*, not necessarily an OS path: the web has no path for a
 * directory handle, so it synthesises a stable one (see `@luma/platform/web`).
 * What matters is that the same value is handed back to the enumerator and to
 * `libraryFolderFromPath`, so the folder identity and the walk agree.
 */
export interface PickedDirectory {
  readonly root: string;
  readonly name: string;
  /** Whether the volume distinguishes case. Only the platform can know; see `LibraryFolder`. */
  readonly caseInsensitive: boolean;
}

export interface DialogFilter {
  readonly description?: string;
  readonly extensions: readonly string[];
}

export interface PickFilesOptions {
  /** Multi-select. Defaults to `false`. */
  readonly multiple?: boolean;
  readonly filters?: readonly DialogFilter[];
  /** Window/picker title. Ignored by runtimes that own their own chrome. */
  readonly title?: string;
}

export interface SaveTextOptions {
  readonly suggestedName: string;
  readonly text: string;
  readonly mimeType?: string;
}

export interface ConfirmOptions {
  readonly title: string;
  readonly message: string;
  /** Wording for the affirmative button. Defaults to "OK". */
  readonly confirmLabel?: string;
  /** Rendered as destructive styling where the runtime has any. */
  readonly destructive?: boolean;
}

export interface DialogContract {
  /** Playable media. Empty when the user cancelled. */
  openFiles(options?: PickFilesOptions): Promise<readonly PickedFile[]>;
  openSubtitle(): Promise<PickedSubtitle | undefined>;
  openPlaylist(): Promise<PickedPlaylist | undefined>;
  /** A library root (§ 二十九). `undefined` when the user cancelled. */
  pickDirectory(options?: { readonly title?: string }): Promise<PickedDirectory | undefined>;
  /** Write text somewhere the user chooses. `false` when the user cancelled. */
  saveText(options: SaveTextOptions): Promise<boolean>;
  confirm(options: ConfirmOptions): Promise<boolean>;
}
