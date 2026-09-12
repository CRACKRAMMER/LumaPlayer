import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Toggle } from "./toggle";

/**
 * A toggle is a button that stays down, and it is announced as one — `pressed`,
 * not `checked` and not `on`. That difference is the whole reason to have it
 * beside `Switch`, so most of what follows is about the button underneath: the
 * keys that press it, the size that has to match the buttons around it, and the
 * `type` that keeps it from submitting the form.
 */
describe("Toggle", () => {
  it("is a button whose name is its label", () => {
    render(<Toggle>Shuffle</Toggle>);

    const control = screen.getByRole("button", { name: "Shuffle" });
    expect(control).toHaveAttribute("aria-pressed", "false");
    expect(control).toHaveAttribute("data-state", "off");
  });

  it("is named by aria-label when the label is an icon", () => {
    render(
      <Toggle aria-label="Loop">
        <svg />
      </Toggle>,
    );

    // Nothing here can derive a name from a drawing, so the caller supplies one
    // — the same contract `IconButton` enforces by its type.
    expect(screen.getByRole("button", { name: "Loop" })).toBeInTheDocument();
  });

  it("presses and releases on click", async () => {
    const onPressedChange = vi.fn();
    render(<Toggle onPressedChange={onPressedChange}>Shuffle</Toggle>);

    const control = screen.getByRole("button", { name: "Shuffle" });

    await userEvent.click(control);
    expect(control).toHaveAttribute("aria-pressed", "true");
    expect(control).toHaveAttribute("data-state", "on");

    await userEvent.click(control);
    expect(control).toHaveAttribute("aria-pressed", "false");
    expect(control).toHaveAttribute("data-state", "off");

    expect(onPressedChange.mock.calls).toEqual([[true], [false]]);
  });

  it("presses from the keyboard with Space and Enter", async () => {
    const onPressedChange = vi.fn();
    render(<Toggle onPressedChange={onPressedChange}>Shuffle</Toggle>);

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Shuffle" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");

    expect(onPressedChange.mock.calls).toEqual([[true], [false]]);
  });

  it("leaves the pressed state to the caller once one is passed", async () => {
    const onPressedChange = vi.fn();
    render(
      <Toggle pressed={false} onPressedChange={onPressedChange}>
        Shuffle
      </Toggle>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Shuffle" }));

    expect(onPressedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button", { name: "Shuffle" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("cannot be pressed while disabled", async () => {
    const onPressedChange = vi.fn();
    render(
      <Toggle disabled onPressedChange={onPressedChange}>
        Shuffle
      </Toggle>,
    );

    const control = screen.getByRole("button", { name: "Shuffle" });
    expect(control).toBeDisabled();

    await userEvent.click(control);
    expect(onPressedChange).not.toHaveBeenCalled();
    expect(control).toHaveAttribute("aria-pressed", "false");
  });

  it("does not submit the form it is in", async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Toggle>Shuffle</Toggle>
      </form>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("says which size it is rendering, and the sizes differ", () => {
    render(
      <>
        <Toggle>default</Toggle>
        <Toggle size="sm">small</Toggle>
        <Toggle size="lg">large</Toggle>
      </>,
    );

    // The contract a toolbar depends on: a toggle is the same height as the
    // buttons beside it, and `data-size` is how a caller finds out which one it
    // asked for without reading class names.
    expect(screen.getByRole("button", { name: "default" })).toHaveAttribute("data-size", "md");
    expect(screen.getByRole("button", { name: "small" })).toHaveAttribute("data-size", "sm");
    expect(screen.getByRole("button", { name: "large" })).toHaveAttribute("data-size", "lg");

    expect(screen.getByRole("button", { name: "small" }).className).not.toBe(
      screen.getByRole("button", { name: "large" }).className,
    );
  });

  it("lets a caller override a height it would otherwise fight over", () => {
    render(<Toggle className="h-(--control-height-lg)">Shuffle</Toggle>);

    const classes = screen.getByRole("button", { name: "Shuffle" }).className;
    expect(classes).toContain("h-(--control-height-lg)");
    expect(classes).not.toContain("h-(--control-height-md)");
  });

  it("forwards a ref to the DOM node", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Toggle ref={ref}>Shuffle</Toggle>);

    ref.current?.focus();
    expect(screen.getByRole("button", { name: "Shuffle" })).toHaveFocus();
  });
});
