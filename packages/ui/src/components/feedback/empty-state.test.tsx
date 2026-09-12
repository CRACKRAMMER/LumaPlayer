import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Inbox, SearchX } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { EmptyState } from "./empty-state";

describe("EmptyState", () => {
  it("renders the caller's words, not its own", () => {
    render(<EmptyState title="Your library is empty" description="Add a folder to get started." />);

    expect(screen.getByText("Your library is empty")).toBeInTheDocument();
    expect(screen.getByText("Add a folder to get started.")).toBeInTheDocument();
  });

  it("renders whatever the caller passes as the action", async () => {
    // The point of the slot. A link stays a link — with its href, its
    // middle-click and its "open in new tab" — and a button stays a button.
    const onScan = vi.fn();
    render(
      <EmptyState
        title="Your library is empty"
        action={
          <>
            <a href="/settings/folders">Add a folder</a>
            <button type="button" onClick={onScan}>
              Scan now
            </button>
          </>
        }
      />,
    );

    const link = screen.getByRole("link", { name: "Add a folder" });
    expect(link).toHaveAttribute("href", "/settings/folders");

    await userEvent.click(screen.getByRole("button", { name: "Scan now" }));
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("does not invent an action the caller did not pass", () => {
    render(<EmptyState title="No results" />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="empty-state-action"]')).toBeNull();
  });

  it("keeps the icon out of the accessible reading", () => {
    render(<EmptyState icon={Inbox} title="Your library is empty" />);

    // Decoration: the title already says what the picture says, and the picture
    // says it in a vocabulary only sighted users have.
    const icon = document.querySelector('[data-slot="empty-state-icon"] svg');
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(document.querySelector('[data-slot="empty-state"]')?.textContent).toBe(
      "Your library is empty",
    );
  });

  it("is not a heading unless the caller says so", () => {
    // A paragraph by default: an empty state mounted inside a panel would
    // otherwise add a section to the document outline that the page did not
    // have, and the level it belongs at is not knowable from here.
    render(<EmptyState title="No results" />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("puts the title in the outline when the caller asks for a level", () => {
    render(<EmptyState icon={SearchX} title="No results for “bowie”" titleAs="h2" />);

    expect(
      screen.getByRole("heading", { level: 2, name: "No results for “bowie”" }),
    ).toBeInTheDocument();
  });

  it("takes the space it is given and lets a caller reshape it", () => {
    render(<EmptyState title="No results" className="py-24" />);

    const root = document.querySelector('[data-slot="empty-state"]');
    expect(root?.className).toContain("py-24");
    expect(root?.className).not.toContain("py-12");
  });
});
