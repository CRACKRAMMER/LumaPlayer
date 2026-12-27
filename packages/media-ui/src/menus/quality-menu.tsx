/*
 * The quality (stream variant) menu.
 *
 * ## Why the variants arrive as a prop instead of being read here
 *
 * The variants live on the *engine* — `EngineQuality[]` from `getQualities()` —
 * and `PlayerController` proxies `selectQuality` without proxying the list. So
 * there is nothing this component could call to discover them, and it takes them
 * from its caller. That is a gap in the frozen controller contract rather than a
 * design choice here, and it is reported as such; the shape below is
 * structurally an `EngineQuality` so the caller can pass the engine's own array
 * without mapping it.
 *
 * ## An empty list is a normal state, not a failure
 *
 * A plain file has exactly one quality and `getQualities()` returns `[]` for it,
 * and a manifest that has not loaded yet returns `[]` too. Those are different
 * situations with the same representation, so the menu says the thing that is
 * true in both cases — there are no variants to choose between — and disables
 * itself rather than opening onto nothing. An empty dropdown is the worst of
 * the options: it looks broken, and the user cannot tell whether to wait or give
 * up.
 */

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@luma/ui";

import { AUTO_QUALITY_ID } from "@luma/player-core";

import { qualityOptions } from "../lib/menu-model";

import type { ReactNode } from "react";

/** What the trigger says when there is nothing to choose. */
export const NO_QUALITY_OPTIONS_LABEL = "Auto";

export interface QualityMenuLabels {
  readonly heading?: string;
  readonly auto?: string;
  readonly autoDescription?: string;
  readonly emptyAria?: string;
  readonly triggerAria?: (label: string) => string;
}

export interface QualityMenuProps {
  readonly qualities: readonly {
    readonly id: string;
    readonly label?: string;
    readonly width?: number;
    readonly height?: number;
    readonly bitrate?: number;
    readonly isAuto?: boolean;
  }[];
  /** The selected variant id, or `null` for "let the engine choose". */
  readonly value: string | null;
  readonly onValueChange: (id: string | null) => void;
  readonly trigger?: ReactNode;
  readonly labels?: QualityMenuLabels;
  readonly className?: string;
}

export function QualityMenu({
  qualities,
  value,
  onValueChange,
  trigger,
  labels,
  className,
}: QualityMenuProps) {
  const options = qualityOptions(qualities);
  const hasOptions = options.length > 0;
  const autoLabel = labels?.auto ?? NO_QUALITY_OPTIONS_LABEL;
  const checked =
    value !== null && options.some((option) => option.id === value) ? value : AUTO_QUALITY_ID;
  const checkedOption = options.find((option) => option.id === checked);
  const displayChecked =
    checkedOption?.isAuto === true ? autoLabel : (checkedOption?.label ?? autoLabel);

  if (!hasOptions) {
    return (
      trigger ?? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled
          className={className}
          aria-label={labels?.emptyAria ?? "Quality: no variants available"}
        >
          {autoLabel}
        </Button>
      )
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={className}
            aria-label={
              labels?.triggerAria ? labels.triggerAria(displayChecked) : `Quality: ${displayChecked}`
            }
          >
            {displayChecked}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel>{labels?.heading ?? "Quality"}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={checked}
          onValueChange={(next: string) => onValueChange(next === AUTO_QUALITY_ID ? null : next)}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id} className="flex-col items-start">
              <span>{option.isAuto ? autoLabel : option.label}</span>
              {option.description === undefined ? null : (
                <span className="text-xs text-text-muted">
                  {option.isAuto && labels?.autoDescription !== undefined
                    ? labels.autoDescription
                    : option.description}
                </span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
