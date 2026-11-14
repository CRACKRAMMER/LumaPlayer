import type { ResolvedTheme, ThemeMode } from "@luma/tokens";
import { Button, cn } from "@luma/ui";

import { useI18n } from "../lib/i18n";

export interface ThemePickerProps {
  readonly mode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly onModeChange: (mode: ThemeMode) => void;
}

const MODES: readonly ThemeMode[] = ["light", "dark", "system"];

export function ThemePicker({ mode, resolvedTheme, onModeChange }: ThemePickerProps) {
  const { t } = useI18n();

  const labelFor = (value: ThemeMode): string => {
    switch (value) {
      case "light":
        return t.theme.light;
      case "dark":
        return t.theme.dark;
      case "system":
      default:
        return t.theme.system;
    }
  };

  return (
    <div
      role="group"
      aria-label={t.theme.groupLabel}
      data-slot="theme-picker"
      data-resolved-theme={resolvedTheme}
      className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5 shadow-xs"
    >
      {MODES.map((value) => {
        const active = value === mode;
        return (
          <Button
            key={value}
            type="button"
            variant={active ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={active}
            onClick={() => onModeChange(value)}
            className={cn(
              "h-7 rounded-md px-2.5 text-xs font-medium",
              active ? "bg-surface-elevated text-text shadow-xs" : "text-text-muted",
            )}
          >
            {labelFor(value)}
          </Button>
        );
      })}
    </div>
  );
}
