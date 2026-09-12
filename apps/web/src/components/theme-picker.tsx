import type { ResolvedTheme, ThemeMode } from "@luma/tokens";
import { Button } from "@luma/ui/button";

const OPTIONS: readonly { mode: ThemeMode; label: string }[] = [
  { mode: "light", label: "Light" },
  { mode: "dark", label: "Dark" },
  { mode: "system", label: "System" },
];

export interface ThemePickerProps {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onModeChange: (mode: ThemeMode) => void;
}

/**
 * Three buttons that choose a theme.
 *
 * `aria-pressed` rather than a selected style on its own, because the choice has
 * to be legible to something that cannot see which button looks different — and
 * because "one of these three is active" is exactly what a toggle button in a
 * group means.
 *
 * The resolved theme is shown, not decorative: `System` is the only mode whose
 * result cannot be read off the button, so it is the only one that needs saying
 * out loud. It also makes the OS preference visible while developing.
 */
export function ThemePicker({ mode, resolvedTheme, onModeChange }: ThemePickerProps) {
  return (
    <div className="flex items-center gap-2">
      <div role="group" aria-label="Theme" className="flex items-center gap-1">
        {OPTIONS.map((option) => (
          <Button
            key={option.mode}
            size="sm"
            variant={option.mode === mode ? "secondary" : "ghost"}
            aria-pressed={option.mode === mode}
            onClick={() => onModeChange(option.mode)}
          >
            {option.label}
          </Button>
        ))}
      </div>

      <p className="text-xs text-text-subtle">Showing {resolvedTheme}</p>
    </div>
  );
}
