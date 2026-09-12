import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Checkbox } from "./checkbox";

/**
 * A checkbox is a `<button role="checkbox">` here, not an `<input>`, and the
 * distance between the two is what these tests are for: the name still has to
 * come from a `<label>`, the key still has to be Space, `mixed` still has to be
 * announced as mixed, and the value still has to reach the form.
 */
describe("Checkbox", () => {
  it("is named by the label it is associated with", () => {
    render(
      <>
        <Checkbox id="remember" />
        <label htmlFor="remember">Remember this device</label>
      </>,
    );
    expect(screen.getByRole("checkbox", { name: "Remember this device" })).toBeInTheDocument();
  });

  it("takes an aria-label where there is no room for a label", () => {
    render(<Checkbox aria-label="Select All" />);
    expect(screen.getByRole("checkbox", { name: "Select All" })).toBeInTheDocument();
  });

  it("starts unchecked and is checked after a click", async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Shuffle" onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("checkbox", { name: "Shuffle" });
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(control).toHaveAttribute("data-state", "unchecked");

    await userEvent.click(control);

    expect(control).toHaveAttribute("aria-checked", "true");
    expect(control).toHaveAttribute("data-state", "checked");
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("toggles with Space from the keyboard", async () => {
    // The key a checkbox answers to, and the one a keyboard user reaches for
    // without thinking. Radix's button gives it to us; a `<div role="checkbox">`
    // would not.
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Shuffle" onCheckedChange={onCheckedChange} />);

    await userEvent.tab();
    expect(screen.getByRole("checkbox", { name: "Shuffle" })).toHaveFocus();

    await userEvent.keyboard(" ");
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);

    await userEvent.keyboard(" ");
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });

  it("announces an indeterminate box as mixed", () => {
    // `mixed` is a third state a screen reader reports as neither checked nor
    // unchecked — "some of the selected tracks are subtitled". It is not
    // `aria-checked="false"`, and a wrapper that narrowed the prop to a boolean
    // would quietly turn "some" into "none".
    render(<Checkbox aria-label="Subtitles for all" checked="indeterminate" />);

    const control = screen.getByRole("checkbox", { name: "Subtitles for all" });
    expect(control).toHaveAttribute("aria-checked", "mixed");
    expect(control).toHaveAttribute("data-state", "indeterminate");
  });

  it("resolves an indeterminate box to checked when it is clicked", async () => {
    // The intermediate state is a summary of the children, so the next click can
    // only mean "all of them" — going back to unchecked from "some" would throw
    // away the choices underneath.
    const onCheckedChange = vi.fn();
    render(
      <Checkbox
        aria-label="Subtitles for all"
        defaultChecked="indeterminate"
        onCheckedChange={onCheckedChange}
      />,
    );

    const control = screen.getByRole("checkbox", { name: "Subtitles for all" });
    await userEvent.click(control);

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(control).toHaveAttribute("aria-checked", "true");
  });

  it("leaves the value to the caller once one is passed", async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Shuffle" checked={false} onCheckedChange={onCheckedChange} />);

    await userEvent.click(screen.getByRole("checkbox", { name: "Shuffle" }));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("checkbox", { name: "Shuffle" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("cannot be toggled while disabled", async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Shuffle" disabled onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("checkbox", { name: "Shuffle" });
    expect(control).toBeDisabled();

    await userEvent.click(control);
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(control).toHaveAttribute("aria-checked", "false");
  });

  it("does not submit the form it is in", async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Checkbox aria-label="Shuffle" />
      </form>,
    );

    await userEvent.click(screen.getByRole("checkbox", { name: "Shuffle" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("carries its value into a form when it has a name", () => {
    render(
      <form>
        <Checkbox name="shuffle" value="yes" defaultChecked aria-label="Shuffle" />
      </form>,
    );

    const form = screen.getByRole("checkbox", { name: "Shuffle" }).closest("form");
    expect(new FormData(form as HTMLFormElement).get("shuffle")).toBe("yes");
  });

  it("lets a caller override the box", () => {
    render(<Checkbox aria-label="Shuffle" className="size-10" />);

    const classes = screen.getByRole("checkbox", { name: "Shuffle" }).className;
    expect(classes).toContain("size-10");
    expect(classes).not.toContain("size-(--control-height-sm)");
  });

  it("forwards a ref to the DOM node", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Checkbox ref={ref} aria-label="Shuffle" />);

    ref.current?.focus();
    expect(screen.getByRole("checkbox", { name: "Shuffle" })).toHaveFocus();
  });
});
