/**
 * The memory backend's dialogs: scripted answers, and a record of the asking.
 *
 * ## Answers are sticky
 *
 * A scripted dialog answers the same way every time until the script is changed,
 * rather than being consumed by the first call. That is the choice worth stating:
 * a *consumed* script makes the second call in a test return "the user
 * cancelled", which reads in a failure message like a bug in the code under test
 * rather than the fixture being empty. Setting the answer again is how a test
 * changes its mind, and `reset()` is how it starts over.
 *
 * ## The confirm default is "no"
 *
 * `confirm` answers `false` unless the script says otherwise. Every confirmation
 * in Luma guards something destructive — deleting a playlist, clearing history,
 * forgetting a folder — so a fake that answered `true` by default would let a
 * showcase walk through a delete it did not mean to demonstrate, and a test
 * would be asserting against a UI that auto-approved.
 */

import type {
  ConfirmOptions,
  DialogContract,
  PickedDirectory,
  PickedFile,
  PickedPlaylist,
  PickedSubtitle,
  PickFilesOptions,
  SaveTextOptions,
} from "../contracts/dialogs";

/** One call the app made, so a test can assert the asking and not just the answer. */
export interface DialogCall {
  readonly method: "openFiles" | "openSubtitle" | "openPlaylist" | "pickDirectory" | "saveText" | "confirm";
  readonly options?: PickFilesOptions | SaveTextOptions | ConfirmOptions | { readonly title?: string };
}

/** What every scripted dialog starts as: nothing, and "no". */
export interface MemoryDialogScript {
  readonly files?: readonly PickedFile[];
  readonly subtitle?: PickedSubtitle;
  readonly playlist?: PickedPlaylist;
  readonly directory?: PickedDirectory;
  /** Whether `saveText` reports that the user chose a place. Defaults to `false`. */
  readonly saved?: boolean;
  /** The answer `confirm` gives. Defaults to `false` — see the header. */
  readonly confirmed?: boolean;
  /** The text `saveText` was last asked to write, for a test to inspect. */
}

export class MemoryDialogAdapter implements DialogContract {
  private readonly calls: DialogCall[] = [];
  private files: readonly PickedFile[] = [];
  private subtitle: PickedSubtitle | undefined;
  private playlist: PickedPlaylist | undefined;
  private directory: PickedDirectory | undefined;
  private saved = false;
  private confirmed = false;
  private lastSavedText: string | undefined;

  /** Everything the app asked for, in order. */
  get dialogCalls(): readonly DialogCall[] {
    return this.calls;
  }

  /** The last text handed to `saveText`, so a test can check an export. */
  get savedText(): string | undefined {
    return this.lastSavedText;
  }

  /** Set the answers. Anything omitted is left as it was. */
  script(answers: MemoryDialogScript): void {
    if (answers.files !== undefined) this.files = answers.files;
    if (answers.subtitle !== undefined) this.subtitle = answers.subtitle;
    if (answers.playlist !== undefined) this.playlist = answers.playlist;
    if (answers.directory !== undefined) this.directory = answers.directory;
    if (answers.saved !== undefined) this.saved = answers.saved;
    if (answers.confirmed !== undefined) this.confirmed = answers.confirmed;
  }

  /** Back to the initial state: nothing queued, everything refused. */
  reset(): void {
    this.calls.length = 0;
    this.files = [];
    this.subtitle = undefined;
    this.playlist = undefined;
    this.directory = undefined;
    this.saved = false;
    this.confirmed = false;
    this.lastSavedText = undefined;
  }

  async openFiles(options: PickFilesOptions = {}): Promise<readonly PickedFile[]> {
    this.calls.push({ method: "openFiles", options });
    return this.files;
  }

  async openSubtitle(): Promise<PickedSubtitle | undefined> {
    this.calls.push({ method: "openSubtitle" });
    return this.subtitle;
  }

  async openPlaylist(): Promise<PickedPlaylist | undefined> {
    this.calls.push({ method: "openPlaylist" });
    return this.playlist;
  }

  async pickDirectory(options: { readonly title?: string } = {}): Promise<PickedDirectory | undefined> {
    this.calls.push({ method: "pickDirectory", options });
    return this.directory;
  }

  async saveText(options: SaveTextOptions): Promise<boolean> {
    this.calls.push({ method: "saveText", options });
    this.lastSavedText = options.text;
    return this.saved;
  }

  async confirm(options: ConfirmOptions): Promise<boolean> {
    this.calls.push({ method: "confirm", options });
    return this.confirmed;
  }
}
