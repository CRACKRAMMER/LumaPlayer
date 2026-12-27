import { useState } from "react";

import { cn } from "@luma/ui";

import { FilmIcon, ImageIcon, MusicIcon } from "./icons";

export interface MediaThumbnailProps {
  readonly src?: string;
  readonly isAudio: boolean;
  readonly isImage?: boolean;
  readonly className?: string;
  readonly iconClassName?: string;
}

/**
 * Displays a media thumbnail with loading placeholder shimmer and graceful
 * `onError` fallback so broken or evicted URLs never leave broken image boxes.
 */
export function MediaThumbnail({
  src,
  isAudio,
  isImage = false,
  className,
  iconClassName = "size-8",
}: MediaThumbnailProps) {
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const [loadedSrc, setLoadedSrc] = useState<string | undefined>(undefined);

  const usable = src !== undefined && src !== "" && failedSrc !== src;
  const loaded = usable && loadedSrc === src;

  if (!usable) {
    return (
      <div className="flex h-full w-full items-center justify-center text-text-muted/60">
        {isImage ? (
          <ImageIcon className={iconClassName} />
        ) : isAudio ? (
          <MusicIcon className={iconClassName} />
        ) : (
          <FilmIcon className={iconClassName} />
        )}
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      {!loaded ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 animate-pulse bg-surface-elevated motion-reduce:animate-none"
        />
      ) : null}
      <img
        src={src}
        alt=""
        loading="lazy"
        onLoad={() => setLoadedSrc(src)}
        onError={() => setFailedSrc(src)}
        className={cn(
          "h-full w-full object-cover transition-opacity duration-(--motion-normal)",
          loaded ? "opacity-100" : "opacity-0",
          className,
        )}
      />
    </div>
  );
}
