import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";

/**
 * A command palette: one input, a ranked list of everything the app can do, and
 * a keyboard model that never needs the list to be touched.
 *
 * ## Why there is no Radix primitive to build this on
 *
 * Radix has no command palette because a palette is not one widget — it is a
 * dialog, a text field, and a listbox whose contents are the *answer* to a
 * query, which is the part no primitive can own. Radix's Dialog is used for what
 * a dialog is for (focus trapping, `aria-modal`, Escape, the inert background),
 * and everything above the input is here: the ranking, the active option, and
 * the wiring that makes a screen reader announce the highlighted command while
 * the caret stays in the text field.
 *
 * ## The ARIA model, which is the whole of the accessibility story
 *
 * This is the combobox-with-listbox-popup pattern, not a menu and not a list of
 * buttons: focus never leaves the input, `aria-activedescendant` points at the
 * active option, and that option carries `aria-selected`. Focus staying put is
 * what makes typing and arrowing the same interaction — the alternative, moving
 * focus into the list on every arrow press, loses the query on the first
 * keystroke in every implementation that has tried it.
 *
 * ## What it does not do
 *
 * It does not register a global keyboard shortcut. `Cmd/Ctrl+K` belongs to the
 * application's own shortcut system, where it can be remapped, scoped and shown
 * in a cheat sheet — a design system that listened on `document` would be an
 * unremappable shortcut that fires in every modal in the app. Mount it, control
 * `open`, and let the app decide what opens it.
 *
 * It does not search asynchronously. `items` is the full set; a caller that
 * wants to query a server can do it in `filter` and re-render, but the palette
 * itself has no notion of loading, cancellation or a stale response.
 */

export interface CommandItem {
  /** Stable identity, used for the option's DOM id and the active option. */
  id: string;
  label: string;
  /** Groups items under one heading. Groups appear in first-appearance order. */
  group?: string;
  /** Secondary text, right of the label. */
  hint?: string;
  /** A displayed key combination, e.g. "Ctrl+O". Displayed only, never bound. */
  shortcut?: string;
  /**
   * Extra text to match against — a command's aliases ("speed", "rate" for
   * "Playback speed"). Matches here rank below matches on the label.
   */
  keywords?: readonly string[];
  disabled?: boolean;
}

export interface CommandGroup {
  readonly label?: string;
  readonly items: readonly CommandItem[];
}

/**
 * How well a query matched a string.
 *
 * The ladder is the ranking policy, in one place: an exact match beats a prefix
 * beats the start of a word beats a match in the middle, and a subsequence match
 * — "pbs" for "Playback speed" — is last because it is the one that produces
 * confident nonsense.
 */
const MATCH_WEIGHT = { exact: 4, prefix: 3, wordStart: 2, substring: 1, subsequence: 0 } as const;

type MatchKind = keyof typeof MATCH_WEIGHT;

/**
 * A match on the label outranks the same match on a keyword.
 *
 * The label is what the user is reading; a keyword is what they might have
 * typed. When the two disagree, the visible one wins.
 */
const LABEL_WEIGHT = 4;
const KEYWORD_WEIGHT = 1;

/** Word separators, for "does the query start a word" — `playback-speed`, `open.file`. */
const WORD_BOUNDARY = /[\s\-_/.:]+/;

/** Whether every character of `needle` appears in `text`, in order. */
function isSubsequence(text: string, needle: string): boolean {
  let cursor = 0;
  for (const character of needle) {
    const found = text.indexOf(character, cursor);
    if (found === -1) return false;
    cursor = found + 1;
  }
  return true;
}

function matchKind(text: string, needle: string): MatchKind | null {
  if (text === needle) return "exact";
  if (text.startsWith(needle)) return "prefix";
  if (text.split(WORD_BOUNDARY).some((word) => word.startsWith(needle))) return "wordStart";
  if (text.includes(needle)) return "substring";
  return isSubsequence(text, needle) ? "subsequence" : null;
}

