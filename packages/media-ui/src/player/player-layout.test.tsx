import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PlayerLayout } from "./player-layout";

describe("PlayerLayout", () => {
  it("keeps the playing surface mounted when the user changes layouts", () => {
    const media = <video data-testid="playing-surface" />;
    const slots = { media, metadata: <h2>Track</h2>, transport: <button>Pause</button> };
    const { rerender } = render(<PlayerLayout preset="listening" {...slots} />);
    const surface = screen.getByTestId("playing-surface");

    rerender(<PlayerLayout preset="theater" {...slots} />);

    expect(screen.getByTestId("playing-surface")).toBe(surface);
    expect(screen.getByRole("heading", { name: "Track" })).toBeInTheDocument();
  });
});
