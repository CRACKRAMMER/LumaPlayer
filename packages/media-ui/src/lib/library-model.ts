/*
 * The library, as this package is allowed to see it.
 *
 * ## Why there is a model here and not an import
 *
 * `@luma/library-core` owns the library domain, and the brief's rule is that
 * these components "render its types; they do not implement its rules". The
 * obvious reading is `import type { LibraryItem } from "@luma/library-core"`.
 *
 * That import is not available: `eslint.config.js` puts `@luma/library-core` in
 * `NO_PLATFORM_IMPORTS` for `packages/media-ui/**`, on the grounds that this
 * package may understand media but must not know where storage lives, how the
 * app routes, or which platform it runs on. The rule is enforced by
 * `tests/architecture/boundaries.test.ts` and it is not negotiable from here.
 *
 * So the type is *structural* instead. `LibraryItemInput` below is the subset of
 * a real `LibraryItem` that a card can paint, and a real `LibraryItem` satisfies
 * it with no adapter and no cast — `metadata` is media-core's own
 * `MediaMetadata`, not a re-declaration, so the two cannot drift. What is
 * deliberately *not* here is any judgement about the library's state: whether an
 * item is resumable, finished, or worth offering to continue is library-core's
 * `isResumable` / `resumeOffer`, decided by whoever holds the progress row. This
 * module will not re-derive it (see `resume` on `LibraryItemView`), because a
 * second implementation of a rule is a second answer to the same question.
 *
 * ## What this module *does* own
 *
 * Everything between the domain and the pixel, which is where the bugs actually
 * are and which needs no DOM to test:
 *
 *  - what a title falls back to when the tag is empty,
 *  - how a duration, a size and a resolution become one readable line,
 *  - which of the four load states a screen is in, including the awkward one
 *    where a refresh is running over items that are already on screen,
 *  - how a flat item list becomes the rows a virtualised grid positions.
 *
 * Each of those is a pure function with a right answer, and each is tested as
 * one. A card component that computed any of them inline would need a render to
 * test a sentence.
 *
 * ## Untrusted text (§ 66)
 *
 * Every string on a view item — `title`, `subtitle`, `metaLabel` — comes from a
 * container a stranger produced, or from a filename on disk. Nothing here does
 * anything to them except pass them along as strings, which React escapes when
 * they are rendered. There is no `dangerouslySetInnerHTML` in this package, and
 * the same rule applies to the artwork URL: it is put on an `<img src>` and
 * nowhere else, never into a style, never into a handler.
 */

import { UNKNOWN_TIME, formatBytes, formatClock, formatResolution } from "@luma/shared";

import type { ContainerFormat, MediaMetadata } from "@luma/media-core";

/** The three kinds of thing a library holds. A project is not a file. */
export type LibraryItemKindView = "video" | "audio" | "image";

/**
 * The file facts a card paints.
 *
 * A structural subset of media-core's `MediaFacts`, which is what a real
 * `LibraryItem` carries. `hasArtwork` is here rather than derived from
 * `metadata.artwork` because the two disagree legitimately: a file can have an
 * embedded picture that the probe recorded and the artwork cache has not
 * extracted yet, and the card should draw its placeholder while the extraction
 * is pending rather than pretending the file has no cover.
 */
export interface LibraryFactsInput {
  /** Seconds. Absent for a live stream, which is what makes it live. */
  readonly duration?: number;
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
  readonly container?: ContainerFormat;
  readonly hasArtwork?: boolean;
}

/**
 * The part of a `LibraryItem` this package reads.
 *
 * Every field is `readonly` and none is optional except the two the domain also
 * treats as optional, so passing a real `LibraryItem` type-checks and passing a
 * hand-built object in a test does too.
 */
export interface LibraryItemInput {
  readonly id: string;
  readonly kind: LibraryItemKindView;
  readonly metadata: MediaMetadata;
  readonly facts: LibraryFactsInput;
  readonly favourite?: boolean;
  /** Set when a scan could not find the file. The row is still shown. */
  readonly missingAt?: number;
}

/**
 * How far into an item the user is, for the resume affordance.
 *
 * `fraction` is carried rather than recomputed from `position` because the
 * duration may be unknown — a live stream, or a probe that has not run — and a
 * fraction derived here from a missing duration would be a confident 0% over a
 * file the user is halfway through.
 */
