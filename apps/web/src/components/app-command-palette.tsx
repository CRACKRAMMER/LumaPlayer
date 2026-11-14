import { useEffect, useMemo } from "react";

import { CommandPalette, type CommandItem } from "@luma/ui";

import { useI18n } from "../lib/i18n";

export interface AppCommandEntry {
  readonly item: CommandItem;
  readonly run: () => void;
}

export interface AppCommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleHelp: () => void;
  readonly entries: readonly AppCommandEntry[];
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function AppCommandPalette({
  open,
  onOpenChange,
  onToggleHelp,
  entries,
}: AppCommandPaletteProps) {
  const { t } = useI18n();

  const { items, handlers } = useMemo(() => {
    const map = new Map<string, () => void>();
    const list: CommandItem[] = [];
    for (const entry of entries) {
      list.push(entry.item);
      map.set(entry.item.id, entry.run);
    }
    return { items: list, handlers: map };
  }, [entries]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
        return;
      }

      if (
        event.key === "?" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isEditableElement(event.target)
      ) {
        event.preventDefault();
        onToggleHelp();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange, onToggleHelp]);

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      items={items}
      title={t.actions.commandPalette}
      placeholder={t.commandPalette.placeholder}
      emptyMessage={t.commandPalette.empty}
      onSelect={(item) => {
        handlers.get(item.id)?.();
      }}
    />
  );
}
