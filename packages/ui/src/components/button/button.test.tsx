import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Button, buttonVariants } from "./button";

/**
 * The conventions every component test in this package follows, and why.
 *
 * **Query by role and name.** `getByRole("button", { name: "Play" })` is the
 * same query a screen reader makes. `getByText` passes for a `<div>` with a
 * click handler and a `<span>` inside it, which is the component this package
 * exists to not be.
 *
 * **Assert behaviour, not class strings.** `expect(className).toContain("px-3.5")`
 * fails the moment a spacing value is tuned, and it fails loudly on a change
 * nobody would call a bug — which trains people to update the assertion without
 * reading it. Where a variant matters, the assertion is that two variants differ
 * and which one the component *says* it is (`data-variant`), which is the
 * contract consumers actually depend on.
 *
 * **`userEvent`, not `fireEvent`.** `fireEvent.click` dispatches one synthetic
 * event and skips the focus, pointer and keyboard steps a real interaction goes
 * through — so a component that only works when clicked by a mouse, or only when
 * focus has already been set, passes.
 */
describe("Button", () => {
  it("renders a button whose accessible name is its label", () => {
    render(<Button>Play</Button>);
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("does not submit the form it is in unless asked to", async () => {
    // The HTML default for `<button>` is `type="submit"`. A component that
    // passes `type` through untouched turns every incidental button in a form —
    // "Cancel", "Add track", a clear button — into a submit button. This is the
    // single most consequential line in the component.
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button>Cancel</Button>
        <Button type="submit">Save</Button>
      </form>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSubmit).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("calls onClick when clicked", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Play</Button>);

    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not call onClick while disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Play
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Play" });
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is reachable and operable from the keyboard", async () => {
    // Tab, then Enter. A component that swaps the native element, or sets
    // `tabIndex={-1}` to keep a ring from showing, breaks here and nowhere else.
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Play</Button>);

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Play" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("renders as its child when asChild is set", async () => {
    // `preventDefault` because jsdom cannot navigate: without it the click
    // prints "Not implemented: navigation to another Document" and buries the
    // next real failure in noise.
    const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
    render(
      <Button asChild onClick={onClick}>
        <a href="/library">Library</a>
      </Button>,
    );

    // A link, with the link's own behaviour: what the status bar shows, what
    // middle-click does, and what "open in new tab" gives you.
    const link = screen.getByRole("link", { name: "Library" });
    expect(link).toHaveAttribute("href", "/library");

    await userEvent.click(link);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not put a button's type on a non-button child", async () => {
    // `type="button"` on an `<a>` is an invalid attribute that React warns
    // about. The prop is dropped rather than forwarded.
    render(
      <Button asChild>
        <a href="/library">Library</a>
      </Button>,
    );
    expect(screen.getByRole("link")).not.toHaveAttribute("type");
  });

  it("says which variant and size it is rendering", () => {
    render(
      <>
        <Button>default</Button>
        <Button variant="danger" size="lg">
          delete
        </Button>
      </>,
    );

    expect(screen.getByRole("button", { name: "default" })).toHaveAttribute(
      "data-variant",
      "secondary",
    );
    const danger = screen.getByRole("button", { name: "delete" });
    expect(danger).toHaveAttribute("data-variant", "danger");
    expect(danger).toHaveAttribute("data-size", "lg");
    expect(danger.className).not.toBe(
      screen.getByRole("button", { name: "default" }).className,
    );
  });

  it("marks the icon-only sizes, so a caller need not know their names", () => {
    render(
      <>
        <Button size="icon-md" aria-label="Play">
          <svg />
        </Button>
        <Button size="md">Open</Button>
      </>,
    );

    // Named by `aria-label`, which is what an icon-only button has instead of
    // text — the component cannot supply one, so the caller must.
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("data-icon-only", "");

    // The text button is not marked, and the attribute is absent rather than
    // `"false"` — so `[data-icon-only]` matches exactly the icon buttons.
    expect(screen.getByRole("button", { name: "Open" })).not.toHaveAttribute("data-icon-only");
  });

  it("lets a caller override a default the two would otherwise fight over", async () => {
    // `size="md"` supplies `px-3.5`; the caller supplies `px-10`. Concatenated,
    // which one wins is decided by the stylesheet, not by the order they were
    // written — `cn` resolves it so the caller's intent survives.
    render(<Button className="px-10">Play</Button>);
    const classes = screen.getByRole("button", { name: "Play" }).className;

    expect(classes).toContain("px-10");
    expect(classes).not.toContain("px-3.5");
  });

  it("forwards a ref to the DOM node", async () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>Play</Button>);

    // Focus through the ref: a ref that points at a wrapper component instead
    // of the element is the failure this catches.
    ref.current?.focus();
    expect(screen.getByRole("button", { name: "Play" })).toHaveFocus();
  });

  it("passes unknown DOM props through", () => {
    render(
      <Button title="Play the current item" aria-describedby="hint">
        Play
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Play" });
    expect(button).toHaveAttribute("title", "Play the current item");
    expect(button).toHaveAttribute("aria-describedby", "hint");
  });
});

describe("buttonVariants", () => {
  it("produces a class string for every variant and size", () => {
    // The recipe is exported so media controls can use it on elements that are
    // not a `Button`. That only works if every combination resolves.
    for (const variant of ["primary", "secondary", "ghost", "danger", "link"] as const) {
      for (const size of ["sm", "md", "lg", "icon-sm", "icon-md", "icon-lg"] as const) {
        const classes = buttonVariants({ variant, size });
        expect(classes).toContain("rounded-control");
        expect(classes).not.toContain("undefined");
      }
    }
  });

  it("gives the icon sizes no horizontal padding to fight with", () => {
    // `size-(--control-height-md)` and `p-0` are the whole difference; a stray
    // `px-3.5` here would make an icon button visibly wider than tall.
    expect(buttonVariants({ size: "icon-md" })).not.toMatch(/\bpx-/);
    expect(buttonVariants({ size: "md" })).toMatch(/\bpx-/);
  });
});
