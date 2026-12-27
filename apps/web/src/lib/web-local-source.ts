import { isMediaError, MediaError } from "@luma/media-core";
import type { PlatformAdapter } from "@luma/platform";
import type { LocalSourceResolver } from "@luma/player-core";

export const FOLDER_PERMISSION_PROMPT_REASON = "folder-permission-prompt";

/** Check saved handles without prompting or reading the media contents. */
export async function replayableFileHandles(
  platform: PlatformAdapter,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const folders = platform.localFolders;
  const available = new Set<string>();
  if (folders?.resolveFileHandle === undefined) return available;
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        const state = await folders.fileHandleAccessState?.(id);
        // A prompt can be recovered by the user's next click. WebView may
        // still report "granted" for a picker URI that expired on restart.
        if (state === "denied" || state === "missing") return;
        if (state === "prompt" || (await folders.resolveFileHandle?.(id))) {
          available.add(id);
        }
      } catch {
        // One inaccessible file must not hide the rest of the queue or history.
      }
    }),
  );
  return available;
}

export function isFolderPermissionPromptError(error: unknown): error is MediaError {
  return (
    isMediaError(error) &&
    error.kind === "permission" &&
    error.details?.["reason"] === FOLDER_PERMISSION_PROMPT_REASON
  );
}

/**
 * Resolves File System Access directory-root paths (`/@luma-fsa/...`) and
 * persisted single-file handles (`handle:...`) in the browser directly into
 * `File` objects so `WebPlaybackEngine` owns object-URL creation and revocation
 * without leaks.
 *
 * Checks handle permission state BEFORE attempting to read the handle so a
 * browser's `NotAllowedError` after reload always surfaces as a typed retryable
 * `MediaError("permission")` with a one-click permission recovery prompt.
 */
export function createWebLocalSourceResolver(platform: PlatformAdapter): LocalSourceResolver {
  return async (source) => {
    const folders = platform.localFolders;
    if (folders === undefined) return undefined;

    if (source.kind === "handle" && source.id.startsWith("handle:")) {
      if (folders.fileHandleAccessState !== undefined) {
        const state = await folders.fileHandleAccessState(source.id);
        if (state === "prompt") {
          throw new MediaError(
            "permission",
            "File permission is required to play this file. Grant access to continue.",
            {
              retryable: true,
              details: {
                reason: FOLDER_PERMISSION_PROMPT_REASON,
                location: source.id,
                handleId: source.id,
              },
            },
          );
        }
        if (state === "denied") {
          throw new MediaError(
            "permission",
            "File access was denied. Re-open the file directly.",
            {
              retryable: false,
              details: { reason: "folder-permission-denied", location: source.id },
            },
          );
        }
      }

      if (folders.resolveFileHandle !== undefined) {
        const file = await folders.resolveFileHandle(source.id);
        if (file !== undefined) return file;
      }

      throw new MediaError(
        "file-not-found",
        "File access expired or the file was moved. Open the file again.",
        {
          retryable: false,
          details: { reason: "folder-handle-missing", location: source.id },
        },
      );
    }

    if (source.kind !== "file") return undefined;

    const state = await folders.accessState(source.path);
    if (state === "prompt") {
      throw new MediaError(
        "permission",
        "Folder permission is required to play this file. Grant folder access to continue.",
        {
          retryable: true,
          details: { reason: FOLDER_PERMISSION_PROMPT_REASON, location: source.path },
        },
      );
    }
    if (state === "denied") {
      throw new MediaError(
        "permission",
        "Folder access was denied. Re-add the folder or open the file directly.",
        {
          retryable: false,
          details: { reason: "folder-permission-denied", location: source.path },
        },
      );
    }

    const file = await folders.resolveFile(source.path);
    if (file !== undefined) return file;

    if (source.path.startsWith("/@luma-fsa/")) {
      throw new MediaError(
        "file-not-found",
        "Folder access expired or the file is no longer in that folder. Re-add the folder or open the file directly.",
        {
          retryable: false,
          details: { reason: "folder-handle-missing", location: source.path },
        },
      );
    }
    return undefined;
  };
}
