/**
 * The workbench's shell: a nav, a theme switch, and one section at a time.
 *
 * One at a time is not a layout preference. The player runs timers, the library
 * mounts a scroll container, the subtitle section runs a playhead — leaving all
 * five mounted so a visitor can scroll would put five live things on the page
 * and make the scroll position the only state that mattered. Sections mount when
 * they are opened.
 *
 * ## Why the nav is not made of `@luma/ui` components
 *
 * Because a workbench's own furniture is the one thing on the page that is not
 * being demonstrated, and a nav built from the library's `Toggle` would be a
 * specimen that nobody labelled. The specimens live inside the sections, are
 * wrapped in `Specimen`, and say what they are; this is a `<nav>` with buttons.
 *
 * ## The theme switch is a specimen, incidentally
 *
 * `useTheme` is real, and so is the adapter under it: the mode is stored in
 * `localStorage` under `THEME_STORAGE_KEY`, which is the string `index.html`'s
 * pre-paint script reads before any module can run. That script is what keeps
 * the first frame from flashing the wrong theme, and it is in this page's
 * `index.html` for exactly that reason — a workbench that flashed white before
 * going dark would be demonstrating the bug rather than the fix.
 */

import { useState } from "react";
import type { ReactNode } from "react";

import { THEME_MODES } from "@luma/tokens";
import type { ThemeMode } from "@luma/tokens";
import { useTheme } from "@luma/ui";

import { ControlsSection } from "./sections/controls-section";
import { LibrarySection } from "./sections/library-section";
import { PlayerSection } from "./sections/player-section";
import { SubtitlesSection } from "./sections/subtitles-section";
import { TokensSection } from "./sections/tokens-section";
import { themeStore } from "./lib/theme-store";

/** What each mode is called in the switch. */
const MODE_LABELS: Record<ThemeMode, string> = {
  light: "Light",
  dark: "Dark",
  system: "System",
};

type SectionId = "tokens" | "controls" | "player" | "library" | "subtitles";

/**
 * The nav, in reading order.
 *
 * Tokens first because everything else is made of them, then the design system,
 * then the three media surfaces — which is also the order of the dependency
 * graph the repository is arranged around: `tokens → ui → media-ui`.
 */
const SECTIONS: readonly { readonly id: SectionId; readonly label: string; readonly blurb: string }[] = [
  { id: "tokens", label: "Tokens", blurb: "Every colour, radius and duration" },
  { id: "controls", label: "Components", blurb: "@luma/ui, states included" },
  { id: "player", label: "Player", blurb: "Chrome, driven by a fake engine" },
  { id: "library", label: "Library", blurb: "Grid, list, and what can go wrong" },
  { id: "subtitles", label: "Subtitles", blurb: "Two layers, and a sanitiser" },
];

/** The section bodies, keyed rather than indexed: no array lookup can be empty. */
const CONTENT: Record<SectionId, () => ReactNode> = {
  tokens: () => <TokensSection />,
  controls: () => <ControlsSection />,
  player: () => <PlayerSection />,
  library: () => <LibrarySection />,
  subtitles: () => <SubtitlesSection />,
};

export function App() {
  const [active, setActive] = useState<SectionId>("tokens");
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });

  const Body = CONTENT[active];

  return (
    <div className="flex min-h-dvh flex-col bg-background text-text">
      <header className="sticky top-0 z-10 border-b border-border bg-background/85 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[100rem] flex-wrap items-center justify-between gap-4 px-6 py-3">
          <div className="flex flex-col">
            <span className="text-sm font-semibold">Luma — component workbench</span>
            <span className="text-xs text-text-muted">
              Nothing here is a screenshot. Every state is reachable and real.
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-text-muted">
              {mode}
              {mode === "system" ? ` → ${resolvedTheme}` : ""}
            </span>
            <div
              className="flex items-center gap-1 rounded-lg border border-border p-1"
              role="group"
              aria-label="Colour theme"
            >
              {THEME_MODES.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  aria-pressed={mode === candidate}
                  onClick={() => setMode(candidate)}
                  className={
                    mode === candidate
                      ? "rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground"
                      : "rounded-md px-2.5 py-1 text-xs text-text-muted hover:bg-surface-hover hover:text-text"
                  }
                >
                  {MODE_LABELS[candidate]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[100rem] flex-1 flex-col gap-8 px-6 py-8 lg:flex-row">
        <nav aria-label="Sections" className="lg:w-56 lg:shrink-0">
          {/*
            Sticky under the header rather than scrolling away with it: the nav
            is the only way between sections, and a page this long without one is
            a page you scroll back up.
          */}
          <ul className="flex flex-wrap gap-1 lg:sticky lg:top-20 lg:flex-col">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  aria-current={active === section.id ? "page" : undefined}
                  onClick={() => setActive(section.id)}
                  className={
                    active === section.id
                      ? "flex w-full flex-col items-start gap-0.5 rounded-lg border border-border bg-surface px-3 py-2 text-left"
                      : "flex w-full flex-col items-start gap-0.5 rounded-lg border border-transparent px-3 py-2 text-left hover:bg-surface-hover"
                  }
                >
                  <span
                    className={
                      active === section.id ? "text-sm font-medium text-accent" : "text-sm"
                    }
                  >
                    {section.label}
                  </span>
                  <span className="text-xs text-text-muted">{section.blurb}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        {/*
          `key` rather than a conditional: switching sections must unmount the
          old one, and React only guarantees that when the element's identity
          changes. The player's idle-hiding timers are the reason it matters.
        */}
        <main key={active} className="flex min-w-0 flex-1 flex-col gap-10">
          <Body />
        </main>
      </div>

      <footer className="border-t border-border">
        <div className="mx-auto w-full max-w-[100rem] px-6 py-4 text-xs text-text-muted">
          Local media only. No telemetry, no uploads, no account — the paths in this library
          never leave the device they were indexed on.
        </div>
      </footer>
    </div>
  );
}
