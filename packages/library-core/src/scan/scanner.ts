/**
 * `LibraryScanner` — the scan itself (§ 二十九, § 五十, § 五十一).
 *
 * The scanner is the piece that turns an enumeration of files into a library. It
 * owns no IO of its own: walking a directory tree and running ffprobe are
 * platform concerns, so both arrive as ports (`EnumeratorPort`, `ProberPort`) and
 * everything between them — the diff, the merge, the writes, the progress — is
 * here, where it can be tested against `MemoryLibraryRepository` with no mocks
 * and no filesystem.
 *
 * ## What a cancelled scan may and may not leave behind
 *
 * A cancelled scan has already probed files, and throwing that work away means
 * the next scan re-probes them. So the items it finished are flushed in batches
 * *as it goes*, and each of those writes is complete and correct for its own
 * file.
 *
 * What it must **not** do is finish the job: the missing-file marks and the
 * folder's `lastScanAt` are written only by a walk that reached the end.
 *
 *  - Missing marks are the dangerous one. A scan cancelled after 10% of a
 *    10 000-file folder has "not seen" 9 000 files, and writing those as missing
 *    would mark almost the whole library as gone — a partial walk is not
 *    evidence of absence.
 *  - The stamp is the subtler one: `lastScanAt` is what an incremental scan
 *    compares against, and a cancelled scan that stamped it would make the next
 *    incremental scan believe the folder was fully checked.
 *
 * The same rule covers a crash: the batches that landed are real, the job never
 * completed, so the next scan re-walks from the top — and finds those files
 * unchanged, which is exactly the intended cost.
 *
 * ## A file that fails to probe still becomes an item
 *
 * ffprobe chokes on files that are perfectly playable (a stream with a damaged
 * index, an unusual container). Dropping those from the library would make the
 * file vanish from the user's grid with no explanation; the item is therefore
 * stored with the facts the *walk* knows — size, timestamp, kind from the
 * extension — and no duration. It renders as a card, it plays when opened (the
 * player probes for itself), and the failure is reported in `ScanResult`
 * failures. That is the "never fail silently" rule applied to a per-file failure
 * rather than to the job.
 */

import { CancelledError, mapConcurrent, shortId, type Cancellation } from "@luma/shared";
import type { ProbeResult } from "@luma/media-core";
import type { Clock } from "../clock";
import type { LibraryFolder } from "../library-folder";
import { markFolderScanned } from "../library-folder";
import {
  createLibraryItem,
  factsFromProbe,
  isLibrarySource,
  librarySourceFromLocation,
  markItemMissing,
  markItemPresent,
  mergeScannedItem,
  type LibraryItem,
  type LibraryItemDraft,
  type LibrarySource,
} from "../media-item";
import type { PlaybackProgress } from "../progress";
import { MAX_PAGE_LIMIT, type LibraryRepository } from "../repository";
import { jobFailureFrom, type JobFailure } from "../jobs/job";
import {
  diffScan,
  type ScanChange,
  type ScanCounts,
  type ScannedFile,
  type ScanDiff,
} from "./scan-diff";
import {
  EMPTY_SCAN_COUNTS,
  ScanStatus,
  createScanProgress,
  type ScanMode,
  type ScanProgress,
} from "./scan-state";

/** Walks a folder and yields what it finds. */
export interface EnumeratorPort {
  /**
   * An async iterable rather than an array: a folder with 200 000 entries must
   * not be materialised by the platform layer before the scanner can start
   * counting, and the progress bar has to move while the walk is running.
   */
  walk(
    root: string,
    options: { readonly signal: AbortSignal; readonly caseInsensitive: boolean },
  ): AsyncIterable<ScannedFile>;
}

/** Runs ffprobe (or its equivalent) for one file. */
export interface ProberPort {
  probe(source: LibrarySource, options: { readonly signal: AbortSignal }): Promise<ProbeResult>;
}

/** One file that could not be probed. Reported, never swallowed. */
export interface ScanFileFailure {
  readonly location: string;
  readonly itemId?: string;
  readonly failure: JobFailure;
}

export interface ScanResult {
  readonly state: "completed" | "cancelled" | "failed";
  readonly counts: ScanCounts;
  /** Files the walk found but the probe could not read. */
  readonly failures: readonly ScanFileFailure[];
  /** Locations the library cannot store, with the reason. */
  readonly skipped: ScanDiff["skipped"];
  /** Set when the scan itself failed, as opposed to a file within it. */
  readonly failure?: JobFailure;
}

