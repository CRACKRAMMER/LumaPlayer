import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./select";

/**
 * Tests for the select.
 *
 * A select is mostly invisible until it is open, so the assertions are about the
 * four things that are wrong in most hand-rolled ones and that no amount of
 * styling fixes: the trigger announces itself as a combobox with a value, the
 * options are options (not divs with click handlers), the choice can be made
 * without a mouse, and a disabled option cannot be chosen by any route.
 *
 * The chosen value is read off the trigger's text rather than its styling —
 * `data-placeholder` is the one styling-adjacent assertion here, and it earns
 * its place because it is Radix's only signal for "nothing chosen yet", which is
 * what the trigger's muted colour keys off.
 */

const Quality = ({ onValueChange }: { onValueChange?: (value: string) => void }) => (
  <Select onValueChange={onValueChange}>
    <SelectTrigger aria-label="Quality">
      <SelectValue placeholder="Choose quality" />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="720">720p</SelectItem>
      <SelectItem value="1080">1080p</SelectItem>
      <SelectItem value="2160" disabled>
        4K
      </SelectItem>
    </SelectContent>
  </Select>
);

const trigger = () => screen.getByRole("combobox", { name: "Quality" });

describe("Select", () => {
  it("renders a combobox named by its label, showing the placeholder", () => {
    render(<Quality />);

    expect(trigger()).toBeInTheDocument();
    expect(trigger()).toHaveTextContent("Choose quality");
    expect(trigger()).toHaveAttribute("data-placeholder");
  });

  it("opens a listbox of options when clicked", async () => {
    render(<Quality />);

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await userEvent.click(trigger());

    expect(screen.getByRole("listbox")).toBeInTheDocument();
    // Named by their text, which is what `ItemText` exists for: a caller can put
    // a thumbnail or a badge in an option, and the part that is text is still
    // what the option is called.
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "720p",
      "1080p",
      "4K",
    ]);
  });

  it("chooses an option, reports it, and shows it on the trigger", async () => {
    const onValueChange = vi.fn();
    render(<Quality onValueChange={onValueChange} />);

    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole("option", { name: "1080p" }));

    expect(onValueChange).toHaveBeenCalledWith("1080");
    const chosen = trigger();
    expect(chosen).toHaveTextContent("1080p");
    // The placeholder marker goes away, which is the whole point of it — the
    // trigger stops being muted exactly when it stops being empty.
    expect(chosen).not.toHaveAttribute("data-placeholder");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("can be operated from the keyboard alone", async () => {
    const onValueChange = vi.fn();
    render(<Quality onValueChange={onValueChange} />);

    await userEvent.tab();
    expect(trigger()).toHaveFocus();

    // Enter opens it, the arrow keys move the highlight, Enter commits. A select
    // that only responds to clicks is the failure this catches.
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(trigger()).not.toHaveTextContent("Choose quality");
  });

  it("jumps to a value by typing its first letters", async () => {
    const onValueChange = vi.fn();
    render(<Quality onValueChange={onValueChange} />);

    await userEvent.tab();
    await userEvent.keyboard("1080");

    // Typeahead is the reason this is Radix's listbox and not a native
    // `<select>`'s: a long list of episodes is not navigable by arrow key.
    expect(onValueChange).toHaveBeenCalledWith("1080");
  });

  it("does not choose a disabled option", async () => {
    const onValueChange = vi.fn();
    render(<Quality onValueChange={onValueChange} />);

    await userEvent.click(trigger());
    const disabled = screen.getByRole("option", { name: "4K" });
    expect(disabled).toHaveAttribute("aria-disabled", "true");

    await userEvent.click(disabled);
    expect(onValueChange).not.toHaveBeenCalled();
    // Still open: a disabled option is a dead end, not a dismissal.
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // Radix hides the rest of the document from assistive technology while the
    // list is open — the modal behaviour that makes the trigger unreachable by
    // role here — so the trigger is read after closing.
    await userEvent.keyboard("{Escape}");
    expect(trigger()).toHaveTextContent("Choose quality");
  });

  it("groups options under a name a screen reader announces", async () => {
    render(
      <Select>
        <SelectTrigger aria-label="Audio track">
          <SelectValue placeholder="Choose a track" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>English</SelectLabel>
            <SelectItem value="en-5.1">5.1 surround</SelectItem>
            <SelectSeparator />
            <SelectItem value="en-stereo">Stereo</SelectItem>
          </SelectGroup>
          <SelectGroup>
            <SelectLabel>Commentary</SelectLabel>
            <SelectItem value="commentary">Director&apos;s commentary</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>,
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Audio track" }));

    // The heading is not an option — it is the group's name, wired up by Radix.
    expect(screen.getByRole("group", { name: "English" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Commentary" })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("renders what a controlled caller gives it", async () => {
    const { rerender } = render(
      <Select value="720">
        <SelectTrigger aria-label="Quality">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="720">720p</SelectItem>
          <SelectItem value="1080">1080p</SelectItem>
        </SelectContent>
      </Select>,
    );

    expect(trigger()).toHaveTextContent("720p");

    rerender(
      <Select value="1080">
        <SelectTrigger aria-label="Quality">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="720">720p</SelectItem>
          <SelectItem value="1080">1080p</SelectItem>
        </SelectContent>
      </Select>,
    );

    expect(trigger()).toHaveTextContent("1080p");
  });

  it("says which control size it is rendering", () => {
    render(
      <>
        <Select>
          <SelectTrigger aria-label="Small" size="sm">
            <SelectValue placeholder="sm" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">a</SelectItem>
          </SelectContent>
        </Select>
        <Select>
          <SelectTrigger aria-label="Large" size="lg">
            <SelectValue placeholder="lg" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">a</SelectItem>
          </SelectContent>
        </Select>
      </>,
    );

    // The size is the contract — a consumer styling the trigger keys off the
    // data attribute, not off the class that happens to encode the height.
    expect(screen.getByRole("combobox", { name: "Small" })).toHaveAttribute("data-size", "sm");
    expect(screen.getByRole("combobox", { name: "Large" })).toHaveAttribute("data-size", "lg");
  });
});
