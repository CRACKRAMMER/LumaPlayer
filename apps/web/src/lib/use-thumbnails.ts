import { useEffect, useState } from "react";

import type { LibraryItem } from "@luma/library-core";
import { resolveTarget } from "@luma/media-core";
import type { MediaToolSourceInput } from "@luma/platform";

import type { LumaSession } from "./session";

const MAX_CONCURRENT_THUMBNAILS = 2;

function toLocalToolInput(item: LibraryItem): MediaToolSourceInput | undefined {
  const resolved = resolveTarget(item.source);
  // Never spawn FFmpeg on remote HTTP/HTTPS URLs from a grid render.
  if (resolved.kind === "file" && resolved.path.trim() !== "") {
    return { path: resolved.path };
  }
  return undefined;
}

/**
 * Lazily resolves desktop-generated JPEG thumbnails (and audio cover art) for
 * visible local library items using the session-scoped LRU thumbnail cache.
 * Batches React updates to avoid thrashing renders while workers complete.
 */
export function useThumbnails(
  session: LumaSession,
  items: readonly LibraryItem[],
): ReadonlyMap<string, string> {
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(() =>
    session.thumbnails.snapshot(),
  );
  const tools = session.platform.mediaTools;
  const cache = session.thumbnails;
  const resolveLocal = session.resolveLocalSource;

  useEffect(() => {
    const thumbnailFn = tools.thumbnail;
    const hasFfmpeg = thumbnailFn !== undefined && tools.available.includes("ffmpeg");
    if (!hasFfmpeg && resolveLocal === undefined) return;

    let disposed = false;
    let flushHandle: ReturnType<typeof setTimeout> | undefined;

    const scheduleFlush = (): void => {
      if (disposed || flushHandle !== undefined) return;
      flushHandle = setTimeout(() => {
        flushHandle = undefined;
        if (!disposed) {
          setThumbnails(cache.snapshot());
        }
      }, 60);
    };

    const queue = items.filter((item) => {
      if (cache.has(item.id) || cache.hasFailed(item.id)) return false;
      if (item.kind === "image") {
        const resolved = resolveTarget(item.source);
        if (resolved.kind === "file") {
          return hasFfmpeg || resolveLocal !== undefined;
        }
        return false;
      }
      if (!hasFfmpeg) return false;
      if (item.kind === "audio" && item.facts.hasArtwork === false) return false;
      return toLocalToolInput(item) !== undefined;
    });

    if (queue.length === 0) {
      // Ensure snapshot reflects any previously cached entries for newly shown items.
      const hasAnyCached = items.some((item) => cache.has(item.id));
      if (hasAnyCached) {
        scheduleFlush();
      }
      return () => {
        disposed = true;
        if (flushHandle !== undefined) clearTimeout(flushHandle);
      };
    }

    let cursor = 0;
    async function worker(): Promise<void> {
      while (!disposed && cursor < queue.length) {
        const item = queue[cursor++];
        if (item === undefined) continue;
        const input = toLocalToolInput(item);

        // Try FFmpeg resized thumbnail first when available (keeps memory tiny for large photos).
        if (hasFfmpeg && input !== undefined && thumbnailFn !== undefined) {
          try {
            const bytes = await thumbnailFn.call(tools, input, {
              atSeconds: item.kind === "audio" || item.kind === "image" ? 0 : 5,
              width: 320,
            });
            if (disposed) continue;
            if (bytes.byteLength > 0) {
              const copy = new Uint8Array(bytes.byteLength);
              copy.set(bytes);
              const url = URL.createObjectURL(new Blob([copy.buffer], { type: "image/jpeg" }));
              if (disposed) {
                URL.revokeObjectURL(url);
                continue;
              }
              cache.set(item.id, url);
              scheduleFlush();
              continue;
            }
          } catch {
            // Images can still fall back to direct local source preview below.
          }
        }

        // Direct image preview fallback (Web FSA folders or Desktop without FFmpeg / unsupported codec).
        if (item.kind === "image" && resolveLocal !== undefined) {
          const resolved = resolveTarget(item.source);
          if (resolved.kind === "file" || resolved.kind === "handle") {
            try {
              const direct = await resolveLocal(resolved);
              if (disposed) continue;
              if (direct !== undefined) {
                const url = typeof direct === "string" ? direct : URL.createObjectURL(direct);
                if (disposed) {
                  if (url.startsWith("blob:")) URL.revokeObjectURL(url);
                  continue;
                }
                cache.set(item.id, url);
                scheduleFlush();
                continue;
              }
            } catch {
              // Fall through to markFailed.
            }
          }
        }

        cache.markFailed(item.id);
      }
    }

    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_THUMBNAILS, queue.length) },
      () => worker(),
    );
    void Promise.all(workers);

    return () => {
      disposed = true;
      if (flushHandle !== undefined) clearTimeout(flushHandle);
    };
  }, [cache, items, resolveLocal, tools]);

  return thumbnails;
}