export interface ResumeAffordance {
  /** Seconds into the media, for the label. */
  readonly position: number;
  /** 0–1, for the bar. */
  readonly fraction: number;
}

/** One item, ready to paint. Every string is renderable as-is. */
export interface LibraryItemView {
  readonly id: string;
  /** Never empty: falls back to the file's own name, then to a placeholder. */
  readonly title: string;
  /** Artist, album and year, assembled. Absent when the item has none. */
  readonly subtitle?: string;
  readonly kind: LibraryItemKindView;
  /** For a screen reader and for the corner of a card. Never empty. */
  readonly durationLabel: string;
  /** "1080p · 2.1 GB · MKV". Absent when there is nothing truthful to say. */
  readonly metaLabel?: string;
  readonly artworkUrl?: string;
  /**
   * The continue-watching affordance, or absent.
   *
   * **Supplied by the caller, never decided here.** Whether an item is
   * resumable depends on the completion threshold, the near-start window and
   * whether the item is finished — three library-core rules this package cannot
   * import and must not restate. A caller holding the progress row passes
   * `resumeOffer(progress, rules)`'s result straight through; an item whose
   * caller passed nothing gets no resume affordance, which is the honest
   * default (an item with no progress row is not resumable in any reading).
   */
  readonly resume?: ResumeAffordance;
  /** "Resume from 42:18". Present exactly when `resume` is. */
  readonly resumeLabel?: string;
  readonly favourite: boolean;
  /** The file could not be found by the last scan. */
  readonly missing: boolean;
}

/** Separator between metadata facts. A middle dot, spaced on both sides. */
const META_SEPARATOR = " · ";

/** What a card says when the container gave no title at all. */
const UNTITLED = "Untitled";

/**
 * Short names for the containers a user recognises by abbreviation.
 *
 * A full `Record` rather than a lookup with a fallback, on purpose: media-core
 * adds a container by widening `ContainerFormat`, and an exhaustive record makes
 * that a compile error here rather than a card that silently prints `"mpeg-ps"`
 * to a user. `unknown` maps to the empty string so it drops out of the metadata
 * line entirely — "unknown" on a card is noise dressed as information.
 */
const CONTAINER_LABELS: Readonly<Record<ContainerFormat, string>> = {
  mp4: "MP4",
  webm: "WebM",
  matroska: "MKV",
  mov: "MOV",
  "mpeg-ts": "TS",
  "mpeg-ps": "PS",
  ogg: "OGG",
  avi: "AVI",
  flv: "FLV",
  wav: "WAV",
  flac: "FLAC",
  mp3: "MP3",
  aac: "AAC",
  "ogg-audio": "OGG",
  hls: "HLS",
  dash: "DASH",
  unknown: "",
};

/**
 * The short name of a container, or `undefined` when it says nothing.
 *
 * Exported because the detail header shows the long form beside the item's other
 * facts and both call sites must agree on what a container is called.
 */
export function containerLabel(container: ContainerFormat | undefined): string | undefined {
  if (container === undefined) return undefined;
  return CONTAINER_LABELS[container] || undefined;
}

/**
 * The second line of a card: who made it, and when.
 *
 * The ` · ` join skips empty and whitespace-only tags rather than emitting a
 * dangling separator. A tag that is present but blank is common in files written
 * by taggers with nothing to say, and `"  · 1969"` on a card looks like a bug in
 * the player rather than a gap in the file.
 */
export function itemSubtitle(metadata: MediaMetadata): string | undefined {
  const parts: string[] = [];
  pushTag(parts, metadata.artist);
  // Only when it differs: a single-artist album would otherwise read
  // "Boards of Canada · Boards of Canada". The album-level artist exists for
  // compilations, and that is the case where saying it adds something.
  if (metadata.albumArtist !== undefined && metadata.albumArtist !== metadata.artist) {
    pushTag(parts, metadata.albumArtist);
  }
  pushTag(parts, metadata.album);
  if (metadata.year !== undefined && Number.isFinite(metadata.year)) {
    parts.push(String(metadata.year));
  }
  return parts.length === 0 ? undefined : parts.join(META_SEPARATOR);
}

function pushTag(parts: string[], value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed !== undefined && trimmed !== "") parts.push(trimmed);
}