export interface ScanRequest {
  readonly folderId: string;
  /** Defaults to `incremental` (§ 五十). */
  readonly mode?: ScanMode;
  readonly cancellation?: Cancellation;
  /** Called between batches, for a caller that wants to interleave work. */
  readonly onProgress?: (progress: ScanProgress) => void;
}

export interface LibraryScannerOptions {
  readonly repository: LibraryRepository;
  readonly clock: Clock;
  readonly enumerator: EnumeratorPort;
  readonly prober: ProberPort;
  /** Shared with the UI. A private one is fine when nothing subscribes. */
  readonly status?: ScanStatus;
  /** Files probed at once. ffprobe is CPU- and IO-heavy. */
  readonly concurrency?: number;
  /** Items written per transaction while a long scan runs. */
  readonly flushBatchSize?: number;
}

/**
 * Items written per transaction.
 *
 * Large enough that the transaction overhead disappears against the probe cost,
 * small enough that a cancelled scan has committed nearly all of its work. It is
 * not a memory bound — the diff already needs the whole folder — but a
 * cancellation-granularity knob.
 */
const DEFAULT_FLUSH_BATCH_SIZE = 200;

export class LibraryScanner {
  private readonly repository: LibraryRepository;
  private readonly clock: Clock;
  private readonly enumerator: EnumeratorPort;
  private readonly prober: ProberPort;
  private readonly status: ScanStatus;
  private readonly concurrency: number;
  private readonly flushBatchSize: number;

