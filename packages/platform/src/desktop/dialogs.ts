/**
 * The desktop `DialogContract` (§ 三十八).
 *
 * ## Every dialog runs in Rust, and that is the security property
 *
 * The renderer has no file-reading capability and no path-taking command it can
 * invent an argument for. A picker opened in JavaScript would hand a path back
 * to the page; a picker opened here runs in the same process that owns the
 * registry, reads the bytes under its own cap, and returns a *name and a string*
 * (`commands/documents.rs`) or a registered id (`commands/library.rs`).
 *
 * So this file is a translator and nothing more. It maps the contract's option
 * records onto the commands' argument records, and the commands' results back
 * onto the contract's return types. Where it has to make a judgement it says so;
 * where it does not, it does not.
 *
 * ## Cancelling is `[]`, `undefined` or `false`, and Rust agrees
 *
 * The commands return `Ok(None)` / `Ok(Vec::new())` / `Ok(false)` for a
 * dismissed dialog rather than an error, which is the same decision the contract
 * makes at the top. The translation is therefore `?? undefined` and nothing
 * more — there is no error to catch, and a `try`/`catch` here would only be able
 * to swallow a real failure.
 */

import { extensionsForKind, filePathSource } from "@luma/media-core";
import { extensionOf } from "@luma/shared";
import type {
  ConfirmOptions,
  DialogContract,
  DialogFilter,
  PickFilesOptions,
  PickedDirectory,
  PickedFile,
  PickedPlaylist,
  PickedSubtitle,
  SaveTextOptions,
} from "../contracts/dialogs";
import type { PlatformOs } from "../contracts/system";
import { MAX_PLAYLIST_BYTES, MAX_SUBTITLE_BYTES } from "../security/limits";
import type { Bridge } from "./bridge";

/** What a `pick_and_open_files` result entry looks like. */
interface OpenedMedia {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
}

/** What `pick_and_grant_folder` returns. */
interface GrantedFolder {
  readonly path: string;
  readonly name: string;
}

/** What `pick_and_read_text` returns. */
interface PickedText {
  readonly name: string;
  readonly text: string;
}

export interface DesktopDialogOptions {
  readonly bridge: Bridge;
  /**
   * Which extensions the media picker offers.
   *
   * Passed in, and deliberately not defaulted here, because the table belongs to
   * `@luma/media-core` (`extensionsForKind`) and a default in this file would be
   * the second copy of it. `createDesktopPlatformAdapter` reads the table once.
   */
  readonly mediaExtensions: readonly string[];
  /**
   * What the OS is, for the one question the dialog cannot answer.
   *
   * See `caseInsensitiveFor`: whether a volume distinguishes case is a property
   * of the *filesystem*, and the volume picker gives us no way to ask it.
   */
  readonly os: PlatformOs;
}

export class DesktopDialogAdapter implements DialogContract {
  private readonly bridge: Bridge;
  private readonly mediaExtensions: readonly string[];
  private readonly os: PlatformOs;

  constructor(options: DesktopDialogOptions) {
    this.bridge = options.bridge;
    this.mediaExtensions = options.mediaExtensions;
    this.os = options.os;
  }

  /**
   * Ask for playable files, and open them.
   *
   * The command registers each file and returns its id as well as its path. The
   * id is *not* carried on the `PickedFile` — `FilePathSource` has no field for a
   * registry handle and inventing one here would be a media-core shape change
   * for a desktop-only concern — and it does not need to be: `register_media` is
   * idempotent per canonical path, so the playback path re-asks for the same
   * file and gets the same id back. What matters is that the file is *already*
   * registered by the time the user sees it, so the first frame is not waiting
   * on a second round trip.
   *
   * ## The three options, and where each one lands
   *
   * `filters` becomes the dialog's own filters, one per entry, so a caller that
   * offers "Video files" and "Audio files" gets a chooser rather than one merged
   * list. `multiple` picks the native picker method — the plugin has no flag for
   * it, so it is a branch in Rust. `title` becomes the window title.
   *
   * None of them is a security boundary, and none is treated as one: the user
   * can override a filter in their file manager and can select one file where
   * ten were offered, and `open_paths` in Rust applies its containment check to
   * every path that comes back either way.
   */
  async openFiles(options: PickFilesOptions = {}): Promise<readonly PickedFile[]> {
    const opened = await this.bridge.call<OpenedMedia[]>(
      "pick_and_open_files",
      {
        request: {
          filters: filtersFor(options.filters, this.mediaExtensions),
          // The contract's default is `false`, and it is resolved here rather
          // than left to Rust: a Rust-side default that disagreed with the
          // contract would be invisible from this side of the boundary.
          multiple: options.multiple ?? false,
          ...(options.title === undefined ? {} : { title: options.title }),
        },
      },
      "permission",
    );

    return opened.map((file) => ({
      // `origin: "picker"` and not `"external"`: § 四十八's file-association path
      // goes through `launch`, and the two produce different history entries.
      source: filePathSource(file.path, {
        origin: "picker",
        displayName: file.name,
        size: file.size,
      }),
      name: file.name,
      size: file.size,
    }));
  }

