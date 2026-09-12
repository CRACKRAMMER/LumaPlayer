/*
 * Album artwork.
 *
 * ## The threat model (§66), because this is the one component here that loads
 * ## something the user did not choose
 *
 * Every other surface in `src/audio` and `src/music` *renders* untrusted
 * metadata; this one *fetches* it. A cover-art URL comes out of the media
 * file's own tags — an `.mp3`'s `APIC` frame, a `.mkv`'s attachment — and a
 * downloaded file's tags are written by whoever made the file. Two concrete
 * attacks, and the fix for each:
 *
 *  1. **A URL that is not an image, and that does something when loaded.**
 *     `javascript:` is inert in an `<img src>` in a modern browser, but this
 *     package's components also run inside a Tauri WebView whose origin can
 *     reach the local filesystem and the IPC bridge, and "inert in Chrome 2026"
 *     is not a security property — it is a statement about one browser version.
 *     Fix: `safeArtworkUrl` refuses a short denylist of schemes outright and
 *     renders the placeholder instead. See its comment for why the check is a
 *     denylist and not an allowlist.
 *
 *  2. **A URL smuggled into CSS.** The obvious way to paint artwork is
 *     `style={{ backgroundImage: `url(${src})` }}`, and it is the wrong way:
 *     that string is not escaped by React and a URL containing `)` and `;` can
 *     close the `url()` and open its own declaration — the §68 CSS-injection
 *     attack, arriving through a different door than a subtitle override tag.
 *     Fix: artwork is *always* an `<img src>`, which React escapes as an
 *     attribute value and which the browser parses under its own URL rules.
 *     There is no `url()`, no `background-image` and no `style` URL anywhere in
 *     this package.
 *
 * ## Loading and failure without a layout engine
 *
 * The placeholder is a sibling *under* the image rather than something an
 * `onLoad` handler swaps out. That is what makes the loading state free: while
 * the bytes are in flight the `<img>` paints nothing and the placeholder shows
 * through, and when they arrive the image covers it. Only the *failure* state
 * needs a flag, and it is derived from the `src` it applies to rather than reset
 * in an effect — a new album must not inherit the last album's failure.
 */

import { useState } from "react";

import { cn } from "@luma/ui";

import type { ComponentProps } from "react";

/**
 * Schemes that are never artwork.
 *
 * A **denylist rather than an allowlist**, and the choice is deliberate. An
 * allowlist (`https:`, `data:image/`) is the more obvious guard and it would be
 * wrong here: this package is not allowed to know how the app stores its
 * library, and the honest set of schemes for a local cover is
 * `file:`, `asset:`, `tauri:`, `blob:`, a bare relative path, and whatever the
 * next platform adapter introduces. An allowlist that does not know about
 * `asset:` does not fail loudly — it silently replaces every album cover in a
 * packaged desktop build with a placeholder, which is a bug nobody would trace
 * back to a security guard.
 *
 * So the guard refuses the two schemes that exist only to execute, plus
 * `data:text/html`, which is HTML wearing an image's clothes. Everything else
 * passes through to the browser's own URL parser — and the element it lands in
 * is an `<img>`, which is not a script context for any of them.
 */
const UNSAFE_ARTWORK_URL = /^(?:javascript|vbscript):|^data:text\/html/i;

/**
 * The end of the C0 control range, and DEL, which is the one character that
 * follows it and that C0's range does not cover.
 *
 * Named rather than written as a `\u0000-\u001f` character class, which is the
 * obvious spelling and which eslint rejects under `no-control-regex`. That rule
 * exists for a reason worth keeping: a class built from characters that render
 * as nothing is a rule nobody can read or review. Two named bounds say the same
 * thing in a form a reader can check by eye.
 */
const LAST_CONTROL_CODE_POINT = 0x1f;
const DELETE_CODE_POINT = 0x7f;

/**
 * Control characters, which a scheme check can be walked around with.
 *
 * `java\tscript:alert(1)` is the textbook bypass: the browser strips ASCII
 * whitespace and control characters from a URL before resolving it, so a test
 * against the raw string sees `java` and a scheme it does not recognise, while
 * the browser sees `javascript:`. The string is therefore normalised for the
 * *test* — and the original is what gets returned, so a URL that fails is
 * dropped rather than quietly rewritten into a different URL.
 */
function stripControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    // Unreachable for a `for...of` walk, which yields whole code points and
    // never an unpaired surrogate — but `codePointAt` is typed as optional, so
    // this is what tells the compiler the comparison below is between numbers.
    // Dropping the character is the fail-closed reading of a value that cannot
    // occur.
    if (codePoint === undefined) continue;
    if (codePoint <= LAST_CONTROL_CODE_POINT || codePoint === DELETE_CODE_POINT) continue;
    result += character;
  }
  return result;
}

