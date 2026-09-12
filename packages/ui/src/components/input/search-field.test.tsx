import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { SearchField } from "./search-field";

/**
 * A search field is a text box, a glyph and a button, and the parts that are not
 * the browser's are the ones worth pinning down: the query as a string rather
 * than an event, the clear button that exists only when it has something to do
 * and puts focus back where the typing was, and the two ways to empty the field
 * — because a keyboard user never touches the button.
 */
describe("SearchField", () => {
  it("is a search box named by its label", () => {
    render(<SearchField aria-label="Search library" />);

    // `type="search"`, so the role is `searchbox` and not `textbox`: assistive
    // technology announces it as the thing it is.
    expect(screen.getByRole("searchbox", { name: "Search library" })).toBeInTheDocument();
  });

  it("reports the whole query on every keystroke", async () => {
    const onValueChange = vi.fn();
    render(<SearchField aria-label="Search library" onValueChange={onValueChange} />);

    await userEvent.type(screen.getByRole("searchbox"), "dune");

    // The string, not the event: the value is what a search field is for, and it
    // is what the clear button has to set — a caller handed the event would
    // reach into `event.target.value` for it every time.
    expect(onValueChange.mock.calls).toEqual([["d"], ["du"], ["dun"], ["dune"]]);
  });

  it("starts from the query it is given", () => {
    render(<SearchField aria-label="Search library" defaultValue="dune" />);
    expect(screen.getByRole("searchbox")).toHaveValue("dune");
  });

  it("leaves the query to the caller once one is passed", async () => {
    const onValueChange = vi.fn();
    render(<SearchField aria-label="Search library" value="dune" onValueChange={onValueChange} />);

    await userEvent.type(screen.getByRole("searchbox"), "!");

    expect(onValueChange).toHaveBeenCalledWith("dune!");
    // The prop is the truth, so the field still reads the old query.
    expect(screen.getByRole("searchbox")).toHaveValue("dune");
  });

  it("offers no clear button until there is something to clear", async () => {
    // A button that is always there and usually does nothing is a control the
    // user has to test before trusting.
    render(<SearchField aria-label="Search library" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    await userEvent.type(screen.getByRole("searchbox"), "d");
    expect(screen.getByRole("button", { name: "Clear search" })).toBeInTheDocument();
  });

  it("empties the field, reports it, and puts the caret back", async () => {
    const onValueChange = vi.fn();
    render(
      <SearchField aria-label="Search library" defaultValue="dune" onValueChange={onValueChange} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(onValueChange).toHaveBeenLastCalledWith("");
    // The button is gone the instant it is clicked, so focus has to have been
    // moved deliberately — otherwise it falls to `<body>` and a keyboard user
    // starts over from the top of the page.
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("reaches the clear button from the keyboard", async () => {
    render(<SearchField aria-label="Search library" defaultValue="dune" />);

    await userEvent.tab();
    expect(screen.getByRole("searchbox")).toHaveFocus();

    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Clear search" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("searchbox")).toHaveValue("");
  });

  it("empties the field on Escape", async () => {
    // The gesture the browser's own search fields accept, and the reason this
    // component needs no button for a keyboard user.
    const onValueChange = vi.fn();
    render(
      <SearchField aria-label="Search library" defaultValue="dune" onValueChange={onValueChange} />,
    );

    await userEvent.tab();
    await userEvent.keyboard("{Escape}");

    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(onValueChange).toHaveBeenLastCalledWith("");
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("leaves Escape alone when the caller has claimed it", async () => {
    // A caller that closes its command palette on Escape says so by calling
    // `preventDefault()`, and this component stands down rather than clearing a
    // query the user is about to abandon anyway.
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn((event: React.KeyboardEvent) => event.preventDefault());
    render(
      <SearchField
        aria-label="Search library"
        defaultValue="dune"
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
      />,
    );

    await userEvent.tab();
    await userEvent.keyboard("{Escape}");

    expect(onKeyDown).toHaveBeenCalled();
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole("searchbox")).toHaveValue("dune");
  });

  it("takes the clear button's name from the caller", () => {
    render(<SearchField aria-label="Filter artists" defaultValue="bowie" clearLabel="Reset" />);
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
  });

  it("offers nothing to click while disabled", async () => {
    render(<SearchField aria-label="Search library" defaultValue="dune" disabled />);

    // The button is a sibling of the input rather than a child of it, so
    // `disabled` does not reach it by itself: without the check it would sit
    // there looking live over an inert field, and change the query.
    expect(screen.getByRole("searchbox")).toBeDisabled();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    await userEvent.tab();
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
  });

  it("puts className on the wrapper, not the input", () => {
    const { container } = render(<SearchField aria-label="Search library" className="w-72" />);

    // The field as it is placed on the page is the icon and the button too, so
    // the wrapper is what a caller sizes — sizing only the input would leave the
    // clear button floating outside a narrow box.
    const wrapper = container.firstElementChild;
    expect(wrapper).toHaveAttribute("data-slot", "search-field");
    expect((wrapper?.className ?? "").split(/\s+/)).toContain("w-72");
    expect(screen.getByRole("searchbox").className).not.toContain("w-72");
  });

  it("forwards a ref to the input", () => {
    const ref = createRef<HTMLInputElement>();
    render(<SearchField ref={ref} aria-label="Search library" />);

    ref.current?.focus();
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });
});
