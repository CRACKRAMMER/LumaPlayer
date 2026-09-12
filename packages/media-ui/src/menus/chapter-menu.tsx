/*
 * The chapter menu.
 *
 * ## The one menu here that reads the playhead, and what that costs
 *
 * Every other menu in this directory is refreshed by discrete events. This one
 * has to know where the playhead is, because "which chapter am I in" is the
 * whole reason a person opens it — and the playhead moves at display rate. Hand
 * this component `usePlayerState().position` and it re-renders sixty times a
 * second, which § 70 forbids, and the obvious fix (memoise the whole component)
 * does not work: the prop genuinely changed, so the comparison legitimately
 * fails.
 *
 * The fix is to split the component in two. The outer `ChapterMenu` does read
 * `position`, but it does one binary search over an in-memory array and renders
 * two memoised children keyed on the *index* it computed. The index changes once
 * per chapter, so the list and the trigger — the parts with real work in them —
 * re-render once per chapter while the outer wrapper re-renders per frame.
 * Neither memo takes a callback prop, and that is the point: a `seek` callback
 * created inline by the caller changes identity every frame and would defeat
 * both comparisons, so the list does not receive one. It changes the group's
 * value and the group does the seeking.
 *
 * The chapter list itself is built in a `useMemo` on `chapters`, because
 * rebuilding it per frame would allocate an array of n objects sixty times a
 * second for a list that never changes — which would make the "cheap" outer
 * component the expensive one.
 */

import { memo, useMemo } from "react";

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger, cn } from "@luma/ui";

import { chapterOptions, currentChapterIndex, type ChapterOption } from "../lib/menu-model";

import type { ComponentProps, ReactNode } from "react";
import type { Chapter } from "@luma/media-core";

/** What the trigger says when the position falls before the first chapter. */
export const OUTSIDE_CHAPTERS_LABEL = "Chapters";

export interface ChapterMenuProps {
  /** The container's chapters. Empty is normal — most files have none. */
  readonly chapters: readonly Chapter[];
  /**
   * The playhead, in seconds.
   *
   * Read for one comparison; see the note at the top of this file for why a
   * per-frame value here does not mean a per-frame repaint of the list.
   */
  readonly position: number;
  /** Seek to a chapter's start. Called with seconds. */
  readonly onSeek: (seconds: number) => void;
  readonly disabled?: boolean;
  readonly trigger?: ReactNode;
  readonly className?: string;
}

export function ChapterMenu({
  chapters,
  position,
  onSeek,
  disabled = false,
  trigger,
  className,
}: ChapterMenuProps) {
  const options = useMemo(() => chapterOptions(chapters), [chapters]);
  const current = currentChapterIndex(options, position);
  // Read once and guarded, rather than indexing `options[current]` at each use:
  // `-1` is a real answer from `currentChapterIndex` and indexing with it is
  // `undefined`, which the compiler only lets through unchecked.
  const currentOption = current === -1 ? undefined : options[current];

  if (options.length === 0) {
    // No chapters is the common case, not an error, and the honest response is
    // a disabled control rather than one that opens onto nothing. A caller that
    // would rather not show it at all passes the empty list it already has.
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled
        className={className}
        aria-label="Chapters: none in this item"
      >
        {trigger ?? OUTSIDE_CHAPTERS_LABEL}
      </Button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <ChapterTrigger
            label={currentOption?.title ?? OUTSIDE_CHAPTERS_LABEL}
            disabled={disabled}
            className={className}
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 min-w-64 overflow-y-auto">
        <DropdownMenuLabel>Chapters</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={currentOption?.id ?? ""}
          onValueChange={(id: string) => {
            const target = options.find((option) => option.id === id);
            // Selecting the chapter you are already in still fires, and that is
            // the behaviour to keep: "restart this chapter" is one of the two
            // reasons to open this menu, and it would be the only row in it that
            // did nothing.
            if (target !== undefined) onSeek(target.startTime);
          }}
        >
          <ChapterList options={options} current={current} />
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The trigger, with everything Radix hands it passed through.
 *
 * A custom trigger inside `asChild` is cloned with the props that make it a
 * trigger — `onPointerDown`, `onClick`, `aria-haspopup`, `aria-expanded`,
 * `data-state`, `id` and a ref. A component that destructures the three props it
 * wants and ignores the rest renders a perfectly normal-looking button that
 * does nothing at all when pressed, which is what this one did until the menu
 * tests were run. Hence the rest spread, and hence the ref landing on the
 * `Button`, which forwards it to the element Radix has to measure and anchor to.
 */
interface ChapterTriggerProps extends Omit<ComponentProps<typeof Button>, "children"> {
  readonly label: string;
}

function ChapterTriggerView({ label, className, ...rest }: ChapterTriggerProps) {
  return (
    <Button
      {...rest}
      type="button"
      variant="ghost"
      size="sm"
      className={cn("max-w-56 truncate", className)}
      aria-label={`Chapter: ${label}`}
    >
      {label}
    </Button>
  );
}

const ChapterTrigger = memo(ChapterTriggerView);

interface ChapterListProps {
  readonly options: readonly ChapterOption[];
  /** The current chapter's position in `options`, or `-1`. */
  readonly current: number;
}

function ChapterListView({ options, current }: ChapterListProps) {
  return (
    <>
      {options.map((option, index) => (
        <DropdownMenuRadioItem
          key={option.id}
          value={option.id}
          // `aria-current` as well as the radio's checked state: the checked
          // item says "a seek would go here if you pressed it", and the current
          // one says "this is where you are". They coincide in this menu, but a
          // screen reader user moving through the list before choosing needs the
          // second stated rather than inferred.
          aria-current={index === current ? "true" : undefined}
          className="flex-col items-start"
        >
          <span>{option.title}</span>
          <span className="text-xs text-text-muted">{option.range}</span>
        </DropdownMenuRadioItem>
      ))}
    </>
  );
}

const ChapterList = memo(ChapterListView);
