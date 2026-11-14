import { useEffect, useState } from "react";

import type { LibraryItem } from "@luma/library-core";
import { resolveTarget } from "@luma/media-core";
import type { MediaToolSourceInput } from "@luma/platform";

import type { LumaSession } from "./session";

const MAX_CONCURRENT_THUMBNAILS = 2;

function toToolInput(item: LibraryItem): MediaToolSourceInput | undefined {
  const resolved = resolveTarget(item.source);
  if (resolved.kind === "file") {
    return { path: resolved.path };
  }
  if (resolved.kind === "url") {
    return { url: resolved.url };
  }
  return undefined;
}

/**
 * Lazily resolves desktop-generated JPEG thumbnails for visible library items.
 * Returns a map from `LibraryItem.id` to an object URL backed by the fetched image bytes.
 */
export function useThumbnails(
  session: LumaSession,
  items: readonly LibraryItem[],
): ReadonlyMap<string, string> {
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(() => new Map());
  const thumbnailFn = session.platform.mediaTools.thumbnail;

  useEffect(() => {
    if (thumbnailFn === undefined || items.length === 0) return;

    let disposed = false;
    const createdUrls: string[] = [];
    const queue = items.filter((item) => item.kind !== "audio" && !thumbnails.has(item.id));
    if (queue.length === 0) return;

    let cursor = 0;
    async function worker(): Promise<void> {
      while (!disposed && cursor < queue.length) {
        const item = queue[cursor++];
        if (item === undefined) continue;
        const input = toToolInput(item);
        if (input === undefined || thumbnailFn === undefined) continue;

        try {
          const bytes = await thumbnailFn(input, { atSeconds: 5, width: 320 });
          if (disposed || bytes.byteLength === 0) continue;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy.buffer], { type: "image/jpeg" }));
          createdUrls.push(url);
          setThumbnails((prev) => {
            if (prev.has(item.id)) return prev;
            const next = new Map(prev);
            next.set(item.id, url);
            return next;
          });
        } catch {
          // Missing or undecodable item thumbnails fall back cleanly to card placeholders.
        }
      }
    }

    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_THUMBNAILS, queue.length) },
      () => worker(),
    );
    void Promise.all(workers);

    return () => {
      disposed = true;
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
    // Deliberately track items + thumbnailFn; existing cached ids stay valid across list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, thumbnailFn]);

  return thumbnails;
}
