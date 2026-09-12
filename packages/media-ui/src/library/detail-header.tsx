/*
 * The header of an item's detail screen.
 *
 * ## What it is not
 *
 * It is not clickable. A header that acts like a card is a header the user
 * clicks by accident while reaching for the play button underneath it, so the
 * only interactive things here are the ones the caller passes in — the action
 * row and the cover's overlay. This is the one surface in `src/library/` that
 * does not use `ItemActionShell`, and that is the whole reason it does not.
 *
 * ## The trust boundary, again
 *
 * The title, the album/artist line and the facts line are all strings a
 * container supplied (§ 66). They are React children and nothing else: no
 * `dangerouslySetInnerHTML`, no interpolation into a style, no URL built from
 * them. The artwork URL is the one value that becomes an attribute, and it goes
 * on an `<img src>` — an `<img>` cannot execute the way a `<script>` or an
 * `onerror` on injected markup can, which is why an artwork URL is the one piece
 * of metadata this package is willing to turn into an attribute at all.
 *
 * ## Why the missing-file case is not an error state
 *
 * A library on an unmounted drive is a normal, recoverable situation: the row
 * stays so that progress, favourites and playlist entries still point at
 * something, and the file comes back when the drive does. So the header says so
 * in words beside the title rather than replacing the screen with a failure —
 * the user can still read what the item was, and still remove it if they want
 * to.
 */

import { cn } from "@luma/ui";

import { ArtworkPlaceholder } from "./poster-card";

import type { ComponentProps, ReactNode } from "react";
import type { LibraryItemView } from "../lib/library-model";

export interface LibraryDetailHeaderProps extends Omit<ComponentProps<"header">, "children"> {
  readonly item: LibraryItemView;
  /**
   * The header's actions — Play, Resume, Add to playlist.
   *
   * A node rather than a list of button descriptions, because the honest answer
   * differs per screen and the difference is not cosmetic: a video's primary
   * action resumes from a position, an image's opens a viewer, an item on a
   * missing drive has no primary action at all.
   */
  readonly actions?: ReactNode;
  /** An overlay on the cover — an edit control, a favourite toggle. */
  readonly overlay?: ReactNode;
  /** Extra content under the facts line: a description, a track listing. */
  readonly children?: ReactNode;
}

export function LibraryDetailHeader({
  item,
  actions,
  overlay,
  children,
  className,
  ...props
}: LibraryDetailHeaderProps) {
  return (
    <header {...props} className={cn("flex flex-col gap-4 sm:flex-row sm:gap-6", className)}>
      <div className="relative w-40 shrink-0 overflow-hidden rounded-panel bg-surface-hover sm:w-48">
        <div className="aspect-2/3 w-full">
          {item.artworkUrl === undefined ? (
            <ArtworkPlaceholder kind={item.kind} />
          ) : (
            <img
              // Empty alt, like the card: the title is the `h1` immediately
              // beside this image in the same header.
              alt=""
              src={item.artworkUrl}
              className="size-full object-cover"
            />
          )}
        </div>
        {overlay}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h1 className="text-xl font-semibold text-text">{item.title}</h1>

        {item.subtitle !== undefined && (
          <p className="text-sm text-text-muted">{item.subtitle}</p>
        )}

        {item.metaLabel !== undefined && (
          <p className="text-sm text-text-subtle">{item.metaLabel}</p>
        )}

        <p className="text-sm text-text-muted tabular-nums">{item.durationLabel}</p>

        {item.missing && (
          <p className="text-sm text-danger">
            The last scan could not find this file. It is still in your library, with its
            progress and any playlists it is in, so it will come back if the file does.
          </p>
        )}

        {actions !== undefined && <div className="flex flex-wrap items-center gap-2">{actions}</div>}

        {children}
      </div>
    </header>
  );
}