  async openSubtitle(): Promise<PickedSubtitle | undefined> {
    return this.readText({
      description: "Subtitle files",
      title: "Open a subtitle",
      extensions: extensionsForKind("subtitle"),
      maxBytes: MAX_SUBTITLE_BYTES,
    });
  }

  /**
   * Ask for a playlist document (§ 六十九).
   *
   * `.m3u8` is offered by the media picker as well, and that is not a mistake:
   * it is HLS when it holds `#EXT-X-` tags and a playlist when it holds `#EXTINF`
   * entries with paths (`media-core`'s `AMBIGUOUS_EXTENSIONS` says the same), and
   * a picker is the wrong place to resolve that. The two dialogs ask different
   * questions — "open something playable" against "import a playlist" — and an
   * ambiguous file is decided by its contents once it is read.
   */
  async openPlaylist(): Promise<PickedPlaylist | undefined> {
    return this.readText({
      description: "Playlist files",
      title: "Import a playlist",
      extensions: extensionsForKind("playlist"),
      maxBytes: MAX_PLAYLIST_BYTES,
    });
  }

  /**
   * Ask for a folder and grant it (§ 二十九).
   *
   * The grant happens in Rust as part of the same command, so a folder that
   * comes back from here is one the enumerator can walk. There is no second step
   * to forget.
   *
   * An empty request when no title was given, rather than a request with an
   * undefined title: the command's argument struct is required (a `#[tauri::command]`
   * on a non-`Option` parameter needs the key to be present), and `{}` is how a
   * struct whose every field has a serde default says "all defaults".
   */
  async pickDirectory(options: { readonly title?: string } = {}): Promise<PickedDirectory | undefined> {
    const granted = await this.bridge.call<GrantedFolder | null>(
      "pick_and_grant_folder",
      { request: options.title === undefined ? {} : { title: options.title } },
      "permission",
    );
    if (granted === null) return undefined;
    return {
      root: granted.path,
      name: granted.name,
      caseInsensitive: caseInsensitiveFor(this.os),
    };
  }

  /**
   * Write a document wherever the user says.
   *
   * The extension is derived rather than passed, because `SaveTextOptions` has
   * no field for one and adding a field would change a contract every backend
   * implements for the sake of one. The suggested name carries it in every real
   * call site — Luma suggests `Holiday.m3u`, not `Holiday` — and the MIME type is
   * the fallback for the case where it does not. When neither yields one, the
   * dialog opens unfiltered and Rust appends nothing: a file called
   * "Holiday.m3u" saved as "Holiday" is a file the user named, and quietly
   * adding an extension they did not choose is worse than an unusable name they
   * did.
   */
  async saveText(options: SaveTextOptions): Promise<boolean> {
    return this.bridge.call<boolean>(
      "save_text",
      {
        request: {
          suggestedName: options.suggestedName,
          text: options.text,
          extension: extensionFor(options.suggestedName, options.mimeType),
        },
      },
      "permission",
    );
  }

  /**
   * Ask a yes/no question in a native dialog.
   *
   * Native rather than rendered, because the questions are "delete this
   * playlist" and "discard this change" — a `role="dialog"` and a z-index can be
   * dismissed by the same renderer that is asking, and this cannot.
   */
  async confirm(options: ConfirmOptions): Promise<boolean> {
    return this.bridge.call<boolean>(
      "confirm",
      {
        request: {
          title: options.title,
          message: options.message,
          ...(options.confirmLabel === undefined ? {} : { confirmLabel: options.confirmLabel }),
          destructive: options.destructive ?? false,
        },
      },
      "unknown",
    );
  }

  /** The one text-reading path, shared by subtitles and playlists. */
  private async readText(
    request: ReadTextRequest,
  ): Promise<PickedText | undefined> {
    const picked = await this.bridge.call<PickedText | null>(
      "pick_and_read_text",
      {
        request: {
          description: request.description,
          title: request.title,
          extensions: [...request.extensions],
          maxBytes: request.maxBytes,
        },
      },
      // A subtitle that could not be read is a subtitle problem: media-core's
      // `subtitle-parse` is the kind the UI already renders for it, and the
      // oversize refusal travels as `oversize` in `details.refusal` either way.
      "subtitle-parse",
    );
    return picked ?? undefined;
  }
}

