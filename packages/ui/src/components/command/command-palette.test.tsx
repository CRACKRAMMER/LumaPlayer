import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import {
  CommandPalette,
  filterCommands,
  groupCommands,
  nextEnabledIndex,
  scoreCommand,
} from "./command-palette";
import type { CommandItem } from "./command-palette";

/**
 * Tests for the command palette.
 *
 * The ranking is tested as a plain function against a table of cases, because
 * ranking is where the opinions live and a ranking bug is not visible from the
 * DOM: "the list is sorted oddly for one query" is a bug report, and "pbs ranks
 * above Playback speed" is a test.
 *
 * The palette itself is tested through the keyboard, because that is the claim
 * the component makes — a user should be able to open it, find a command and run
 * it without touching the list. Every keyboard assertion goes through the input's
 * `aria-activedescendant`, which is the same pointer a screen reader follows, so
 * the tests check the accessible model rather than the highlight colour.
 */

const COMMANDS: readonly CommandItem[] = [
  { id: "open-file", label: "Open file", group: "Library", shortcut: "Ctrl+O" },
  { id: "open-library", label: "Open library", group: "Library" },
  { id: "playback-speed", label: "Playback speed", keywords: ["rate", "speed"], group: "Playback" },
  { id: "play-pause", label: "Play / pause", group: "Playback", shortcut: "Space" },
  { id: "quit", label: "Quit", disabled: true },
];

describe("scoreCommand", () => {
  it("has no score for a command the query does not match", () => {
    expect(scoreCommand({ id: "a", label: "Open file" }, "zzz")).toBeNull();
  });

  it("scores every command equally for an empty query", () => {
    // Not zero-and-filtered: equal scores are what leave the caller's own
    // ordering alone until the user has actually typed something.
    expect(scoreCommand({ id: "a", label: "Open file" }, "")).toBe(0);
    expect(scoreCommand({ id: "b", label: "Quit" }, "   ")).toBe(0);
  });

  it("ranks the kinds of match in the order the policy says", () => {
    // exact > prefix > start of a word > anywhere > subsequence, which is the
    // ladder written at the top of the ranking function.
    const score = (label: string, query: string) => scoreCommand({ id: label, label }, query) ?? -1;

    expect(score("play", "play")).toBeGreaterThan(score("playback", "play"));
    expect(score("playback", "play")).toBeGreaterThan(score("now playing", "play"));
    expect(score("now playing", "play")).toBeGreaterThan(score("auto-playlist", "ali"));
  });

  it("ranks a match on the label above the same match on a keyword", () => {
    const byLabel = scoreCommand({ id: "a", label: "Speed" }, "speed") ?? -1;
    const byKeyword =
      scoreCommand({ id: "b", label: "Playback", keywords: ["speed"] }, "speed") ?? -1;

    // The label is what the user is reading; a keyword is what they might have
    // typed. When the two disagree, the visible one wins.
    expect(byLabel).toBeGreaterThan(byKeyword);
  });

  it("prefers the shorter match when two are otherwise equal", () => {
    const short = scoreCommand({ id: "a", label: "Play" }, "pl") ?? -1;
    const long = scoreCommand({ id: "b", label: "Playback speed (restart)" }, "pl") ?? -1;

    expect(short).toBeGreaterThan(long);
  });

  it("matches a word start inside a separated label", () => {
    // "open.file" and "playback-speed" are how commands are named in a registry;
    // a query on the second word has to find them.
    expect(scoreCommand({ id: "a", label: "Playback speed" }, "speed")).not.toBeNull();
    expect(scoreCommand({ id: "a", label: "open.file" }, "file")).not.toBeNull();
  });
});

describe("filterCommands", () => {
  it("returns the caller's list untouched for an empty query", () => {
    // Identity, not equality: the palette is rendered on every keystroke and a
    // copy would be a new array prop every time.
    expect(filterCommands(COMMANDS, "")).toBe(COMMANDS);
    expect(filterCommands(COMMANDS, "  ")).toBe(COMMANDS);
  });

  it("drops what does not match and keeps the caller's order on a tie", () => {
    const filtered = filterCommands(COMMANDS, "open");
    expect(filtered.map((item) => item.id)).toEqual(["open-file", "open-library"]);
  });

  it("puts the best match first", () => {
    const filtered = filterCommands(COMMANDS, "play");
    // "Play / pause" beats "Playback speed" — the shorter label, one rung up on
    // the ladder or the length tie-break, either way the one the user meant.
    expect(filtered[0]?.id).toBe("play-pause");
  });

  it("finds a command by a subsequence, last resort though it is", () => {
    expect(filterCommands(COMMANDS, "plbk").map((item) => item.id)).toContain("playback-speed");
  });
});

describe("groupCommands", () => {
  it("groups in first-appearance order, keeping the ungrouped together", () => {
    const groups = groupCommands(COMMANDS);

    expect(groups.map((group) => group.label)).toEqual(["Library", "Playback", undefined]);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(["open-file", "open-library"]);
  });

  it("has nothing to say about an empty list", () => {
    expect(groupCommands([])).toEqual([]);
  });
});

