/*
 * The now-playing panel.
 *
 * ## Everything on this screen is untrusted text (§66)
 *
 * Title, artist, album and the artwork URL all come out of the media file's own
 * tags, and a media file is a thing the user downloaded. §66 forbids reaching
 * for a raw-HTML escape hatch anywhere in this package, and this component is
 * the one most tempted: a title like `<b>Song</b>` looks like it *wants* to be
 * markup, and a "rich title" renderer is what somebody will propose.
 *
 * The answer is no, and the reason is not "it is only a title". A tag in an
 * `.mp3` is written by whoever produced the file; rendering it as markup turns
 * every track in a downloaded album into a place an attacker can put an `<img
 * onerror>` — and inside a Tauri WebView, whose origin can reach the filesystem
 * and the IPC bridge, that is not a cosmetic problem. So every one of these
 * fields is a plain React child: React escapes it, it becomes a text node, and
 * there is no path in this file by which a string reaches the DOM as HTML.
 * `music.test.tsx` asserts exactly that, with a literal payload rather than an
 * entity-encoded one — see the note on that test for why the distinction is the
 * whole point.
 *
 * ## Why the secondary line is built by a function
 *
 * `describeTrack` exists as an exported pure function rather than as inline JSX
 * because the interesting part is not rendering, it is *omission*: a track with
 * no album must not render a trailing " · ", and a track with no artist must not
 * render the word "undefined". Those are the two bugs every metadata line has,
 * they are invisible in a test that only ever supplies complete data, and they
 * are decided entirely by a string join. So the join is separated out and tested
 * against absent, blank and partial fields.
 */

import { cn } from "@luma/ui";

import { AlbumArt } from "./album-art";

import type { ComponentProps, ReactNode } from "react";

/**
 * What a title line says when the file has none.
 *
 * A dash rather than an empty element: an empty line collapses to nothing and
 * the panel then reads as a broken layout, while a dash reads as "the file did
 * not say", which is what happened. The same character `formatDuration` uses as
 * its placeholder, so the two agree about what "no value" looks like.
 */
export const UNTITLED_TRACK = "—";

/** What separates the parts of the secondary line. */
const SEPARATOR = " · ";

export interface TrackDescription {
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  /** The year, if the tags carried one. */
  readonly year?: number | undefined;
}

/**
 * `Artist · Album · 1997`, with the parts that are absent left out.
 *
 * A blank string counts as absent. Tags in the wild carry `artist: "   "` often
 * enough — a tagger that cleared a field by writing spaces instead of removing
 * it — and a line that renders "   · Album" has a visible hole in it that no
 * amount of looking at the component explains.
 *
 * A non-finite year is dropped for the same reason: `year: NaN` is what a
 * hand-edited tag or a bad parse produces, and "NaN" on screen is worse than
 * silence.
 */
export function describeTrack({ artist, album, year }: TrackDescription): string {
  const parts: string[] = [];
  if (present(artist)) parts.push(artist.trim());
  if (present(album)) parts.push(album.trim());
  if (year !== undefined && Number.isFinite(year)) parts.push(String(Math.trunc(year)));
  return parts.join(SEPARATOR);
}

function present(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "";
}

export interface NowPlayingProps extends Omit<ComponentProps<"div">, "title"> {
  /** The track title, exactly as the file's tags gave it. Untrusted. */
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly year?: number;
  readonly artworkSrc?: string;
  /** The text alternative for the artwork. Defaults to the album, then the title. */
  readonly artworkAlt?: string;
  /**
   * The element the title renders as. Defaults to a paragraph.
   *
   * The same reasoning as `EmptyState`'s `titleAs`, and the same default: the
   * level a heading belongs at is a property of where the panel is mounted — an
   * `h1` when it *is* the screen, an `h2` in a panel beside a queue — and a
   * component that guesses puts two `h1`s on one screen.
   */
  readonly titleAs?: "h1" | "h2" | "p";
  /** Transport buttons, a favourite toggle, a menu — whatever the app has. */
  readonly actions?: ReactNode;
}

export function NowPlaying({
  title,
  artist,
  album,
  year,
  artworkSrc,
  artworkAlt,
  titleAs: Title = "p",
  actions,
  className,
  ...props
}: NowPlayingProps) {
  const description = describeTrack({ artist, album, year });
  const hasTitle = present(title);
  const heading = hasTitle ? title : UNTITLED_TRACK;

  /*
   * The artwork's text alternative, and specifically *not* the heading.
   *
   * Falling back to `heading` looked natural and is wrong: for a track with no
   * title the heading is the em dash `UNTITLED_TRACK` stands for, and the
   * placeholder would then paint that dash as the cover's initial letter — the
   * "missing value" mark used as if it were a title. So the fallback chain stops
   * at the fields that are actually present and ends at `""`, which tells the
   * browser this image is decorative. That is the honest answer here: on this
   * screen the title heading is right below it, and a cover that announced
   * itself as well would have a screen reader read the track twice.
   */
  const artAlt = artworkAlt ?? (present(album) ? album : hasTitle ? title : "");

  return (
    <div
      {...props}
      data-slot="now-playing"
      className={cn("flex flex-col items-center gap-4 text-center", className)}
    >
      <AlbumArt src={artworkSrc} alt={artAlt} size="lg" />

      <div className="flex min-w-0 flex-col gap-1">
        <Title data-slot="now-playing-title" className="truncate text-lg font-medium text-text">
          {heading}
        </Title>

        {/* Rendered only when there is something to say. An empty paragraph is a
            real element with real line-height, and it would push the actions row
            down by a blank line for every track whose tags are bare. */}
        {description !== "" ? (
          <p data-slot="now-playing-description" className="truncate text-sm text-text-muted">
            {description}
          </p>
        ) : null}
      </div>

      {actions !== undefined ? (
        <div data-slot="now-playing-actions" className="flex items-center gap-2">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
