/**
 * `@luma/platform` — the adapter contract, its sub-contracts, and the security
 * helpers that go with them.
 *
 * ## Why the backends are not re-exported here
 *
 * `package.json` publishes four entry points — `.` (this file), `./web`,
 * `./memory` and `./desktop` — and this one deliberately re-exports none of
 * them. `sideEffects: false` and a bundler mean an app that imports `@luma/platform`
 * for the *type* should not thereby pull in a browser's IndexedDB code, a
 * `showDirectoryPicker` call or a Tauri import; the backend is chosen by the app
 * at its entry point and imported by path. That is also why the barrel is types
 * and pure helpers only.
 *
 * ## What is here
 *
 *  - `adapter.ts` — `PlatformAdapter`, `PlatformCapabilities`, `ScanningPorts`,
 *    `PlatformDiagnostics`: the one thing every package above receives.
 *  - `contracts/*` — the six halves of it, each with the reasoning for its shape.
 *  - `security/*` — the URL, path and size guards. They are exported because a
 *    *caller* has to be able to run the same guard before handing an untrusted
 *    string to the adapter: a subtitle export path, a link from a settings
 *    field. A guard that only the backend can reach is a guard the app
 *    re-implements, and the second implementation is the one with the bug.
 */

// --- The adapter contract --------------------------------------------------

export type {
  FolderAccessState,
  LocalFolderAccessContract,
  PlatformAdapter,
  PlatformCapabilities,
  PlatformDiagnostics,
  PlatformKind,
  ScanningPorts,
} from "./adapter";

// --- The sub-contracts -----------------------------------------------------

export type {
  ConfirmOptions,
  DialogContract,
  DialogFilter,
  PickedDirectory,
  PickedFile,
  PickedPlaylist,
  PickedSubtitle,
  PickFilesOptions,
  SaveTextOptions,
} from "./contracts/dialogs";
export type {
  DragDropContract,
  DropPayload,
  DropRejectionReason,
  DropTargetKind,
  RejectedDrop,
} from "./contracts/drag-drop";
export { DROP_REJECTION_REASONS } from "./contracts/drag-drop";
export { MEDIA_TOOLS } from "./contracts/media-tools";
export type {
  MediaJobEvent,
  MediaJobHandle,
  MediaToolName,
  MediaToolSourceInput,
  MediaToolsContract,
  ProbeEngine,
  RemuxContainer,
  TranscodePreset,
} from "./contracts/media-tools";
export type {
  MpvAvailability,
  MpvChapter,
  MpvCommand,
  MpvContract,
  MpvEvent,
  MpvLoadSource,
  MpvSnapshot,
  MpvTrack,
  MpvViewport,
} from "./contracts/mpv";
export { isStorageError, storageUnsupported, toStorageError } from "./contracts/storage";
export { STORAGE_FAILURE_KINDS, StorageError } from "./contracts/storage";
export type {
  StorageContract,
  StorageErrorOptions,
  StorageEstimate,
  StorageFailureKind,
  StorageKind,
} from "./contracts/storage";
export { UnsupportedOperationError } from "./contracts/system";
export type {
  LaunchContract,
  LaunchLocation,
  MediaControlCommand,
  MediaControlsContract,
  NotificationRequest,
  NowPlayingState,
  PathsContract,
  PlatformInfo,
  PlatformOs,
  SystemContract,
  WindowContract,
} from "./contracts/system";

// --- Security guards -------------------------------------------------------

export { SECURITY_REFUSAL_REASONS, SecurityRefusal, isSecurityRefusal } from "./security/refusal";
export type { SecurityRefusalOptions, SecurityRefusalReason } from "./security/refusal";
export { assertExternalLink, classifyExternalLocation, NETWORK_SCHEMES, redactedLocation } from "./security/url";
export type { ParsedLocation } from "./security/url";
export {
  assertRevealablePath,
  isAbsoluteFilesystemPath,
  isSinglePathSegment,
  joinLibraryLocation,
} from "./security/paths";
export {
  MAX_PLAYLIST_BYTES,
  MAX_SUBTITLE_BYTES,
  SNIFF_BYTES,
  readBytesCapped,
  readTextCapped,
} from "./security/limits";
export type { ByteSource } from "./security/limits";
