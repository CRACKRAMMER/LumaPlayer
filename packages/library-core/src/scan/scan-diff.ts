/**
 * Incremental scan change detection (§ 五十): what makes a file *changed*?
 *
 * This is the interesting question in the scan, and the one with no answer that
 * is right in the abstract. What follows is the reasoning, because every
 * alternative has a failure mode that shows up as a bug report.
 *
 * ## The cheap answers, and why each is wrong
 *
 *  - **Re-probe everything.** Correct, and unusable: a 20 000-file library means
 *    20 000 ffprobe processes on every start, which is precisely the "scan the
 *    whole disk every launch" behaviour § 二十九 forbids.
 *  - **Trust the modification time alone.** Misses an edit that preserves it
 *    (a tool that copies with `--preserve=timestamps`, a container rewrite that
 *    keeps mtime) — and, worse, *fires* for a file that was touched without
 *    changing, which is what a backup or a sync client does to a whole folder
 *    at once. Either way the user gets a library-wide re-probe after something
 *    that changed nothing.
 *  - **Hash every file.** Correct and worse than re-probing: reading 4 TB to
 *    decide whether to read 4 TB.
 *  - **Directory mtime.** Tells you a folder's entries changed, not which, and
 *    a folder with 5 000 files gives no help at all.
 *
 * ## What this module does
 *
 * The fingerprint is `(size, modifiedAt)`, the pair every file indexer settles
 * on: a change in content without a change in either is possible but requires
 * deliberate effort, and the cost of being wrong is bounded — the item keeps its
 * old metadata until the *next* scan, because the user can always force a full
 * rescan. Being wrong in the other direction (re-probing an unchanged file) is
 * what is actually expensive.
 *
 * Three refinements make that hold up in practice:
 *
 *  1. **Tolerance on the timestamp.** Filesystems record modification times at
 *     different granularities — FAT at 2 seconds, ext4 at nanoseconds — and a
 *     copy between two of them changes the stored value by less than the one
 *     with the coarser clock can express. A difference below the tolerance is
 *     not a change. This is the difference between one re-probe and a folder
 *     copied from a network share re-probing entirely.
 *  2. **A file whose mtime is *newer* than the item's probe time is changed even
 *     if the fingerprint matches.** The fingerprint only means "the same as when
 *     we looked"; a file written after we looked, to the same size, is a change
 *     the pair cannot see (an `ffmpeg` rewrite to the same length is the common
 *     case). Cheap to check and it closes the most likely direction of the gap.
 *  3. **A fingerprint the library never recorded is a change — once the walk
 *     supplies one.** An item stored before fingerprints were recorded, or one
 *     whose probe could not stat the file, cannot be proven unchanged, so it is
 *     re-probed once and the walk's size and timestamp are written onto the row.
 *     If the *walk* has nothing either (an enumerator that does not stat), both
 *     sides are blind: re-probing every such file on every scan would be the
 *     "walk the whole disk at launch" behaviour § 二十九 forbids and would still
 *     not converge, because there would be nothing to compare next time.
 *
 * ## Missing, moved and restored
 *
 * `missing` is a *mark*, not a delete — see `LibraryItem.missingAt`. A library
 * on an unmounted drive, a folder temporarily renamed, a network share that has
 * not come up yet: all of them enumerate as zero files, and deleting on that
 * basis destroys the user's library on every network hiccup.
 *
 * `moved` is detected for the case where a user reorganises a folder, which is
 * routine: a rename or a move within the library changes the *path* and
 * therefore the identity, so without this the item loses its added date, its
 * favourite flag and — because progress is keyed by media identity — its resume
 * position. The match is on `(size, modifiedAt)` and must be **unique on both
 * sides**: one new file matching one disappeared file with the same size and
 * second-resolution timestamp. Two identical rips are not a move, and guessing
 * would silently attach one file's progress to another. The scanner performs the
 * migration; this module only reports it, because a pure function cannot write
 * to a repository and the decision to migrate is what needs testing.
 */

import type { LibraryFolder } from "../library-folder";
import { isInsideFolder } from "../library-folder";
import {
  canonicalFilePath,
  libraryItemIdFor,
  librarySourceFromLocation,
  type LibraryItem,
  type LibraryItemKind,
} from "../media-item";

/** Default timestamp tolerance, in milliseconds. See the header. */
export const DEFAULT_MTIME_TOLERANCE_MS = 2_000;

/** One file the enumeration found. */
export interface ScannedFile {
  /** As the enumeration produced it; canonicalised here before use. */
  readonly location: string;
  readonly size?: number;
  /** Milliseconds since epoch. */
  readonly modifiedAt?: number;
  /** When the enumeration itself knows it: the extension usually decides. */
  readonly kind?: LibraryItemKind;
}

export type ScanChangeKind = "added" | "changed" | "unchanged" | "missing" | "restored" | "moved";

export interface ScanChange {
  readonly kind: ScanChangeKind;
  /** Canonical location of the file. For `missing`, the item's stored location. */
  readonly location: string;
  /** The library row this concerns, for every kind except `added`. */
  readonly item?: LibraryItem;
  /** The enumerated file, for every kind except `missing`. */
  readonly file?: ScannedFile;
  /** For `moved`: the id the item had at its old path. */
  readonly previousId?: string;
  /** Why this is a change, in words, for the scan log and for tests. */
  readonly reason: string;
}

