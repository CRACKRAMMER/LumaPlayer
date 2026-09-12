import { useTheme } from "@luma/ui/theme";

import { ThemePicker } from "./components/theme-picker";
import { themeStore } from "./lib/theme-store";

/**
 * The app shell.
 *
 * It holds the two things that are genuinely here yet — the theme, and a place
 * for the library to be — and nothing that is not. There is no player and no
 * library in this file because there is no player or library behind it yet;
 * inventing the screens first is how the seams between them end up in the wrong
 * places.
 *
 * The layout is a column with a header, because that is what both the library and
 * the player will need: the player replaces the main area, not the shell.
 */
export function App() {
  const { mode, resolvedTheme, setMode } = useTheme({ store: themeStore });

  return (
    <div className="flex min-h-dvh flex-col bg-background text-text">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <h1 className="text-lg font-semibold">Luma</h1>
        <ThemePicker mode={mode} resolvedTheme={resolvedTheme} onModeChange={setMode} />
      </header>

      <main className="flex flex-1 flex-col px-4 py-6 sm:px-6">
        <section
          aria-labelledby="library-heading"
          className="mx-auto flex w-full max-w-prose flex-col gap-2 py-16 text-center"
        >
          <h2 id="library-heading" className="text-base font-medium">
            No library folders yet
          </h2>
          <p className="text-sm text-text-muted">
            Luma plays media from your own disk. Adding a folder is how the library
            learns what is there — that arrives with the storage layer, and nothing
            is listed until it does.
          </p>
        </section>
      </main>
    </div>
  );
}
