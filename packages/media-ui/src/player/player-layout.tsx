import type { CSSProperties, ReactNode } from "react";

import { cn } from "@luma/ui";

/** A layout only arranges slots. The app owns the media element and its state. */
export type PlayerLayoutPreset = "listening" | "theater";

export interface PlayerLayoutProps {
  readonly preset: PlayerLayoutPreset;
  readonly media: ReactNode;
  readonly metadata: ReactNode;
  readonly transport: ReactNode;
  readonly secondary?: ReactNode;
  /** Percentage of the available width used by the media column on wide screens. */
  readonly mediaWidth?: number;
  readonly className?: string;
}

export function PlayerLayout({
  preset,
  media,
  metadata,
  transport,
  secondary,
  mediaWidth = 58,
  className,
}: PlayerLayoutProps) {
  const width = Math.min(75, Math.max(40, mediaWidth));
  return (
    <section
      data-slot="player-layout"
      data-preset={preset}
      data-secondary={secondary === undefined ? "false" : "true"}
      className={cn("luma-player-layout", className)}
      style={{ "--luma-media-width": `${width}%` } as CSSProperties}
    >
      <div data-slot="player-layout-media" className="luma-player-layout__media">
        {media}
      </div>
      <div data-slot="player-layout-metadata" className="luma-player-layout__metadata">
        {metadata}
      </div>
      <div data-slot="player-layout-transport" className="luma-player-layout__transport">
        {transport}
      </div>
      {secondary === undefined ? null : (
        <div data-slot="player-layout-secondary" className="luma-player-layout__secondary">
          {secondary}
        </div>
      )}
    </section>
  );
}
