/**
 * The transport glyphs, drawn here rather than imported.
 *
 * ## Why this file exists at all
 *
 * `@luma/ui` ships `IconButton`, which is `Button` plus an icon plus a name that
 * cannot be forgotten — and it types its `icon` prop as `lucide-react`'s
 * `LucideIcon`. This package does not depend on `lucide-react` (`package.json`
 * lists `@luma/ui`, which *uses* it, not the library itself), so the type is not
 * importable from here and a component cannot be passed to `IconButton` without
 * reaching into a dependency this package does not declare.
 *
 * The alternatives were worse than drawing fifteen glyphs:
 *
 *  - **Importing `lucide-react` anyway.** It is not resolvable from this
 *    package's `node_modules`, so the import fails at build time. Declaring it
 *    would be editing a manifest this half of the package was told not to touch.
 *  - **Casting a hand-written component to `LucideIcon`.** The cast would be a
 *    lie about a structural type this package cannot see, and it would break
 *    silently the day the design system upgrades the icon library.
 *  - **Text labels instead of icons.** "Play" and "Pause" in a transport bar
 *    beside a timeline is not the product.
 *
 * So the buttons in `src/player/buttons.tsx` compose `@luma/ui`'s `Button` — the
 * same component, the same variants, the same focus ring — and supply their
 * glyph from here. What is duplicated is artwork, not a component: these are
 * `stroke="currentColor"` paths on Lucide's 24×24 grid, so they inherit the
 * button's colour, size with the button's font size, and sit beside a genuine
 * Lucide icon without looking like a different family.
 *
 * ## The house rules they follow
 *
 * `aria-hidden` and `focusable="false"` are on every one. An `<svg>` is not a
 * button's label — the button carries `aria-label`, and a glyph that announced
 * itself as well would have a screen reader read the control twice, in the wrong
 * order. `fill="none"` with a stroke is what makes a single path work at 18px;
 * filled shapes at that size collapse into blobs on the transport bar's dark
 * background.
 */

import type { SVGProps } from "react";

/**
 * What every glyph in this file accepts.
 *
 * Exported because it is the parameter type of fifteen public functions: a
 * consumer that stores one in a variable, or wraps one to add a tooltip, cannot
 * name the type otherwise and would have to restate `SVGProps<SVGSVGElement>`
 * and hope it stayed right.
 */
export type GlyphProps = SVGProps<SVGSVGElement>;

function Glyph({ children, ...props }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Sized in `em` so a button's own font size decides, as `@luma/ui`'s does. */
const SIZE_CLASS = "size-[1.125em]";

export function PlayIcon(props: GlyphProps) {
  // Filled, unlike the rest: at 18px an outlined triangle reads as a smudge,
  // and the play triangle is the one glyph users recognise by silhouette.
  return (
    <Glyph className={SIZE_CLASS} fill="currentColor" strokeWidth={1} {...props}>
      <path d="M7 4.5v15l13-7.5z" />
    </Glyph>
  );
}

export function PauseIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} fill="currentColor" strokeWidth={1} {...props}>
      <rect x="6.5" y="4.5" width="4" height="15" rx="1" />
      <rect x="13.5" y="4.5" width="4" height="15" rx="1" />
    </Glyph>
  );
}

export function StopIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} fill="currentColor" strokeWidth={1} {...props}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </Glyph>
  );
}

export function PreviousIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} fill="currentColor" strokeWidth={1} {...props}>
      <path d="M6 5h2v14H6z" />
      <path d="M19 5.5v13L9 12z" />
    </Glyph>
  );
}

export function NextIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} fill="currentColor" strokeWidth={1} {...props}>
      <path d="M16 5h2v14h-2z" />
      <path d="M5 5.5v13L15 12z" />
    </Glyph>
  );
}

/**
 * Seek, as a circular arrow with the interval written into it.
 *
 * The number is passed in rather than drawn from a constant: the button's
 * accessible name already says "back 30 seconds", and a glyph that said "10"
 * while the handler moved 30 would be a lie that only a sighted user could see.
 */
export function SeekBackIcon({ seconds, ...props }: GlyphProps & { seconds: number }) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4.5V9h4.5" />
      <text
        x="12"
        y="15.5"
        textAnchor="middle"
        fontSize="9"
        fontWeight="600"
        stroke="none"
        fill="currentColor"
      >
        {seconds}
      </text>
    </Glyph>
  );
}

export function SeekForwardIcon({ seconds, ...props }: GlyphProps & { seconds: number }) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 4.5V9h-4.5" />
      <text
        x="12"
        y="15.5"
        textAnchor="middle"
        fontSize="9"
        fontWeight="600"
        stroke="none"
        fill="currentColor"
      >
        {seconds}
      </text>
    </Glyph>
  );
}

export function VolumeIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M11 5 6.5 8.5H3v7h3.5L11 19z" />
      <path d="M15.5 9.5a3.5 3.5 0 0 1 0 5" />
      <path d="M18 7a7 7 0 0 1 0 10" />
    </Glyph>
  );
}

export function VolumeLowIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M11 5 6.5 8.5H3v7h3.5L11 19z" />
      <path d="M15.5 9.5a3.5 3.5 0 0 1 0 5" />
    </Glyph>
  );
}

export function VolumeMutedIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M11 5 6.5 8.5H3v7h3.5L11 19z" />
      <path d="m16 10 4 4" />
      <path d="m20 10-4 4" />
    </Glyph>
  );
}

export function PageFullscreenIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <rect x="2.5" y="4" width="19" height="16" rx="2" />
      <path d="M9.5 8.5H6.5v3" />
      <path d="M14.5 15.5h3v-3" />
    </Glyph>
  );
}

export function ExitPageFullscreenIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <rect x="2.5" y="4" width="19" height="16" rx="2" />
      <path d="M6.5 11.5h3v-3" />
      <path d="M17.5 12.5h-3v3" />
    </Glyph>
  );
}

export function FullscreenIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M4 9V4h5" />
      <path d="M20 9V4h-5" />
      <path d="M4 15v5h5" />
      <path d="M20 15v5h-5" />
    </Glyph>
  );
}

export function ExitFullscreenIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M9 4v5H4" />
      <path d="M15 4v5h5" />
      <path d="M9 20v-5H4" />
      <path d="M15 20v-5h5" />
    </Glyph>
  );
}

export function PictureInPictureIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

export function CameraIcon(props: GlyphProps) {
  return (
    <Glyph className={SIZE_CLASS} {...props}>
      <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13" r="3.5" />
    </Glyph>
  );
}

/**
 * A chapter tick on the timeline.
 *
 * Not a button glyph — it is here because it is artwork of the same family and
 * the alternative is one SVG in `src/timeline/` with no size class of its own.
 */
export function ChapterMarkIcon(props: GlyphProps) {
  return (
    <Glyph className="size-3" {...props}>
      <path d="M6 4v16" />
      <path d="M6 5h13l-3.5 4L19 13H6" />
    </Glyph>
  );
}
