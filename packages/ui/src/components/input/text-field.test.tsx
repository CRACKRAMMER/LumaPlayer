import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { TextField } from "./text-field";

/**
 * A styled `<input>`, and almost nothing else — the browser already implements
 * everything interesting about a text box, so there is little behaviour here to
 * get wrong and little to test. What is tested is the short list of things a
 * wrapper *can* break: the accessible name (nothing here can derive one, and an
 * unnamed input is announced as "edit text" and nothing more), the props that
 * have to survive the spread, the class merge, and the ref.
 */
describe("TextField", () => {
  it("is named by the label it is associated with", () => {
    render(
      <>
        <TextField id="title" />
        <label htmlFor="title">Title</label>
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toBeInTheDocument();
  });

  it("takes an aria-label where there is no room for a label", () => {
    render(<TextField aria-label="Search terms" />);
    expect(screen.getByRole("textbox", { name: "Search terms" })).toBeInTheDocument();
  });

  it("can be named by text that is already on the page", () => {
    render(
      <>
        <h3 id="title-heading">Title</h3>
        <TextField aria-labelledby="title-heading" />
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Title" })).toBeInTheDocument();
  });

  it("takes what is typed and reports every keystroke", async () => {
    // Snapshot inside the handler, not afterwards: an event is a live reference
    // to the input rather than a record of a moment, so reading
    // `event.target.value` from `mock.calls` at the end reports the finished
    // text once per call and would pass even for a component that only fired on
    // the last keystroke.
    const reported: string[] = [];
    render(
      <TextField aria-label="Title" onChange={(event) => reported.push(event.target.value)} />,
    );

    const field = screen.getByRole("textbox", { name: "Title" });
    await userEvent.type(field, "Blade Runner");

    expect(field).toHaveValue("Blade Runner");
    // Each call carries the whole value as it stands, which is the native
    // contract — the wrapper passes the event through rather than a rewritten
    // one, so `event.target.value` is what a caller already expects.
    expect(reported).toEqual([
      "B",
      "Bl",
      "Bla",
      "Blad",
      "Blade",
      "Blade ",
      "Blade R",
      "Blade Ru",
      "Blade Run",
      "Blade Runn",
      "Blade Runne",
      "Blade Runner",
    ]);
  });

  it("cannot be typed into while disabled", async () => {
    render(<TextField aria-label="Title" disabled defaultValue="Locked" />);

    const field = screen.getByRole("textbox", { name: "Title" });
    expect(field).toBeDisabled();

    await userEvent.type(field, "more");
    expect(field).toHaveValue("Locked");
  });

  it("passes the native attributes through untouched", () => {
    render(
      <TextField
        aria-label="Email"
        type="email"
        name="email"
        placeholder="you@example.com"
        required
        autoComplete="email"
        maxLength={40}
      />,
    );

    const field = screen.getByRole("textbox", { name: "Email" });
    expect(field).toHaveAttribute("type", "email");
    expect(field).toHaveAttribute("placeholder", "you@example.com");
    expect(field).toHaveAttribute("autocomplete", "email");
    expect(field).toHaveAttribute("maxlength", "40");
    expect(field).toBeRequired();
  });

  it("carries its value into a form when it has a name", async () => {
    render(
      <form>
        <TextField aria-label="Email" name="email" />
      </form>,
    );

    await userEvent.type(screen.getByRole("textbox", { name: "Email" }), "ada@example.com");

    const form = screen.getByRole("textbox", { name: "Email" }).closest("form");
    expect(new FormData(form as HTMLFormElement).get("email")).toBe("ada@example.com");
  });

  it("marks itself invalid with the attribute a screen reader reads", () => {
    // `aria-invalid` rather than an `invalid` prop: the red border and the
    // announcement hang off the same attribute, so they cannot disagree. Only
    // the attribute matters here; which classes it turns on is the stylesheet's
    // business and asserting them would pin the paint, not the contract.
    render(<TextField aria-label="Email" aria-invalid="true" />);
    expect(screen.getByRole("textbox", { name: "Email" })).toHaveAttribute("aria-invalid", "true");
  });

  it("lets a caller set its height", () => {
    render(<TextField aria-label="Title" className="h-(--control-height-lg)" />);

    // A field that matches the button beside it is the same component with one
    // class on it, which only works if the caller's height beats the default.
    const classes = screen.getByRole("textbox", { name: "Title" }).className;
    expect(classes).toContain("h-(--control-height-lg)");
    expect(classes).not.toContain("h-(--control-height-md)");
  });

  it("forwards a ref to the DOM node", () => {
    const ref = createRef<HTMLInputElement>();
    render(<TextField ref={ref} aria-label="Title" />);

    ref.current?.focus();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
  });
});
