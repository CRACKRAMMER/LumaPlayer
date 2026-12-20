import { useEffect, useRef, useState } from "react";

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
  const tools = session.platform.mediaTools;
  const cache = useRef(new Map<string, string>());
  useEffect(() => {
    const urls = cache.current;
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const thumbnailFn = tools.thumbnail;
    if (!thumbnailFn || !tools.available.includes("ffmpeg")) return;
    const ids = new Set(items.map(item => item.id));
    for (const [id, url] of cache.current) {
      if (!ids.has(id)) {
        URL.revokeObjectURL(url);
        cache.current.delete(id);
      }
    }

    let disposed = false;

    const queue = items.filter((item) => item.kind !== "audio" && !cache.current.has(item.id));
    if (queue.length === 0) return;

    let cursor = 0;
    async function worker(): Promise<void> {
      while (!disposed && cursor < queue.length) {
        const item = queue[cursor++];
        if (item === undefined) continue;
        const input = toToolInput(item);
        if (input === undefined || thumbnailFn === undefined) continue;

        try {
          const bytes = await thumbnailFn.call(tools, input, { atSeconds: 5, width: 320 });
          if (disposed || bytes.byteLength === 0) continue;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(new Blob([copy.buffer], { type: "image/jpeg" }));
          cache.current.set(item.id, url);
          setThumbnails(new Map(cache.current));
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
    };
  }, [items, tools]);

  return thumbnails;
}