/** What `readText` needs, as one record rather than three positional strings. */
interface ReadTextRequest {
  /** The filter's own label, e.g. `"Subtitle files"`. */
  readonly description: string;
  /** The dialog's window title, e.g. `"Open a subtitle"`. */
  readonly title: string;
  readonly extensions: readonly string[];
  readonly maxBytes: number;
}

/**
 * The filters a picker should offer, from the caller's if it gave any.
 *
 * The shape is Rust's `FilterArg` — `{ description, extensions }` — because the
 * only thing done to it on the way there is normalisation: each entry stays a
 * separate filter so the native dialog can show a chooser.
 *
 * Both lists are lower-case and dotless by the time they reach Rust
 * (`canonical_extensions` normalises again), and a filter whose extensions all
 * normalise away is dropped rather than sent empty — Rust drops those too, and
 * sending one would only be a request whose intent the other side has to guess.
 */
function filtersFor(
  filters: readonly DialogFilter[] | undefined,
  fallback: readonly string[],
): Array<{ description: string; extensions: string[] }> {
  const fromCaller = normaliseFilters(filters);
  if (fromCaller.length > 0) return fromCaller;
  // No filters, or none that survived normalisation. Either way the honest
  // reading is Luma's own media list: a dialog with no filter shows every file
  // on the disk, which is not what "open media" asked for.
  return normaliseFilters([{ description: MEDIA_FILTER_NAME, extensions: [...fallback] }]);
}

function normaliseFilters(
  filters: readonly DialogFilter[] | undefined,
): Array<{ description: string; extensions: string[] }> {
  if (filters === undefined) return [];
  const result: Array<{ description: string; extensions: string[] }> = [];
  for (const filter of filters) {
    const extensions: string[] = [];
    const seen = new Set<string>();
    for (const extension of filter.extensions) {
      const normalised = normaliseExtension(extension);
      if (normalised === "" || seen.has(normalised)) continue;
      seen.add(normalised);
      extensions.push(normalised);
    }
    if (extensions.length === 0) continue;
    const description = filter.description?.trim();
    // Rust substitutes "Files" for a missing description. Not done here: the
    // fallback is Rust's to choose, and inventing a second one on this side is
    // how the two drift apart.
    result.push({
      description: description === undefined || description === "" ? "" : description,
      extensions,
    });
  }
  return result;
}

/** The header Luma's own media filter shows when the caller named none. */
const MEDIA_FILTER_NAME = "Media";

function normaliseExtension(extension: string): string {
  return extension.trim().replace(/^\./, "").toLowerCase();
}

/** The extension to append, from the suggested name or the MIME type. */
function extensionFor(suggestedName: string, mimeType: string | undefined): string {
  const fromName = normaliseExtension(extensionOf(suggestedName));
  if (fromName !== "") return fromName;
  if (mimeType === undefined) return "";
  const essence = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return EXTENSION_BY_MIME.get(essence) ?? "";
}

/**
 * The MIME types Luma itself writes, and the extension each implies.
 *
 * Short on purpose. This is not a general MIME table — it is the set of
 * documents `saveText` is called with, and an entry for a type Luma never writes
 * is a guess about a user's intent. Anything absent yields no extension and the
 * user names the file themselves.
 */
const EXTENSION_BY_MIME = new Map<string, string>([
  ["audio/x-mpegurl", "m3u"],
  ["audio/mpegurl", "m3u"],
  ["application/vnd.apple.mpegurl", "m3u8"],
  ["application/x-mpegurl", "m3u8"],
  ["application/json", "json"],
  ["text/plain", "txt"],
]);

/**
 * Whether a folder on this OS should be treated as case-insensitive.
 *
 * ## Why this is a guess, and why the guess is acceptable
 *
 * `LibraryFolder.caseInsensitive` decides whether two paths differing only in
 * case are one identity or two (`library-folder.ts` argues why it is per-folder
 * rather than global). Only the filesystem knows, and the folder picker returns
 * a path with no way to ask — detecting it properly means `statfs` and a
 * filesystem-type table, which is a dependency and an `unsafe` block for one
 * boolean.
 *
 * So the OS's own default is used. Windows and macOS ship case-insensitive
 * volumes as the norm; Linux's norm is case-sensitive. The known miss is a
 * case-insensitive filesystem mounted on Linux — a FAT32 stick, an exFAT card,
 * an SMB share — where Luma will treat `Film.mkv` and `film.mkv` as two files
 * and create two rows for one. That is visible (the user sees a duplicate),
 * harmless (both locations resolve to real bytes, and each row's own scans stay
 * consistent) and correctable by removing the folder, which is what makes it
 * acceptable to guess rather than to refuse.
 *
 * Android is `false`: its volumes are case-sensitive, and the one insensitive
 * case (a mounted SD card) has the same bounded consequence.
 */
function caseInsensitiveFor(os: PlatformOs): boolean {
  return os === "windows" || os === "macos";
}
