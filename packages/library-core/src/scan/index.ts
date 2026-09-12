/**
 * Scanning: the change-detection rules, the progress the UI renders, and the
 * scanner that drives both (§ 二十九, § 五十–五十一).
 *
 * The split matters for testing: `scan-diff.ts` is pure — files and items in,
 * changes out, no repository and no clock — so the interesting question ("what
 * makes a file changed?") is answered by a function a test can call directly.
 * `scanner.ts` is the part that has to talk to a repository and a filesystem, and
 * it delegates every decision it can back to the pure modules.
 */

export { DEFAULT_MTIME_TOLERANCE_MS, diffScan, hasWorkToDo } from "./scan-diff";
export type {
  ScanChange,
  ScanChangeKind,
  ScanCounts,
  ScanDiff,
  ScanDiffInput,
  ScannedFile,
} from "./scan-diff";

export {
  EMPTY_SCAN_COUNTS,
  SCAN_MODES,
  SCAN_STATES,
  ScanStatus,
  createScanProgress,
  describeCounts,
  isCancellable,
  scanBannerText,
  scanFraction,
  scanOutcomeText,
} from "./scan-state";
export type { ScanMode, ScanProgress, ScanProgressInit, ScanState } from "./scan-state";

export { LibraryScanner } from "./scanner";
export type {
  EnumeratorPort,
  LibraryScannerOptions,
  ProberPort,
  ScanFileFailure,
  ScanRequest,
  ScanResult,
} from "./scanner";