/**
 * The facts line: what the file is, how big, in what.
 *
 * Ordered by what a user is choosing between when they read it — a resolution
 * answers "is this the good copy", a size answers "why is it slow", a container
 * answers "will it play". Facts that are unknown are omitted rather than shown
 * as a placeholder, because this line's job is to describe the file and an
 * absent fact has no description.
 */
export function itemMetaLabel(kind: LibraryItemKindView, facts: LibraryFactsInput): string | undefined {
  const parts: string[] = [];

  if (kind !== "audio") {
    const resolution = formatResolution(facts.width, facts.height);
    if (resolution !== undefined) parts.push(resolution);
  }

  const size = facts.size;
  if (size !== undefined && Number.isFinite(size)) parts.push(formatBytes(size));

  const container = containerLabel(facts.container);
  if (container !== undefined) parts.push(container);

  return parts.length === 0 ? undefined : parts.join(META_SEPARATOR);
}

/**
 * "Resume from 42:18".
 *
 * A clock reading rather than a percentage: "38%" does not tell the user whether
 * they are about to re-watch the scene they were in the middle of. The position
 * is formatted by `@luma/shared`'s `formatClock`, so a two-hour film reads
 * `1:42:18` here exactly as it does on the timeline.
 */
export function resumeLabel(resume: ResumeAffordance): string {
  return `Resume from ${formatClock(resume.position)}`;
}

/**
 * One item as a card renders it.
 *
 * `options.resume` is passed through untouched — see the note on
 * `LibraryItemView.resume` for why the decision is the caller's. `options`
 * exists as an object rather than a second positional argument because the next
 * thing a caller needs to inject (a translated label, a "new" badge threshold)
 * will be a key on it, and a growing argument list is how a function that was
 * obvious becomes one nobody calls correctly.
 *
 * Optional fields are written as `undefined` rather than omitted. Consumers
 * test them with `!== undefined`, which does not care, and the alternative —
 * building the object up by conditional spread — costs a helper and a cast
 * while making the returned shape differ between calls, which is the kind of
 * thing that only breaks a `JSON.stringify`-based cache later.
 */
export function libraryItemView(
  item: LibraryItemInput,
  options: { readonly resume?: ResumeAffordance } = {},
): LibraryItemView {
  const resume = options.resume;
  return {
    id: item.id,
    title: itemTitle(item),
    subtitle: itemSubtitle(item.metadata),
    kind: item.kind,
    durationLabel: itemDurationLabel(item.facts.duration),
    metaLabel: itemMetaLabel(item.kind, item.facts),
    artworkUrl: artworkUrl(item),
    resume,
    resumeLabel: resume === undefined ? undefined : resumeLabel(resume),
    favourite: item.favourite ?? false,
    missing: item.missingAt !== undefined,
  };
}

/**
 * The length of the item, as a clock reading.
 *
 * `formatClock` and not `formatDuration`: "1 hr 30 min" is the right register
 * for a dialog explaining how long a job will take, and the wrong one for a
 * badge in the corner of a cover, where every other player in the world writes
 * `1:30:00` and the width is fixed. An unknown duration renders `--:--` rather
 * than an empty badge, so a live stream's card is visibly "no length" instead of
 * looking like a card whose badge failed to load.
 */
function itemDurationLabel(duration: number | undefined): string {
  return duration === undefined ? UNKNOWN_TIME : formatClock(duration);
}

/**
 * The title to paint.
 *
 * media-core normalises a missing tag to the filename, so the fallback chain
 * here is documented as unreachable for a valid item and kept for the ones that
 * are not: a draft built by hand, or a row read back from storage that an older
 * version wrote before the normalisation existed. A card that rendered an empty
 * heading would be a card the user cannot identify or click with confidence.
 */
function itemTitle(item: LibraryItemInput): string {
  const raw = item.metadata.title?.trim();
  if (raw !== undefined && raw !== "") return raw;
  return UNTITLED;
}

/**
 * The artwork URL, when there is one to show.
 *
 * Guarded on `hasArtwork` as well as on the URL because the two are set at
 * different times: the probe records that a cover exists long before the
 * extraction writes it to the cache, and a card that keyed only off the URL
 * would show its placeholder during the gap with no way to tell "not yet" from
 * "never". A `url` that is present but blank is dropped rather than handed to
 * an `<img>`, which would request the current document and paint a broken
 * frame.
 */