export interface ScanCounts {
  readonly added: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly missing: number;
  readonly restored: number;
  readonly moved: number;
}

export interface ScanDiff {
  readonly changes: readonly ScanChange[];
  readonly counts: ScanCounts;
  /** Locations the library cannot store, with the reason. Never silently dropped. */
  readonly skipped: readonly { readonly location: string; readonly reason: string }[];
}

export interface ScanDiffInput {
  /** What the walk found. May contain the same path twice; the first wins. */
  readonly files: readonly ScannedFile[];
  /** Every item the library currently holds for this folder. */
  readonly items: readonly LibraryItem[];
  /** The folder being scanned. `undefined` scans without a scope. */
  readonly folder?: LibraryFolder;
  /** `manual` rescan: nothing is trusted, everything is re-read. */
  readonly force?: boolean;
  readonly mtimeToleranceMs?: number;
}

export function diffScan(input: ScanDiffInput): ScanDiff {
  const tolerance = input.mtimeToleranceMs ?? DEFAULT_MTIME_TOLERANCE_MS;
  const changes: ScanChange[] = [];
  const skipped: { location: string; reason: string }[] = [];

  const scoped = input.items.filter((item) => inScope(item, input.folder));
  const byId = new Map(scoped.map((item) => [item.id, item]));
  const seenIds = new Set<string>();
  /** Items the walk did not produce, checked for `missing` at the end. */
  const unmatched = new Map(byId);

  // Files whose identity is new to us, held back until the whole walk is known:
  // whether one of them is a *move* depends on which items went unmatched, which
  // is not known until the end.
  const candidates: { file: ScannedFile; canonical: string }[] = [];

  for (const file of input.files) {
    const canonical = canonicalPath(file.location, input.folder);
    if (canonical === "") {
      skipped.push({ location: file.location, reason: "The location has no storable identity." });
      continue;
    }

    const source = librarySourceFromLocation(canonical, {
      origin: "library",
      caseInsensitive: input.folder?.caseInsensitive ?? false,
      ...(file.size === undefined ? {} : { size: file.size }),
      ...(file.modifiedAt === undefined ? {} : { modifiedAt: file.modifiedAt }),
    });
    if (source === undefined) {
      skipped.push({ location: canonical, reason: "This kind of location cannot be stored." });
      continue;
    }

    const id = libraryItemIdFor(source);
    if (seenIds.has(id)) {
      // A walk that visits the same file twice (a symlinked directory, a share
      // mounted twice) must not produce two rows for it.
      skipped.push({ location: canonical, reason: "Already seen in this scan." });
      continue;
    }
    seenIds.add(id);

    const existing = byId.get(id);
    if (existing === undefined) {
      candidates.push({ file: { ...file, location: canonical }, canonical });
      unmatched.delete(id);
      continue;
    }

    unmatched.delete(id);
    changes.push(
      classify(existing, { ...file, location: canonical }, canonical, {
        force: input.force ?? false,
        tolerance,
      }),
    );
  }

  const { moves, added } = matchMoves(candidates, unmatched);
  changes.push(...moves);
  for (const candidate of added) {
    changes.push({
      kind: "added",
      location: candidate.canonical,
      file: candidate.file,
      reason: "This file is not in the library yet.",
    });
  }

  for (const item of unmatched.values()) {
    changes.push({
      kind: "missing",
      location: locationOf(item),
      item,
      reason: "The file was not found by this scan.",
    });
  }

  return { changes, counts: countChanges(changes), skipped };
}

/** Whether an item belongs to the folder being scanned. */
function inScope(item: LibraryItem, folder: LibraryFolder | undefined): boolean {
  if (folder === undefined) return true;
  // The item's folder id is checked first because it is what the last scan
  // recorded; the path check covers items a scan attributed elsewhere (an item
  // added by a drag, or one whose folder was removed).
  if (item.folderId !== undefined && item.folderId === folder.id) return true;
  return isInsideFolder(folder, locationOf(item));
}

function locationOf(item: LibraryItem): string {
  return item.source.kind === "url" ? item.source.url : item.source.path;
}

function canonicalPath(location: string, folder: LibraryFolder | undefined): string {
  return canonicalFilePath(location, { caseInsensitive: folder?.caseInsensitive ?? false });
}

function classify(
  item: LibraryItem,
  file: ScannedFile,
  location: string,
  options: { force: boolean; tolerance: number },
): ScanChange {
  if (options.force) {
    return { kind: "changed", location, item, file, reason: "A full rescan re-reads every file." };
  }

  const fingerprint = fingerprintChange(item, file, options.tolerance);
  if (fingerprint !== undefined) {
    // A file that had been marked missing and is back is worth distinguishing:
    // the UI can then say "found again" rather than "updated", and the item's
    // missing flag is cleared by the same write.
    if (item.missingAt !== undefined) {
      return { kind: "restored", location, item, file, reason: fingerprint };
    }
    return { kind: "changed", location, item, file, reason: fingerprint };
  }

  if (item.missingAt !== undefined) {
    return {
      kind: "restored",
      location,
      item,
      file,
      reason: "The file was found again at the same size and timestamp.",
    };
  }

  return {
    kind: "unchanged",
    location,
    item,
    file,
    reason: "The size and timestamp match the last probe.",
  };
}

