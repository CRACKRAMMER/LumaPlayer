import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Switch } from "./switch";

/**
 * The switch is a `<button role="switch">` that Radix renders, and almost every
 * test here is about something a wrapper can break without changing how the
 * component looks: the label association, the key that toggles it, the fact that
 * it is not a submit button, and the hidden input that carries its value into a
 * form.
 */
describe("Switch", () => {
  it("is named by the label it is associated with", () => {
    render(
      <>
        <Switch id="subtitles" />
        <label htmlFor="subtitles">Subtitles</label>
      </>,
    );

    // A `<button>` is a labelable element, so this works the same way it does
    // for a checkbox — the common case needs no `aria-label`.
    expect(screen.getByRole("switch", { name: "Subtitles" })).toBeInTheDocument();
  });

  it("takes an aria-label for the cases a label cannot reach", () => {
    render(<Switch aria-label="Loop the current track" />);
    expect(screen.getByRole("switch", { name: "Loop the current track" })).toBeInTheDocument();
  });

  it("starts off and is on after a click", async () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Subtitles" onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("switch", { name: "Subtitles" });
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(control).toHaveAttribute("data-state", "unchecked");

    await userEvent.click(control);

    // Both halves matter: `aria-checked` is what is announced, `data-state` is
    // what the track and thumb are styled from, and a switch that moved without
    // announcing would be a switch a screen reader user cannot read.
    expect(control).toHaveAttribute("aria-checked", "true");
    expect(control).toHaveAttribute("data-state", "checked");
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("toggles from the keyboard", async () => {
    // Space is the switch's key; Enter is what a `<button>` does with a click.
    // A wrapper that rendered a `<div role="switch">` instead of Radix's button
    // would lose the first and be reachable with Tab into the bargain.
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Loop" onCheckedChange={onCheckedChange} />);

    await userEvent.tab();
    expect(screen.getByRole("switch", { name: "Loop" })).toHaveFocus();

    await userEvent.keyboard(" ");
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);

    await userEvent.keyboard("{Enter}");
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });

  it("leaves the value to the caller once one is passed", async () => {
    // Controlled: the prop is the truth, so the click is reported and the switch
    // does not move. That is not a bug in the component — it is the caller's
    // forgotten `setState` showing up as the switch that will not flip, which is
    // the most useful shape for that bug to take.
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Loop" checked={false} onCheckedChange={onCheckedChange} />);

    await userEvent.click(screen.getByRole("switch", { name: "Loop" }));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("switch", { name: "Loop" })).toHaveAttribute("aria-checked", "false");
  });

  it("reports both directions when it owns the value", async () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Loop" onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("switch", { name: "Loop" });
    await userEvent.click(control);
    await userEvent.click(control);

    expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
  });

  it("cannot be toggled while disabled", async () => {
    const onCheckedChange = vi.fn();
    render(<Switch aria-label="Loop" disabled onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("switch", { name: "Loop" });
    expect(control).toBeDisabled();

    await userEvent.click(control);
    await userEvent.tab();
    await userEvent.keyboard(" ");

    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(control).not.toHaveFocus();
  });

  it("does not submit the form it is in", async () => {
    // `<button>` defaults to `type="submit"`. A settings switch that also saves
    // the form is a spectacular bug, and it is one line of Radix to prevent.
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Switch aria-label="Subtitles" />
      </form>,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Subtitles" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("carries its value into a form when it has a name", () => {
    // The primitive renders a hidden checkbox beside the button for this. It is
    // easy to lose by restructuring the DOM around the switch, and impossible to
    // notice from the screen.
    render(
      <form>
        <Switch name="subtitles" value="on" defaultChecked aria-label="Subtitles" />
      </form>,
    );

    const form = screen.getByRole("switch", { name: "Subtitles" }).closest("form");
    expect(new FormData(form as HTMLFormElement).get("subtitles")).toBe("on");
  });

  it("lets a caller size it", () => {
    render(<Switch aria-label="Loop" className="w-24" />);

    // `w-24` and the component's own `w-12` are the same property, so `cn` picks
    // the caller's; without that, which one wins is decided by Tailwind's rule
    // order and the caller has no way to find out but looking.
    const classes = screen.getByRole("switch", { name: "Loop" }).className;
    expect(classes).toContain("w-24");
    expect(classes).not.toContain("w-12");
  });

  it("forwards a ref to the DOM node", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Switch ref={ref} aria-label="Loop" />);

    ref.current?.focus();
    expect(screen.getByRole("switch", { name: "Loop" })).toHaveFocus();
  });
});