  constructor(options: LibraryScannerOptions) {
    this.repository = options.repository;
    this.clock = options.clock;
    this.enumerator = options.enumerator;
    this.prober = options.prober;
    this.status = options.status ?? new ScanStatus();
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 2));
    this.flushBatchSize = Math.max(
      1,
      Math.floor(options.flushBatchSize ?? DEFAULT_FLUSH_BATCH_SIZE),
    );
  }

  /** The progress the UI subscribes to. */
  get scanStatus(): ScanStatus {
    return this.status;
  }

  async scan(request: ScanRequest): Promise<ScanResult> {
    const folder = await this.findFolder(request.folderId);
    if (folder === undefined) {
      return {
        state: "failed",
        counts: EMPTY_SCAN_COUNTS,
        failures: [],
        skipped: [],
        failure: jobFailureFrom(new Error(`No library folder with id ${request.folderId}`), {
          retryCount: 0,
          at: this.clock(),
          retryable: false,
        }),
      };
    }

    const mode = request.mode ?? "incremental";
    const progress = createScanProgress({
      scanId: shortId("scan"),
      folderId: folder.id,
      folderName: folder.name,
      mode,
      startedAt: this.clock(),
    });

    // One scan per folder at a time: two concurrent scans of the same folder
    // would each compute a diff against a library the other is mutating, and the
    // second one's missing marks would be wrong.
    if (this.status.busy) {
      return {
        state: "failed",
        counts: EMPTY_SCAN_COUNTS,
        failures: [],
        skipped: [],
        failure: jobFailureFrom(new Error("A scan is already running"), {
          retryCount: 0,
          at: this.clock(),
          retryable: false,
        }),
      };
    }
    this.status.begin(progress);

    try {
      return await this.run(folder, mode, request);
    } catch (error) {
      const cancelled = error instanceof CancelledError || request.cancellation?.cancelled === true;
      const failure = cancelled
        ? undefined
        : jobFailureFrom(error, { retryCount: 0, at: this.clock(), retryable: false });
      this.settle(cancelled ? "cancelled" : "failed", failure);
      return {
        state: cancelled ? "cancelled" : "failed",
        counts: this.status.current?.counts ?? EMPTY_SCAN_COUNTS,
        failures: [],
        skipped: [],
        ...(failure === undefined ? {} : { failure }),
      };
    }
  }

  private async run(
    folder: LibraryFolder,
    mode: ScanMode,
    request: ScanRequest,
  ): Promise<ScanResult> {
    const cancellation = request.cancellation;
    const files = await this.collect(folder, cancellation);

    const items = await this.loadItems();
    const diff = diffScan({
      files,
      items,
      folder,
      ...(mode === "manual" ? { force: true } : {}),
    });

    const failures: ScanFileFailure[] = [];
    const counts: Record<keyof ScanCounts, number> = { ...EMPTY_SCAN_COUNTS };

    // Only the changes that need probing/upserting now: `unchanged` entries cost
    // nothing, and `missing` marks are written *only* inside `finish()` once the
    // walk and probe pass reach the end (a cancelled scan must never mark files
    // missing prematurely).
    const work = diff.changes.filter(
      (change) => change.kind !== "unchanged" && change.kind !== "missing",
    );
    counts.unchanged = diff.counts.unchanged;
    // Count `unchanged` as already completed so incremental rescans progress to 100%.
    this.publish((current) => ({
      ...current,
      total: diff.changes.length,
      completed: diff.counts.unchanged,
      counts: { ...current.counts, unchanged: diff.counts.unchanged },
    }));

    // One buffer, flushed by however many workers happen to fill it. The write
    // is serialised through a promise chain rather than a lock: two overlapping
    // transactions are not something every backend supports, and a chained flush
    // is the smallest thing that cannot overlap.
    let pending: LibraryItem[] = [];
    let pendingProgress: PlaybackProgress[] = [];
    let pendingDeletes: string[] = [];
    let chain: Promise<void> = Promise.resolve();

    const flush = async (): Promise<void> => {
      const itemsToWrite = pending;
      const progressToWrite = pendingProgress;
      const toDelete = pendingDeletes;
      pending = [];
      pendingProgress = [];
      pendingDeletes = [];
      if (itemsToWrite.length === 0 && progressToWrite.length === 0 && toDelete.length === 0)
        return;

      await this.repository.transaction(async (tx) => {
        if (itemsToWrite.length > 0) tx.upsertItems(itemsToWrite);
        if (progressToWrite.length > 0) tx.putProgress(progressToWrite);
        if (toDelete.length > 0) {
          tx.deleteItems(toDelete);
          tx.deleteProgress(toDelete);
        }
      });
    };
    const scheduleFlush = (): Promise<void> => {
      chain = chain.then(flush);
      return chain;
    };

    try {
      if (work.length > 0) {
        await mapConcurrent(
          work,
          this.concurrency,
          async (change) => {
            cancellation?.throwIfCancelled();
            this.publish((current) => ({
              ...current,
              currentItem: nameOf(change.location),
            }));

            const applied = await this.applyChange(change, folder, failures, cancellation);
            if (applied !== undefined) {
              if (applied.item !== undefined) pending.push(applied.item);
              if (applied.progress !== undefined) pendingProgress.push(applied.progress);
              if (applied.oldItemId !== undefined) pendingDeletes.push(applied.oldItemId);
            }

            counts[change.kind] += 1;
            this.publish((current) => ({
              ...current,
              completed: current.completed + 1,
              counts: { ...current.counts, [change.kind]: counts[change.kind] },
            }));

            if (pending.length >= this.flushBatchSize) await scheduleFlush();
            return undefined;
          },
          cancellation,
        );
        await scheduleFlush();
      }

      // The walk reached the end, so absence is now evidence. See the header.
      cancellation?.throwIfCancelled();
      const missingCount = await this.finish(diff, folder, countOf(counts));
      counts.missing = missingCount;
      if (missingCount > 0) {
        this.publish((current) => ({
          ...current,
          completed: current.completed + missingCount,
          counts: { ...current.counts, missing: missingCount },
        }));
      }
      this.settle("completed");
      return { state: "completed", counts: countOf(counts), failures, skipped: diff.skipped };
    } catch (error) {
      // Whatever was flushed stays: each batch was complete and correct for its
      // own files. The missing marks and the folder stamp were not written.
      const cancelled = error instanceof CancelledError || cancellation?.cancelled === true;
      const failure = cancelled
        ? undefined
        : jobFailureFrom(error, { retryCount: 0, at: this.clock(), retryable: false });
      this.settle(cancelled ? "cancelled" : "failed", failure);
      return {
        state: cancelled ? "cancelled" : "failed",
        counts: countOf(counts),
        failures,
        skipped: diff.skipped,
        ...(failure === undefined ? {} : { failure }),
      };
    }
  }

  /** Walk the folder, counting as we go so the banner moves during the walk. */
  private async collect(
    folder: LibraryFolder,
    cancellation: Cancellation | undefined,
  ): Promise<ScannedFile[]> {
    const files: ScannedFile[] = [];
    const signal = cancellation?.signal ?? NEVER_ABORTED;

    for await (const file of this.enumerator.walk(folder.path, {
      signal,
      caseInsensitive: folder.caseInsensitive,
    })) {
      cancellation?.throwIfCancelled();
      files.push(file);
      // The walk's own count is not the scan's total — the diff decides what
      // needs probing — so this shows the walk's progress against itself.
      if (files.length % 200 === 0) {
        this.publish((current) => ({
          ...current,
          total: files.length,
          currentItem: nameOf(file.location),
        }));
      }
    }
    return files;
  }

  /**
   * Every item the library holds.
   *
   * Read in pages so the desktop never serialises the whole library in one IPC
   * payload, then accumulated — the diff cannot be streamed, because "missing"
   * and "moved" are both statements about the whole folder, and a streaming diff
   * would have to mark a file missing before knowing whether the walk would
   * reach it.
   */
  private async loadItems(): Promise<readonly LibraryItem[]> {
    const all: LibraryItem[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.repository.listItems({
        missing: "include",
        sort: "added-asc",
        page: { offset, limit: MAX_PAGE_LIMIT },
      });
      all.push(...page.items);
      if (!page.hasMore) return all;
      offset += page.items.length;
      if (page.items.length === 0) return all;
    }
  }

  /** Probe one change and produce the row it should become. */
  private async applyChange(
    change: ScanChange,
    folder: LibraryFolder,
    failures: ScanFileFailure[],
    cancellation: Cancellation | undefined,
  ): Promise<Applied | undefined> {
    if (change.kind === "missing") {
      // Missing marks are written atomically in `finish()` only after a complete scan.
      return undefined;
    }

    const file = change.file;
    if (file === undefined) return undefined;

    const source = librarySourceFromLocation(file.location, {
      origin: "library",
      caseInsensitive: folder.caseInsensitive,
      ...(file.size === undefined ? {} : { size: file.size }),
      ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
    });
    if (source === undefined) return undefined;

    const probe = await this.probe(source, failures, file, change, cancellation);

    if (probe === undefined) {
      if (change.item === undefined) return { item: this.fallbackItem(file, folder, change) };
      if (change.kind === "moved") {
        // The file moved and the new probe failed: still migrate the row and its
        // progress to the new path while keeping existing metadata and facts so
        // the library does not leave a stale missing row behind.
        return this.migrate(change.item, {
          source,
          metadata: change.item.metadata,
          facts: {
            ...change.item.facts,
            ...(file.size === undefined ? {} : { size: file.size }),
            ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
          },
          kind: change.item.kind,
          folderId: folder.id,
        });
      }
      return change.kind === "restored"
        ? { item: markItemPresent(change.item, this.clock) }
        : undefined;
    }

    const draft: LibraryItemDraft = {
      source,
      metadata: probe.info.metadata,
      facts: factsFromProbe(probe, this.clock, change.item?.facts),
      folderId: folder.id,
    };

    if (change.kind === "moved" && change.item !== undefined) {
      return this.migrate(change.item, draft);
    }

    if (change.item === undefined) {
      return { item: createLibraryItem(draft, this.clock) };
    }

    const merged = mergeScannedItem(change.item, draft, this.clock);
    if (merged === change.item) {
      // Referential equality means nothing changed; the only thing an unchanged
      // file can still need is its missing mark cleared, and `classify` only
      // reports `restored` for that case.
      return change.kind === "restored"
        ? { item: markItemPresent(change.item, this.clock) }
        : undefined;
    }
    return { item: merged };
  }

  private async probe(
    source: LibrarySource,
    failures: ScanFileFailure[],
    file: ScannedFile,
    change: ScanChange,
    cancellation: Cancellation | undefined,
  ): Promise<ProbeResult | undefined> {
    try {
      return await this.prober.probe(source, {
        // The scan's own signal, so cancelling kills the ffprobe that is running
        // rather than waiting for it — a probe of a network file can hang for
        // minutes, and a Cancel button that does not stop it is a lie.
        signal: cancellation?.signal ?? NEVER_ABORTED,
      });
    } catch (error) {
      if (error instanceof CancelledError) throw error;
      failures.push({
        location: file.location,
        ...(change.item === undefined ? {} : { itemId: change.item.id }),
        failure: jobFailureFrom(error, { retryCount: 0, at: this.clock(), retryable: false }),
      });
      return undefined;
    }
  }

  /**
   * Move an item to a new path, keeping everything the user accumulated.
   *
   * Progress is keyed by media identity, which is derived from the path, so a
   * move changes the key. Without this the user's resume position would be
   * orphaned — still stored, no longer attached to anything — which is the
   * failure the move detection exists to prevent.
   */
  private async migrate(existing: LibraryItem, draft: LibraryItemDraft): Promise<Applied> {
    const created = createLibraryItem(draft, this.clock);
    const moved: LibraryItem = {
      ...created,
      // The user's data travels with the file; only the identity is new.
      addedAt: existing.addedAt,
      favourite: existing.favourite,
      updatedAt: this.clock(),
    };

    const previousProgress = await this.repository.getProgress(existing.id);
    return {
      item: moved,
      oldItemId: existing.id,
      ...(previousProgress === undefined
        ? {}
        : { progress: { ...previousProgress, mediaId: moved.id } }),
    };
  }

  /** An item for a file whose probe failed: what the walk knows, and nothing else. */
  private fallbackItem(file: ScannedFile, folder: LibraryFolder, change: ScanChange): LibraryItem {
    const source = librarySourceFromLocation(file.location, {
      origin: "library",
      caseInsensitive: folder.caseInsensitive,
      ...(file.size === undefined ? {} : { size: file.size }),
      ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
    });
    if (source === undefined || !isLibrarySource(source)) {
      // Unreachable: the diff already refused anything the library cannot store.
      // Throwing keeps the invariant visible rather than storing a broken row.
      throw new Error(`The scanner was given a location it cannot store: ${change.location}`);
    }

    return createLibraryItem(
      {
        source,
        metadata: { title: nameOf(file.location) },
        facts: {
          ...(file.size === undefined ? {} : { size: file.size }),
          ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
          probedAt: 0,
          videoTrackCount: 0,
          audioTrackCount: 0,
          subtitleTrackCount: 0,
          chapterCount: 0,
          hasArtwork: false,
        },
        ...(file.kind === undefined ? {} : { kind: file.kind }),
        folderId: folder.id,
      },
      this.clock,
    );
  }

  /**
   * The end of a completed walk: the missing marks and the folder's stamp.
   *
   * Both in one transaction, because they are one statement — "this folder was
   * fully scanned, and these files are not in it". A stamp without the marks
   * would leave items the scan knows are gone looking present forever.
   */
  private async finish(diff: ScanDiff, folder: LibraryFolder, counts: ScanCounts): Promise<number> {
    const missing: LibraryItem[] = [];
    for (const change of diff.changes) {
      if (change.kind !== "missing" || change.item === undefined) continue;
      missing.push(markItemMissing(change.item, this.clock));
    }

    const itemCount =
      counts.added + counts.changed + counts.moved + counts.restored + counts.unchanged;

    await this.repository.transaction(async (tx) => {
      if (missing.length > 0) tx.upsertItems(missing);
      tx.putFolder(markFolderScanned(folder, { at: this.clock(), itemCount }));
    });
    return missing.length;
  }

  private async findFolder(id: string): Promise<LibraryFolder | undefined> {
    const folders = await this.repository.listFolders();
    return folders.find((folder) => folder.id === id);
  }

  private publish(change: (progress: ScanProgress) => ScanProgress): void {
    this.status.update(change);
  }

  private settle(state: "completed" | "cancelled" | "failed", failure?: JobFailure): void {
    this.status.update((current) => ({
      ...current,
      state,
      finishedAt: this.clock(),
      ...(failure === undefined ? {} : { failure }),
    }));
  }
}

interface Applied {
  readonly item?: LibraryItem;
  readonly progress?: PlaybackProgress;
  /** The id an item had before a move; the row and its progress are dropped. */
  readonly oldItemId?: string;
}

/** The file's own name, for the banner and for a title fallback. */
function nameOf(location: string): string {
  const withoutQuery = location.split(/[?#]/)[0] ?? location;
  const segments = withoutQuery.split(/[/\\]/);
  return segments[segments.length - 1] || location;
}

/**
 * A signal that never aborts, for a scan that was given no cancellation.
 *
 * A fresh `AbortController` per call would be the obvious way to write it and
 * would also allocate one per *file*; one module-level instance is safe because
 * nothing ever aborts it.
 */
const NEVER_ABORTED = new AbortController().signal;

function countOf(counts: Record<keyof ScanCounts, number>): ScanCounts {
  return { ...counts };
}