/**
 * A URL safe to put in an `<img src>`, or `undefined` to show the placeholder.
 *
 * Returns `undefined` for the empty string as well as for a dangerous scheme: an
 * empty `src` makes a browser re-request the *current document*, which is both a
 * pointless round trip and, in a desktop WebView, a request the app did not
 * make.
 */
export function safeArtworkUrl(src: string | undefined): string | undefined {
  if (src === undefined) return undefined;

  const trimmed = src.trim();
  if (trimmed === "") return undefined;
  if (UNSAFE_ARTWORK_URL.test(stripControlCharacters(trimmed))) return undefined;

  return trimmed;
}

/**
 * Artwork sizes.
 *
 * Named rather than responsive because the three uses are structurally
 * different, not fluid: a row thumbnail, a grid tile, and the hero image of a
 * now-playing screen. A component that sized itself from its container would
 * need a container query for each, and get the row thumbnail wrong in a narrow
 * sidebar.
 */
const SIZE: Record<AlbumArtSize, string> = {
  sm: "size-10",
  md: "size-32",
  lg: "size-56",
};

export type AlbumArtSize = "sm" | "md" | "lg";

export interface AlbumArtProps extends Omit<ComponentProps<"div">, "children"> {
  /** Where the art is. A relative path, an app URL, or absent. */
  readonly src?: string;
  /**
   * The text alternative.
   *
   * Defaults to `""` — decorative — which is correct when the art sits beside
   * the album's own name, as it does in the bar and on the now-playing screen.
   * Pass the album name when the art is the only thing naming it, which is the
   * case in a grid tile.
   */
  readonly alt?: string;
  readonly size?: AlbumArtSize;
  /**
   * Whether the art is square-cornered.
   *
   * Album art is `rounded-panel` by default; a film poster or a video thumbnail
   * in the same slot asks for the same treatment, so this exists for the one
   * caller that wants a circle — an artist avatar.
   */
  readonly shape?: "panel" | "circle";
}

export function AlbumArt({
  src,
  alt = "",
  size = "md",
  shape = "panel",
  className,
  ...props
}: AlbumArtProps) {
  const safe = safeArtworkUrl(src);
  // Which `src` failed, rather than a bare boolean: a failure belongs to one
  // URL, and `failed && failedSrc === safe` is how a component clears it when
  // the album changes without an effect that would paint one frame of the
  // previous cover's placeholder.
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined);
  const failed = safe !== undefined && failedSrc === safe;

  return (
    <div
      {...props}
      data-slot="album-art"
      data-size={size}
      data-failed={failed ? "true" : undefined}
      className={cn(
        "relative shrink-0 overflow-hidden bg-surface-elevated",
        shape === "circle" ? "rounded-pill" : "rounded-panel",
        SIZE[size],
        className,
      )}
    >
      {/* Underneath, always: it is the loading state and the no-artwork state at
          once, and neither needs a flag. `aria-hidden` because it is a picture
          of nothing — the accessible name belongs to the `<img>` that replaces
          it, and a decorative initial read out beside the album title is noise. */}
      <span
        aria-hidden="true"
        data-slot="album-art-placeholder"
        className="absolute inset-0 flex items-center justify-center text-text-subtle select-none"
      >
        {firstGrapheme(alt)}
      </span>

      {safe !== undefined && !failed ? (
        <img
          src={safe}
          alt={alt}
          data-slot="album-art-image"
          className="absolute inset-0 size-full object-cover"
          // `onError` and not a `try`/`catch`: a failed image load is reported to
          // the element, not thrown at the caller. The flag is set from the
          // event rather than swallowed, so a broken cover is a visible
          // placeholder instead of a blank square nobody can explain.
          onError={() => setFailedSrc(safe)}
        />
      ) : null}
    </div>
  );
}

/**
 * The first character of a label, for the placeholder.
 *
 * `Array.from` rather than `alt[0]`: indexing a string returns a UTF-16 code
 * unit, so an album whose name starts with an emoji or a CJK extension
 * character would put half a surrogate pair on screen — a replacement
 * character, which looks like a bug in the app rather than a missing cover.
 * `toLocaleUpperCase` rather than `toUpperCase` because the latter is
 * locale-blind and turns a Turkish "i" into an "I" the user does not recognise.
 */
function firstGrapheme(label: string): string {
  for (const character of label) {
    const trimmed = character.trim();
    if (trimmed !== "") return trimmed.toLocaleUpperCase();
  }
  return "";
}
