import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Play, SkipBack } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { IconButton } from "./icon-button";

/**
 * The one thing worth testing about a wrapper this thin is the thing it exists
 * to enforce: that the button has a name, and that the name is not the icon.
 */
describe("IconButton", () => {
  it("is announced by its label, not by its icon", () => {
    render(<IconButton icon={Play} aria-label="Play" />);

    const button = screen.getByRole("button", { name: "Play" });
    expect(button).toBeInTheDocument();

    // The icon is decoration. Without `aria-hidden`, some screen readers
    // announce the SVG's title or its file name as well as the label.
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("clears the button's own opacity when disabled", async () => {
    // A disabled icon button is still visible — it is the transport control that
    // is unavailable, and hiding it would move every control beside it.
    const onClick = vi.fn();
    render(<IconButton icon={SkipBack} aria-label="Previous" disabled onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Previous" });
    expect(button).toBeDisabled();
    expect(button.className).toContain("disabled:opacity-50");

    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("maps its own sizes onto the button's icon sizes", () => {
    render(
      <>
        <IconButton icon={Play} aria-label="small" size="sm" />
        <IconButton icon={Play} aria-label="large" size="lg" />
      </>,
    );

    expect(screen.getByRole("button", { name: "small" })).toHaveAttribute("data-size", "icon-sm");
    expect(screen.getByRole("button", { name: "large" })).toHaveAttribute("data-size", "icon-lg");
  });

  it("is a ghost button by default and a real one when asked", () => {
    // The default is the toolbar case: no chrome until hovered, so a row of
    // controls over video does not become a row of boxes.
    render(
      <>
        <IconButton icon={Play} aria-label="default" />
        <IconButton icon={Play} aria-label="explicit" variant="primary" />
      </>,
    );

    expect(screen.getByRole("button", { name: "default" })).toHaveAttribute(
      "data-variant",
      "ghost",
    );
    expect(screen.getByRole("button", { name: "explicit" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
  });

  it("keeps a caller's className alongside its own", async () => {
    render(<IconButton icon={Play} aria-label="Play" className="text-danger" />);
    const button = screen.getByRole("button", { name: "Play" });

    expect(button.className).toContain("text-danger");
    expect(button).toHaveAttribute("data-slot", "icon-button");
  });
});