/**
 * How well one command answers a query, or `null` when it does not.
 *
 * Higher is better and the numbers are only ever compared with each other, so
 * they are written as weights rather than as an opaque score nobody can read.
 * The `- text.length` term is the tie-break that makes a shorter match win:
 * "Play" should come before "Playback speed (restart)" for the query "pl",
 * because the user who typed two letters meant the shorter thing.
 */
export function scoreCommand(item: CommandItem, query: string): number | null {
  const needle = query.trim().toLowerCase();
  // An empty query matches everything *equally*, which is what leaves the
  // caller's own ordering alone until the user has typed something.
  if (needle === "") return 0;

  const label = item.label.toLowerCase();
  const kind = matchKind(label, needle);
  let best = kind === null ? null : MATCH_WEIGHT[kind] * 10 * LABEL_WEIGHT - label.length;

  for (const keyword of item.keywords ?? []) {
    const text = keyword.toLowerCase();
    const keywordKind = matchKind(text, needle);
    if (keywordKind === null) continue;
    const score = MATCH_WEIGHT[keywordKind] * 10 * KEYWORD_WEIGHT - text.length;
    if (best === null || score > best) best = score;
  }

  return best;
}

/**
 * The commands that answer `query`, best first.
 *
 * `sort` is stable in every engine this package supports, so equal scores keep
 * the caller's order — the only tie-break that is not a second guess at ranking,
 * and the reason an empty query returns `items` untouched rather than a sorted
 * copy.
 */
