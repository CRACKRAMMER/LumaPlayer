import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import { KeyboardIcon } from "./icons";

export interface ShortcutsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

const SECTION_ORDER = ["transport", "timeline", "subtitlesAndModes", "appNavigation"] as const;

export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88dvh] max-w-2xl space-y-5 overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <KeyboardIcon className="shrink-0 text-accent" />
              <span>{t.shortcuts.title}</span>
            </DialogTitle>
            <DialogDescription className="text-sm text-text-muted">
              {t.shortcuts.subtitle}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm">
              {t.actions.close}
            </Button>
          </DialogClose>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {SECTION_ORDER.map((section) => {
            const entries = t.shortcuts.items.filter((item) => item.section === section);
            return (
              <section
                key={section}
                className="space-y-2 rounded-lg border border-border bg-surface p-3.5"
              >
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {t.shortcuts.sections[section]}
                </h3>
                <ul className="space-y-2">
                  {entries.map((entry) => (
                    <li
                      key={entry.keys}
                      className="flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <span className="min-w-0 text-text">{entry.description}</span>
                      <kbd className="shrink-0 rounded border border-border bg-surface-elevated px-2 py-0.5 font-mono text-xs text-text-muted">
                        {entry.keys}
                      </kbd>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
