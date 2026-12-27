/*
 * The playback speed menu.
 *
 * A `DropdownMenu` with a radio group rather than a `Popover` full of controls:
 * this is a list of mutually exclusive commands, the whole list fits on screen,
 * and choosing one should close the menu. Radix gives the keyboard behaviour
 * that a menu of commands needs — arrow keys move, Enter chooses, Escape closes
 * and returns focus to the trigger — which a hand-rolled list of buttons would
 * have to reimplement and would get subtly wrong.
 *
 * ## Two different rates, and why the trigger shows the truthful one
 *
 * The engine clamps whatever rate it is given to its own range, so the rate that
 * comes back can be a value no row carries (a config file's `1.35`, or a future
 * engine whose range is not ours). A `DropdownMenuRadioGroup` whose value
 * matches no item renders *all* rows unchecked, which reads as "no speed is
 * selected" — a lie about a player that is definitely playing at some speed.
 * So the checked row is the nearest rate the menu actually offers, while the
 * trigger prints the rate the player is genuinely at. The two can differ, and
 * when they do the difference is the truth: the menu can only offer the speeds
 * it lists, and the player is not limited to them.
 */

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@luma/ui";

import { formatRate, nearestPlaybackRate, playbackRateOptions } from "../lib/menu-model";

import type { ReactNode } from "react";

export interface PlaybackRateMenuLabels {
  readonly heading?: string;
  readonly triggerAria?: (formattedRate: string) => string;
}

export interface PlaybackRateMenuProps {
  /** The rate the engine reported, which may not be one of the offered rows. */
  readonly rate: number;
  /** Called with the chosen rate. Ignored while `disabled`. */
  readonly onRateChange: (rate: number) => void;
  readonly disabled?: boolean;
  readonly trigger?: ReactNode;
  readonly labels?: PlaybackRateMenuLabels;
  readonly className?: string;
}

export function PlaybackRateMenu({
  rate,
  onRateChange,
  disabled = false,
  trigger,
  labels,
  className,
}: PlaybackRateMenuProps) {
  const options = playbackRateOptions();
  const checked = nearestPlaybackRate(rate);
  const formatted = formatRate(rate);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            className={className}
            aria-label={
              labels?.triggerAria ? labels.triggerAria(formatted) : `Playback speed: ${formatted}`
            }
          >
            {formatted}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuLabel>{labels?.heading ?? "Playback speed"}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={String(checked)}
          onValueChange={(value: string) => onRateChange(Number(value))}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={String(option.value)}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
