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

export interface QualityMenuProps {
  /**
   * The variants the engine reports, in the manifest's own order.
   *
   * Structurally `EngineQuality`, so `getQualities()`'s result can be passed
   * straight through. Untrusted labels: they are bounded in `qualityOptions`.
   */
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
  /**
   * A variant was chosen; `null` means automatic.
   *
   * `null` rather than the `AUTO_QUALITY_ID` string because that is the
   * convention `selectQuality` itself uses — the caller passes it straight on
   * and does not have to know that "auto" is spelled out somewhere.
   */
  readonly onValueChange: (id: string | null) => void;
  readonly trigger?: ReactNode;
  readonly className?: string;
}

export function QualityMenu({ qualities, value, onValueChange, trigger, className }: QualityMenuProps) {
  const options = qualityOptions(qualities);
  const hasOptions = options.length > 0;
  // `null` is rendered as the automatic entry, because that is what it means;
  // a consumer that hands over an id no option carries gets the automatic row
  // checked rather than a group with nothing checked at all.
  const checked = value !== null && options.some((option) => option.id === value) ? value : AUTO_QUALITY_ID;
  const checkedOption = options.find((option) => option.id === checked);

  if (!hasOptions) {
    /*
     * The menu is not rendered at all, rather than rendered with a disabled
     * trigger.
     *
     * A `disabled` attribute is not enough on a Radix trigger: the trigger's own
     * `pointerdown` handler is merged onto the child by `asChild`, and whether a
     * disabled button receives that event is the browser's business — jsdom
     * delivers it, and so does any environment that synthesises events. Leaving
     * the menu out removes the question instead of answering it, and it is also
     * the smaller tree.
     */
    return (
      trigger ?? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled
          className={className}
          aria-label="Quality: no variants available"
        >
          {NO_QUALITY_OPTIONS_LABEL}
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
            aria-label={`Quality: ${checkedOption?.label ?? NO_QUALITY_OPTIONS_LABEL}`}
          >
            {checkedOption?.label ?? NO_QUALITY_OPTIONS_LABEL}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel>Quality</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={checked}
          onValueChange={(next: string) => onValueChange(next === AUTO_QUALITY_ID ? null : next)}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id} className="flex-col items-start">
              <span>{option.label}</span>
              {option.description === undefined ? null : (
                <span className="text-xs text-text-muted">{option.description}</span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
