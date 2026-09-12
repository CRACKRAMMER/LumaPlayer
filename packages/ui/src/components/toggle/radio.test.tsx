import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Radio, RadioGroup } from "./radio";

/**
 * A radio group is four behaviours pretending to be a row of circles: one
 * selection, arrow keys that move it, a single tab stop for the whole group,
 * and a value for the form. Radix implements all four; these tests are here
 * because a wrapper is exactly where any of them can go missing without the
 * component looking any different.
 */
describe("RadioGroup", () => {
  it("names the group and each of its radios", () => {
    render(
      <>
        <h3 id="quality">Autoplay quality</h3>
        <RadioGroup aria-labelledby="quality" defaultValue="high">
          <Radio id="low" value="low" />
          <label htmlFor="low">Low</label>
          <Radio id="high" value="high" />
          <label htmlFor="high">High</label>
        </RadioGroup>
      </>,
    );

    // Two different names: the group's says what is being chosen, each radio's
    // says which choice it is. A group with no name is announced as a group of
    // radios with no idea what they are for.
    expect(screen.getByRole("radiogroup", { name: "Autoplay quality" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Low" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "High" })).toBeInTheDocument();
  });

  it("marks the selected radio and only that one", () => {
    render(
      <RadioGroup aria-label="Quality" defaultValue="high">
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    expect(screen.getByRole("radio", { name: "Low" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: "High" })).toHaveAttribute("aria-checked", "true");
  });

  it("reports the value of the radio that was clicked", async () => {
    const onValueChange = vi.fn();
    render(
      <RadioGroup aria-label="Quality" defaultValue="low" onValueChange={onValueChange}>
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    await userEvent.click(screen.getByRole("radio", { name: "High" }));

    expect(onValueChange).toHaveBeenCalledWith("high");
    expect(screen.getByRole("radio", { name: "High" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Low" })).toHaveAttribute("aria-checked", "false");
  });

  it("moves the selection with the arrow keys", async () => {
    // Both halves of the radio-group contract at once: the arrow moves focus,
    // and the selection follows it. An implementation that only moved focus
    // would look right and leave the value behind; one that only changed the
    // value would strand the keyboard user on the radio they just left.
    //
    // The arrow is held (`{ArrowDown>}`) rather than pressed and released in one
    // statement, because Radix selects the newly focused radio from its focus
    // handler, guarded by a document-level "an arrow key is down" flag that the
    // keyup clears. `userEvent.keyboard("{ArrowDown}")` sends both in the same
    // tick, which no finger and no browser does — the focus lands a task later,
    // by which time the flag is gone and nothing is selected.
    const onValueChange = vi.fn();
    render(
      <RadioGroup aria-label="Quality" defaultValue="low" onValueChange={onValueChange}>
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="medium" value="medium" />
        <label htmlFor="medium">Medium</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Low" })).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();

    await userEvent.keyboard("{ArrowDown>}");
    await userEvent.keyboard("{/ArrowDown}");
    expect(onValueChange).toHaveBeenLastCalledWith("high");

    // And back the other way, which is the direction a wrapper that only ever
    // moved forward gets wrong.
    await userEvent.keyboard("{ArrowUp>}");
    await userEvent.keyboard("{/ArrowUp}");
    expect(onValueChange).toHaveBeenLastCalledWith("medium");
    expect(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  });

  it("is one tab stop, not one per radio", async () => {
    // The whole point of a roving tabindex: Tab enters the group at the selected
    // radio and leaves it, rather than making the user press Tab once per
    // option. Twenty choices should not be twenty tab stops.
    render(
      <>
        <RadioGroup aria-label="Quality" defaultValue="medium">
          <Radio id="low" value="low" />
          <label htmlFor="low">Low</label>
          <Radio id="medium" value="medium" />
          <label htmlFor="medium">Medium</label>
          <Radio id="high" value="high" />
          <label htmlFor="high">High</label>
        </RadioGroup>
        <button type="button">Done</button>
      </>,
    );

    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();
  });

  it("skips a disabled radio with the arrow keys", async () => {
    render(
      <RadioGroup aria-label="Quality" defaultValue="low">
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="medium" value="medium" disabled />
        <label htmlFor="medium">Medium</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    await userEvent.tab();
    await userEvent.keyboard("{ArrowDown}");

    // Straight past the disabled option, which is what a keyboard user expects:
    // an arrow key that appears to do nothing at all is worse than one that
    // skips.
    expect(screen.getByRole("radio", { name: "High" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Medium" })).toBeDisabled();
  });

  it("leaves the selection to the caller once a value is passed", async () => {
    const onValueChange = vi.fn();
    render(
      <RadioGroup aria-label="Quality" value="low" onValueChange={onValueChange}>
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    await userEvent.click(screen.getByRole("radio", { name: "High" }));

    expect(onValueChange).toHaveBeenCalledWith("high");
    expect(screen.getByRole("radio", { name: "High" })).toHaveAttribute("aria-checked", "false");
  });

  it("disables every radio in the group at once", async () => {
    const onValueChange = vi.fn();
    render(
      <RadioGroup aria-label="Quality" defaultValue="low" disabled onValueChange={onValueChange}>
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
        <Radio id="high" value="high" />
        <label htmlFor="high">High</label>
      </RadioGroup>,
    );

    const high = screen.getByRole("radio", { name: "High" });
    expect(high).toBeDisabled();

    await userEvent.click(high);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("lets a caller lay the group out", () => {
    render(
      <RadioGroup aria-label="Quality" className="flex-row gap-6">
        <Radio id="low" value="low" />
        <label htmlFor="low">Low</label>
      </RadioGroup>,
    );

    // A horizontal set of radios is the same component with two classes on it,
    // which only works if the caller's layout beats the default column.
    const group = screen.getByRole("radiogroup", { name: "Quality" }).className;
    expect(group).toContain("flex-row");
    expect(group).toContain("gap-6");
    expect(group).not.toContain("flex-col");
    expect(group).not.toContain("gap-2");
  });

  it("forwards a ref to the group and to a radio", () => {
    const group = createRef<HTMLDivElement>();
    const radio = createRef<HTMLButtonElement>();
    render(
      <RadioGroup ref={group} aria-label="Quality" defaultValue="low">
        <Radio ref={radio} id="low" value="low" />
        <label htmlFor="low">Low</label>
      </RadioGroup>,
    );

    expect(group.current).toContainElement(screen.getByRole("radio", { name: "Low" }));
    radio.current?.focus();
    expect(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  });
});