export function filterCommands(
  items: readonly CommandItem[],
  query: string,
): readonly CommandItem[] {
  const needle = query.trim();
  if (needle === "") return items;

  const scored: { item: CommandItem; score: number }[] = [];
  for (const item of items) {
    const score = scoreCommand(item, needle);
    if (score !== null) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}

/**
 * Split already-filtered items into their groups, in first-appearance order.
 *
 * Ungrouped items become one group with no label, which is what makes a caller
 * free to mix both: the ungrouped ones stay together, in place, rather than
 * being scattered to the top.
 */
export function groupCommands(items: readonly CommandItem[]): readonly CommandGroup[] {
  const groups = new Map<string | undefined, CommandItem[]>();

  for (const item of items) {
    const bucket = groups.get(item.group);
    if (bucket === undefined) groups.set(item.group, [item]);
    else bucket.push(item);
  }

  return [...groups].map(([label, grouped]) => ({ label, items: grouped }));
}

/**
 * The next selectable option, `delta` rows away from `from`.
 *
 * Disabled items are skipped rather than landed on, because an option the arrow
 * keys can reach but Enter cannot activate is a dead end the user has to back
 * out of. Two boundary rules, both deliberate:
 *
 *  - **No wrap.** Down at the last option stays there. A palette's list is
 *    ranked, so the last option is the least likely answer — wrapping to it from
 *    the top is a jump with no signal, and it is the one behaviour that makes
 *    arrowing past the answer reorder the user's mental model of the list.
 *  - **A `from` outside the list is the edge.** `-1` forward lands on the first
 *    enabled option and `items.length` backward lands on the last, which is
 *    exactly Home and End.
 */
export function nextEnabledIndex(
  items: readonly CommandItem[],
  from: number,
  delta: number,
): number {
  if (items.length === 0 || delta === 0) return from;

  const step = delta > 0 ? 1 : -1;
  for (let index = from + step; index >= 0 && index < items.length; index += step) {
    if (items[index]?.disabled !== true) return index;
  }

  return from;
}

export interface CommandPaletteProps {
  items: readonly CommandItem[];
  /** Called with the chosen command. The palette closes itself afterwards. */
  onSelect: (item: CommandItem) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The search text. Controlled, so a caller can drive it from elsewhere. */
  query?: string;
  defaultQuery?: string;
  onQueryChange?: (query: string) => void;
  /** Names the dialog and the input. */
  title?: string;
  /** Read out after the title. Usually unnecessary. */
  description?: string;
  placeholder?: string;
  emptyMessage?: string;
  /**
   * Whether choosing a command closes the palette. True for a command that
   * navigates or plays something; false for one that toggles a setting the user
   * is likely to toggle again.
   */
  closeOnSelect?: boolean;
  /** Replaces the ranking of `filterCommands` entirely. */
  filter?: (items: readonly CommandItem[], query: string) => readonly CommandItem[];
  className?: string;
}

export function CommandPalette({
  items,
  onSelect,
  open,
  defaultOpen = false,
  onOpenChange,
  query,
  defaultQuery = "",
  onQueryChange,
  title = "Command palette",
  description,
  placeholder = "Search commands",
  emptyMessage = "No matching commands",
  closeOnSelect = true,
  filter = filterCommands,
  className,
}: CommandPaletteProps) {
  // Radix's Dialog would happily own `open` itself, but the palette has to be
  // able to close itself when a command is chosen, and uncontrolled Radix gives
  // no way to do that from the outside. So the open state is `useControllableState`'s
  // and Dialog is always controlled — one owner, one source of truth.
  const [isOpen, setOpen] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });

  const [search, setSearch] = useControllableState<string>({
    value: query,
    defaultValue: defaultQuery,
    onChange: onQueryChange,
  });

  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (id: string) => `${baseId}-option-${id}`;

  const results = useMemo(() => filter(items, search), [filter, items, search]);
  const groups = useMemo(() => groupCommands(results), [results]);

  /**
   * The highlighted option, held as an id and not an index.
   *
   * An index would point at a different command the moment the ranking changed,
   * which is on every keystroke — type "p" and watch the highlight jump to
   * whatever now happens to be third. The id survives re-ranking, and it makes
   * "the highlighted item is gone" a question with an obvious answer: fall back
   * to the best match.
   */
  const [activeId, setActiveId] = useState<string | null>(null);

  const enabledIndex = nextEnabledIndex(results, -1, 1);
  const found = activeId === null ? -1 : results.findIndex((item) => item.id === activeId);
  // No highlight yet, or the highlighted command was filtered out: the best
  // match is highlighted, so Enter always has something to run.
  const activeIndex = found === -1 ? enabledIndex : found;
  const activeItem = activeIndex === -1 ? undefined : results[activeIndex];

  // Keyboard scrolling of a nested scroller is not a thing every browser does
  // for an element that is not focused, and the option is never focused — so the
  // palette scrolls its own list, by one option, with `nearest` so a list that
  // already shows the option does not move at all.
  useEffect(() => {
    if (activeId === null) return;
    document.getElementById(`${baseId}-option-${activeId}`)?.scrollIntoView({ block: "nearest" });
  }, [activeId, baseId]);

  const close = () => {
    // Reset here rather than in an effect on `open`: this is the event that ended
    // the palette, and an effect would be a second render that paints the stale
    // query for a frame while the dialog closes. It is also why a controlled
    // caller has to honour `onOpenChange(false)` — the query is already gone.
    setActiveId(null);
    setSearch("");
    setOpen(false);
  };

  const run = (item: CommandItem) => {
    if (item.disabled === true) return;
    onSelect(item);
    if (closeOnSelect) close();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const move = (next: number) => {
      const item = results[next];
      if (item === undefined) return;
      event.preventDefault();
      setActiveId(item.id);
    };

    switch (event.key) {
      case "ArrowDown":
        move(nextEnabledIndex(results, activeIndex, 1));
        break;
      case "ArrowUp":
        move(nextEnabledIndex(results, activeIndex, -1));
        break;
      case "Home":
        move(nextEnabledIndex(results, -1, 1));
        break;
      case "End":
        move(nextEnabledIndex(results, results.length, -1));
        break;
      case "Enter":
        if (activeItem === undefined) return;
        event.preventDefault();
        run(activeItem);
        break;
      default:
        break;
    }
  };

  return (
    <DialogPrimitive.Root
      open={isOpen}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="command-palette-overlay"
          className="fixed inset-0 z-50 bg-overlay"
        />
        <DialogPrimitive.Content
          data-slot="command-palette"
          // No description element, so Radix is told there is none instead of
          // pointing `aria-describedby` at an id that does not exist.
          aria-describedby={undefined}
          className={cn(
            "fixed top-[12vh] left-1/2 z-50 -translate-x-1/2",
            // A one-off geometry decision, not a token: the palette is sized to
            // hold one line of input and about six commands, and capped by the
            // viewport so it still fits on a phone.
            "w-[min(36rem,calc(100vw-2rem))]",
            "overflow-hidden rounded-panel border border-border bg-surface-elevated text-text shadow-lg",
            className,
          )}
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          {description === undefined ? null : (
            <DialogPrimitive.Description className="sr-only">
              {description}
            </DialogPrimitive.Description>
          )}

          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search aria-hidden="true" className="size-[1.125em] shrink-0 text-text-subtle" />
            <input
              // `combobox`, not `textbox`: the input owns a listbox, and this is
              // the role that tells a screen reader so.
              role="combobox"
              aria-label={title}
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeItem === undefined ? undefined : optionId(activeItem.id)}
              value={search}
              placeholder={placeholder}
              onChange={(event) => setSearch(event.currentTarget.value)}
              onKeyDown={onKeyDown}
              data-slot="command-input"
              className={cn(
                "h-(--control-height-lg) w-full min-w-0 bg-transparent text-sm text-text",
                "outline-none placeholder:text-text-subtle",
              )}
            />
          </div>

          <div
            role="listbox"
            id={listId}
            aria-label={title}
            data-slot="command-list"
            className="max-h-[min(24rem,60vh)] overflow-y-auto overscroll-contain p-1"
          >
            {groups.map((group) => {
              const options = group.items.map((item) => {
                const selected = item.id === activeItem?.id;
                return (
                  <div
                    key={item.id}
                    id={optionId(item.id)}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={item.disabled === true ? true : undefined}
                    data-slot="command-item"
                    data-active={selected ? "" : undefined}
                    data-disabled={item.disabled === true ? "" : undefined}
                    // Moving the pointer is a *report* of interest, not a
                    // selection: it changes the highlight so that Enter and the
                    // mouse cannot disagree about what is about to happen.
                    onPointerMove={() => setActiveId(item.id)}
                    // Keeps focus in the input when the option is clicked.
                    // Without it the caret leaves the field on mousedown, and the
                    // palette that was typeable a moment ago is not.
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => run(item)}
                    className={cn(
                      "flex cursor-default select-none items-center gap-2 rounded-control px-2 py-2 text-sm",
                      "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
                      "data-[active]:bg-surface-hover",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint === undefined ? null : (
                      <span className="truncate text-xs text-text-subtle">{item.hint}</span>
                    )}
                    {item.shortcut === undefined ? null : (
                      // `aria-hidden`: the shortcut is an affordance for the eye,
                      // and read aloud in the middle of an option it becomes part
                      // of the command's name.
                      <kbd
                        aria-hidden="true"
                        className="shrink-0 rounded-control border border-border px-1.5 py-0.5 text-xs text-text-subtle"
                      >
                        {item.shortcut}
                      </kbd>
                    )}
                  </div>
                );
              });

              // A group with a heading is a labelled `role="group"`; the
              // unlabelled one is not a group at all, and wrapping it in one
              // would add a level to the accessibility tree that says nothing.
              if (group.label === undefined) {
                return <Fragment key="ungrouped">{options}</Fragment>;
              }

              return (
                <div
                  key={group.label}
                  role="group"
                  aria-label={group.label}
                  data-slot="command-group"
                >
                  <div
                    aria-hidden="true"
                    className="px-2 py-1 text-xs font-medium text-text-subtle"
                  >
                    {group.label}
                  </div>
                  {options}
                </div>
              );
            })}
          </div>

          {/* Always mounted, empty when there are results. A live region that
              appears with its message already in it is announced by some screen
              readers and not others; one that is present and then fills in is
              announced by all of them. */}
          <p
            role="status"
            data-slot="command-empty"
            className={cn(
              "px-3 pb-3 text-center text-sm text-text-subtle",
              results.length > 0 && "sr-only",
            )}
          >
            {results.length === 0 ? emptyMessage : ""}
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