/** Why the file counts as changed, or `undefined` when it does not. */
function fingerprintChange(
  item: LibraryItem,
  file: ScannedFile,
  tolerance: number,
): string | undefined {
  const facts = item.facts;

  // `probedAt: 0` is the mark for "the walk saw this file, but no probe ever read
  // it" (`LibraryScanner` writes it when ffprobe fails). Size and timestamp are
  // then compared against a *walk's* report rather than a probe's, and they will
  // usually match — which would make the file permanently unreadable: it is never
  // probed again, so it keeps no duration and no track counts for the rest of the
  // library's life, and no amount of restarting Luma fixes it. The fingerprint
  // that decides whether a file is known is the one a probe recorded.
  if (facts.probedAt <= 0) {
    return "The file has never been read; the last probe produced no facts.";
  }

  if (file.size !== undefined && facts.size !== undefined && file.size !== facts.size) {
    return `The size changed (${facts.size} → ${file.size} bytes).`;
  }

  if (file.size !== undefined && facts.size === undefined) {
    return "The file's size is now known; it has never been read.";
  }

  if (
    file.modifiedAt !== undefined &&
    facts.modifiedAt !== undefined &&
    Math.abs(file.modifiedAt - facts.modifiedAt) > tolerance
  ) {
    return "The modification time changed.";
  }

  if (file.modifiedAt !== undefined && facts.modifiedAt === undefined) {
    return "The modification time is now known; it has never been read.";
  }

  // A file written *after* the last probe, to the same size and timestamp — the
  // write is the only evidence, and it is enough.
  if (
    file.modifiedAt !== undefined &&
    file.size !== undefined &&
    file.modifiedAt > facts.probedAt + tolerance &&
    file.size === facts.size
  ) {
    return "The file was written after the last probe.";
  }

  return undefined;
}

/**
 * Pair new files with disappeared items, for the reorganisation case.
 *
 * See the header for why the match must be unique on both sides. The candidates
 * passed in are the files with no item at their path, and `unmatched` is the
 * items the walk did not find; both are consumed as pairs are made, so a third
 * identical file cannot be claimed twice. Whatever is left over is `added`.
 */
function matchMoves(
  candidates: readonly Candidate[],
  unmatched: Map<string, LibraryItem>,
): { moves: ScanChange[]; added: readonly Candidate[] } {
  if (candidates.length === 0 || unmatched.size === 0) {
    return { moves: [], added: candidates };
  }

  const goneByKey = bucketByFingerprint([...unmatched.values()], (item) => item.facts);
  const wantedByKey = bucketByFingerprint(candidates, (candidate) => candidate.file);
  const moves: ScanChange[] = [];
  const claimed = new Set<Candidate>();

  for (const [k, gone] of goneByKey) {
    const wanted = wantedByKey.get(k);
    // Not unique on either side means the evidence is ambiguous, and a wrong
    // move silently transfers one file's resume position to another.
    if (gone.length !== 1 || wanted === undefined || wanted.length !== 1) continue;

    const item = gone[0];
    const candidate = wanted[0];
    if (item === undefined || candidate === undefined) continue;

    unmatched.delete(item.id);
    claimed.add(candidate);
    moves.push({
      kind: "moved",
      location: candidate.canonical,
      item,
      file: candidate.file,
      previousId: item.id,
      reason: `The file moved from ${basenameOf(item)}; the size and timestamp are unchanged.`,
    });
  }

  return { moves, added: candidates.filter((candidate) => !claimed.has(candidate)) };
}

interface Candidate {
  readonly file: ScannedFile;
  readonly canonical: string;
}

/** Group by `(size, modifiedAt)`, skipping entries that lack either. */
function bucketByFingerprint<T>(
  values: readonly T[],
  fingerprint: (value: T) => { readonly size?: number; readonly modifiedAt?: number },
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const value of values) {
    const { size, modifiedAt } = fingerprint(value);
    if (size === undefined || modifiedAt === undefined) continue;
    const key = `${size}:${modifiedAt}`;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [value]);
    else bucket.push(value);
  }
  return buckets;
}

/** The old file's name, so a reason line names something without a full path. */
function basenameOf(item: LibraryItem): string {
  const segments = locationOf(item).split("/");
  return segments[segments.length - 1] || "its previous location";
}

function countChanges(changes: readonly ScanChange[]): ScanCounts {
  const counts = { added: 0, changed: 0, unchanged: 0, missing: 0, restored: 0, moved: 0 };
  for (const change of changes) counts[change.kind] += 1;
  return counts;
}

/** Whether a batch of changes requires any write at all. */
export function hasWorkToDo(diff: ScanDiff): boolean {
  return diff.changes.some((change) => change.kind !== "unchanged");
}