function artworkUrl(item: LibraryItemInput): string | undefined {
  if (item.facts.hasArtwork === false) return undefined;
  const url = item.metadata.artwork?.url;
  if (url === undefined || url === "") return undefined;
  return url;
}

// --- Load state ------------------------------------------------------------

/**
 * What a library screen is showing.
 *
 * A discriminated union and not a set of booleans, because the combination
 * `loading && empty && error` is representable with flags and meaningless as a
 * screen. Every consumer switches on `status`, so the compiler catches the case
 * somebody forgot.
 */
export type LibraryLoadState<Item> =
  | { readonly status: "loading" }
  | { readonly status: "empty" }
  | { readonly status: "error"; readonly message: string; readonly retryable: boolean }
  | { readonly status: "ready"; readonly items: readonly Item[] };

/**
 * Turn the flags a data layer hands back into one state.
 *
 * The precedence is the whole point of this function and is worth stating,
 * because getting it wrong produces the two worst screens in a media app:
 *
 *  1. **An error wins over everything.** A scan that failed while a stale page
 *     of items is still in memory must say so; showing the stale items and
 *     swallowing the failure is how a user concludes the app lost their library.
 *  2. **A refresh is not a load.** `loading` with items already present stays
 *     `ready` — the items are still true and still clickable, and swapping a
 *     populated grid for a skeleton on every poll is a flicker the user reads as
 *     the app being broken. The distinction only survives because the caller
 *     passes the items it already has rather than clearing them.
 *  3. **`loading` beats `empty`**, so a first load shows a skeleton rather than
 *     "your library is empty" for the second before the data arrives.
 */
export function libraryState<Item>(
  items: readonly Item[],
  options: { readonly loading?: boolean; readonly error?: string } = {},
): LibraryLoadState<Item> {
  if (options.error !== undefined) {
    return { status: "error", message: options.error, retryable: true };
  }
  if (options.loading === true && items.length === 0) return { status: "loading" };
  if (items.length === 0) return { status: "empty" };
  return { status: "ready", items };
}

// --- Grid layout -----------------------------------------------------------

/** How the library is presented. */
export type LibraryPresentation = "grid" | "list";

/** Default cover columns at a comfortable window width. */
export const DEFAULT_GRID_COLUMNS = 5;

/** One row of a virtualised grid. */
export interface LibraryRow<Item> {
  readonly key: string;
  readonly items: readonly Item[];
  /**
   * Index of this row's first item in the flat list.
   *
   * Carried rather than recomputed as `rowIndex * columns` by the consumer: the
   * last row is short, and the arithmetic that is right for every other row is
   * wrong for exactly the one a person is most likely to be looking at when
   * something breaks.
   */
  readonly start: number;
}

/**
 * Chunk a flat item list into the rows a virtualised grid positions.
 *
 * `VirtualList` virtualises *rows* and knows nothing about columns, so the
 * grouping has to happen before it: a grid that handed the list its items one by
 * one and drew them with `grid-template-columns` would measure a row as one
 * card tall and scroll to the wrong place. Doing the arithmetic here also makes
 * it testable without a layout engine — jsdom has none, and "which items are on
 * row 7" is exactly the question that would otherwise need one.
 *
 * The row key is built from the first item's key and the row index, not from the
 * index alone: a row inserted above shifts every index, and an index-keyed list
 * would then reuse the old row's measured height for the new row's contents.
 */
export function rowsOf<Item>(
  items: readonly Item[],
  columns: number,
  getKey: (item: Item, index: number) => string,
): readonly LibraryRow<Item>[] {
  // A non-finite column count is not hypothetical: the usual source is a
  // measured container width divided by a card width, and a container that has
  // not been laid out yet measures zero. `Math.max(1, NaN)` is `NaN`, so an
  // unguarded `start += NaN` never advances and the loop runs until the tab
  // dies — a hang in a list renderer is the worst possible way to find this.
  const width = Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : DEFAULT_GRID_COLUMNS;

  const rows: LibraryRow<Item>[] = [];
  for (let start = 0; start < items.length; start += width) {
    const slice = items.slice(start, start + width);
    const first = slice[0];
    // Unreachable while `start < items.length`, but `noUncheckedIndexedAccess`
    // cannot know that and the key needs a real item to be built from.
    if (first === undefined) break;
    rows.push({ key: `${getKey(first, start)}#${rows.length}`, items: slice, start });
  }
  return rows;
}