describe("nextEnabledIndex", () => {
  it("skips disabled commands rather than landing on them", () => {
    // An option the arrow keys can reach but Enter cannot activate is a dead end
    // the user has to back out of.
    expect(nextEnabledIndex(COMMANDS, 3, 1)).toBe(3);
    expect(nextEnabledIndex([...COMMANDS, { id: "last", label: "Last" }], 3, 1)).toBe(5);
  });

  it("does not wrap at the ends", () => {
    // The list is ranked, so the last option is the least likely answer:
    // wrapping to it from the top is a jump with no signal, and it makes
    // arrowing past the answer reorder the user's model of the list.
    expect(nextEnabledIndex(COMMANDS, 0, -1)).toBe(0);
    expect(nextEnabledIndex(COMMANDS, 3, 1)).toBe(3);
  });

  it("treats a `from` outside the list as the edge, which is Home and End", () => {
    expect(nextEnabledIndex(COMMANDS, -1, 1)).toBe(0);
    expect(nextEnabledIndex(COMMANDS, COMMANDS.length, -1)).toBe(3);
  });

  it("has nothing to move to in an empty or all-disabled list", () => {
    expect(nextEnabledIndex([], -1, 1)).toBe(-1);
    expect(nextEnabledIndex([{ id: "a", label: "A", disabled: true }], -1, 1)).toBe(-1);
  });
});

/** The palette with the state an application would hold, so it can close itself. */
function Harness({
  items = COMMANDS,
  onSelect = () => {},
  ...props
}: {
  items?: readonly CommandItem[];
  onSelect?: (item: CommandItem) => void;
} & Partial<ComponentProps<typeof CommandPalette>>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open palette
      </button>
      <CommandPalette
        items={items}
        onSelect={onSelect}
        open={open}
        onOpenChange={setOpen}
        {...props}
      />
    </>
  );
}

const input = () => screen.getByRole("combobox", { name: "Command palette" });
const options = () => screen.getAllByRole("option");
/** The option the palette says is active, which is what a reader announces. */
const activeOption = () => {
  const id = input().getAttribute("aria-activedescendant");
  return id === null ? null : document.getElementById(id);
};

describe("CommandPalette", () => {
  const open = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Open palette" }));
    return input();
  };

  it("is closed until it is opened, and then is a dialog with a search field", async () => {
    render(<Harness />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await open();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(input()).toHaveFocus();
    // The input owns the listbox: this is the combobox pattern, and it is what
    // tells a screen reader that the thing being typed into has options.
    expect(input()).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
    expect(input()).toHaveAttribute("aria-expanded", "true");
  });

  it("lists every command, grouped, until a query narrows it", async () => {
    render(<Harness />);
    await open();

    expect(options()).toHaveLength(COMMANDS.length);
    expect(screen.getByRole("group", { name: "Library" })).toBeInTheDocument();

    await userEvent.type(input(), "open");
    expect(options().map((option) => option.textContent)).toEqual([
      "Open fileCtrl+O",
      "Open library",
    ]);
  });

  it("highlights the best match so Enter always runs something", async () => {
    render(<Harness />);
    await open();

    expect(activeOption()).toHaveTextContent("Open file");
    expect(activeOption()).toHaveAttribute("aria-selected", "true");

    // Typing re-ranks, and the highlight follows — which is why the active
    // option is held as an id and not an index: an index would point at whatever
    // command now happens to be third.
    await userEvent.type(input(), "playb");
    expect(activeOption()).toHaveTextContent("Playback speed");
  });

  it("runs the highlighted command on Enter, without leaving the field", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await open();

    await userEvent.keyboard("{ArrowDown}{Enter}");

    // Focus never left the input: typing and arrowing are the same interaction,
    // and the alternative — moving focus into the list — loses the query on the
    // first keystroke.
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "open-library" }));
  });

  it("walks the list with the arrows, skipping what cannot be run", async () => {
    render(<Harness />);
    await open();

    // "Quit" is disabled and last: the arrows stop before it rather than landing
    // on a command that Enter cannot activate.
    await userEvent.keyboard("{End}");
    expect(activeOption()).toHaveTextContent("Play / pause");

    await userEvent.keyboard("{Home}");
    expect(activeOption()).toHaveTextContent("Open file");

    await userEvent.keyboard("{ArrowUp}");
    expect(activeOption()).toHaveTextContent("Open file");
  });

  it("closes itself and clears the query once a command is run", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await open();

    await userEvent.click(screen.getByRole("option", { name: /Open library/ }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Reopening starts clean: a palette that remembers the last query is one
    // where the second use is spent deleting the first one's input.
    await open();
    expect(input()).toHaveValue("");
  });

  it("stays open for a command that toggles something", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} closeOnSelect={false} />);
    await open();

    await userEvent.click(screen.getByRole("option", { name: /Playback speed/ }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("does not run a disabled command", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await open();

    await userEvent.click(screen.getByRole("option", { name: "Quit" }));

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("says so, in a live region, when nothing matches", async () => {
    render(<Harness />);
    await open();

    // The region is mounted from the start and filled in on demand: a live
    // region that appears with its message already in it is announced by some
    // screen readers and not others.
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.className).toContain("sr-only");

    await userEvent.type(input(), "zzzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(status).toHaveTextContent("No matching commands");
    // Visible when it is the only thing there is to read.
    expect(status.className).not.toContain("sr-only");
  });

  it("closes on Escape", async () => {
    render(<Harness />);
    await open();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lets a caller replace the ranking", async () => {
    render(<Harness filter={(items) => [...items].reverse()} />);
    await open();

    expect(options()[0]).toHaveTextContent("Quit");
  });

  it("is named by its title, which is also the input's label", async () => {
    render(<Harness title="Quick actions" description="Search for a command" />);
    await userEvent.click(screen.getByRole("button", { name: "Open palette" }));

    // Both names are needed and neither is visible: the dialog has to be
    // announceable, and the field inside it has to be labelled.
    expect(screen.getByRole("dialog", { name: "Quick actions" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Quick actions" })).toBeInTheDocument();
  });
});
