/**
 * The workbench, rendered as a test.
 *
 * A showcase is not product code and does not get the coverage a product
 * surface does — but it is not exempt either, and the reason it is here is
 * specific: every section is written against four packages' public APIs at
 * once, and the failure mode of getting one wrong is a blank panel that nobody
 * notices until they open that section. Writing these files by hand produced
 * exactly that class of mistake fifteen times over — a variant that does not
 * exist, a callback whose argument is a union, a settings field under a
 * different name — and every one of them typechecked only because the prop was
 * `any`-ish or the component was not rendered at all.
 *
 * So each block below asserts the section's own claim rather than that it
 * mounted. The tokens block checks both themes are on screen; the player block
 * drives the fake engine and reads the state machine's answer back; the
 * subtitles block checks the two layers render *different* text at the same
 * instant, which is the claim the whole two-layer design rests on.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ControlsSection } from "./controls-section";
import { LibrarySection } from "./library-section";
import { PlayerSection } from "./player-section";
import { SubtitlesSection } from "./subtitles-section";
import { TokensSection } from "./tokens-section";

describe("TokensSection", () => {
  it("shows every token the schema declares", () => {
    render(<TokensSection />);

    // One name per group, which is what makes this a check on the *grouping*:
    // a `TOKEN_GROUPS` entry the filter never matches renders an empty section
    // and no error anywhere, so the group has to be named to be seen.
    //
    // The names are the schema's, copied by hand on purpose. Reading them from
    // `TOKEN_NAMES` would compute the expectation from the list the filter used
    // and would pass no matter which group was dropped.
    const names = screen.getAllByRole("code").map((node) => node.textContent);
    expect(names).toContain("--color-accent");
    expect(names).toContain("--radius-control");
    expect(names).toContain("--control-height-md");
    expect(names).toContain("--motion-fast");
  });

  it("renders both themes for a themed token, so a stale stylesheet is visible", () => {
    render(<TokensSection />);

    // The swatch reads `var(--name)` while the label prints the schema's hex.
    // Both are on screen for a themed token, in both themes — which is what
    // makes a `tokens.css` that was not regenerated show up as a disagreement
    // rather than as a colour nobody looks at twice.
    const card = screen.getByText("--color-background").closest("article");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText("light")).toBeInTheDocument();
    expect(within(card as HTMLElement).getByText("dark")).toBeInTheDocument();
  });
});

describe("ControlsSection", () => {
  it("renders a disabled button as disabled, not merely dimmed", () => {
    render(<ControlsSection />);

    expect(screen.getByRole("button", { name: "Disabled" })).toBeDisabled();
    // The busy state is a disabled button with a spinner in it — there is no
    // `loading` prop — so it has to be disabled too, and it has to say it is
    // busy rather than leaving a screen reader to guess.
    const saving = screen.getByRole("button", { name: /Saving/ });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
  });

  it("names every icon-only control", () => {
    render(<ControlsSection />);

    // `IconButton` requires an `aria-label` because an icon is a drawing whose
    // name is not the action. This is the assertion that the requirement was
    // met everywhere rather than in the two places that were easy.
    for (const name of ["Play", "Pause", "Next", "Volume", "Settings", "Unavailable"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("queues a toast and takes it back", async () => {
    const user = userEvent.setup();
    render(<ControlsSection />);

    // "Danger toast", not "Danger": the section has two buttons whose subject is
    // the danger variant — one that *looks* dangerous and one that queues a
    // toast that is. Naming them apart is not a test convenience; two buttons
    // with one name is a workbench a screen reader cannot describe.
    await user.click(screen.getByRole("button", { name: "Danger toast" }));
    expect(await screen.findByText("The folder could not be read")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Dismiss all" }));
    expect(screen.queryByText("The folder could not be read")).not.toBeInTheDocument();
  });

  it("reports a chosen command without running anything", async () => {
    const user = userEvent.setup();
    render(<ControlsSection />);

    expect(screen.getByText("—")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Command palette" }));
    await user.click(await screen.findByRole("option", { name: /Add a folder/ }));

    // The palette reports; the caller decides. `lastCommand` on the page is the
    // proof the callback ran, and the console is not.
    expect(screen.getByText("folder")).toBeInTheDocument();
  });
});

describe("PlayerSection", () => {
  /** The readout row for a term, as the player section prints it. */
  function readout(term: string): string {
    const label = screen.getByText(term, { selector: "dt" });
    return label.nextElementSibling?.textContent ?? "";
  }

  it("starts on the loaded state the demo source was pushed into", () => {
    render(<PlayerSection />);

    // The load resolves before the module finishes evaluating, so the section's
    // first paint is already a loaded player rather than an idle one — which is
    // the point of building the demo outside React.
    //
    // `ready` and not `playing`, and the duration is the demo's own 3725 seconds
    // rather than the engine's invention. Both halves matter: a fake engine that
    // finishes its own load reports a zero-length media, which the state machine
    // reads as a live stream and prints as an infinite duration. That is exactly
    // what this row said before `autoLoad` was turned off in `demo-player.ts`.
    expect(readout("state")).toBe("ready");
    expect(readout("duration")).toBe("3725s (62:05)");
    expect(readout("audio track")).toBe("engine's choice");
  });

  it("moves the state machine from a button and says so", async () => {
    const user = userEvent.setup();
    render(<PlayerSection />);

    // Play first, and that ordering is the state machine's rule rather than the
    // test's convenience: `buffering` from `ready` is rejected with
    // `buffering-not-playing`, because nothing supplies data for a media that
    // has never started. A workbench that let a person press Buffer on an unloaded
    // player and did nothing would be a workbench whose buttons lie.
    await user.click(screen.getByTitle(/position advancing/));
    expect(readout("state")).toBe("playing");

    await user.click(screen.getByTitle(/the spinner/));
    expect(readout("state")).toBe("buffering");

    await user.click(screen.getByTitle(/back to playing, from wherever/));
    expect(readout("state")).toBe("playing");

    await user.click(screen.getByTitle(/seeking, then settling/));
    // 2106 seconds, formatted — the position the fake engine landed on rather
    // than the one it was aimed at.
    expect(readout("position")).toContain("35:06");
  });

  it("shows the two failures differently, because they are different", async () => {
    const user = userEvent.setup();
    render(<PlayerSection />);

    // The button's name is spelled out rather than matched loosely, because
    // `/retry/i` matches the driver buttons above it — "Fail (retryable)" is
    // one — and a test whose "no retry button" assertion is satisfied by the
    // absence of its own control is a test that proves nothing.
    const retry = (): HTMLElement | null => screen.queryByRole("button", { name: "Try again" });
    expect(retry()).toBeNull();

    await user.click(screen.getByRole("button", { name: "Fail (retryable)" }));
    expect(readout("state")).toBe("error");
    // The retry affordance is drawn by the viewport only when the caller gives
    // it one, and the caller only gives it one for a failure that could pass.
    expect(retry()).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Fail (permanent)" }));
    expect(readout("state")).toBe("error");
    expect(retry()).toBeNull();
  });

  it("prints capabilities rather than flattening an unknown one to false", () => {
    render(<PlayerSection />);

    // `"unknown"` is a real answer: a browser does not say whether its decoder
    // can step frames accurately. A UI that printed `false` would be inventing
    // a fact, and the readout is where that would be visible.
    expect(readout("capabilities")).toContain("frameAccurate:unknown");
  });
});

describe("LibrarySection", () => {
  it("renders every state at once, including the two that are unpleasant", () => {
    render(<LibrarySection />);

    // Every state, read off the contract the package itself publishes: a
    // `data-status` on `[data-slot="library-view"]` for the three states that
    // are a *region*, and a grid for the one that is content. Asserting the
    // whole set is the point — a section that quietly dropped the error
    // specimen would still render a perfectly good grid, and nothing else here
    // would notice.
    const statuses = [...document.querySelectorAll('[data-slot="library-view"]')].map((node) =>
      node.getAttribute("data-status"),
    );
    expect(statuses).toEqual(["loading", "empty", "error"]);

    // The loaded state is not a wrapper: `ready` renders the grid directly,
    // because there is nothing for a region to say. Two of them, one per
    // presentation.
    const presentations = [
      ...document.querySelectorAll('[data-slot="library-grid"]'),
    ].map((node) => node.getAttribute("data-presentation"));
    expect(presentations).toEqual(["grid", "list"]);

    // Loading has no words of its own — skeletons are `aria-hidden`, so the
    // region announces itself instead, and that announcement is the only thing
    // a screen reader gets while the library is coming in.
    expect(screen.getByRole("status")).toHaveTextContent("Loading your library");

    // The other two do have words, and they are the ones a person reads.
    expect(screen.getByText("No media yet")).toBeInTheDocument();
    expect(screen.getByText("The library could not be read.")).toBeInTheDocument();
  });

  it("offers a retry only where the screen passed one, and counts them", async () => {
    const user = userEvent.setup();
    render(<LibrarySection />);

    expect(screen.getByText(/retried/)).toHaveTextContent("retried 0 time(s)");

    await user.click(screen.getByRole("button", { name: /Try again|Retry/i }));

    // Retrying does not succeed here and the specimen says so rather than
    // pretending. What it proves is that the callback is wired — which is the
    // thing a workbench can prove and a screenshot cannot.
    expect(screen.getByText(/retried/)).toHaveTextContent("retried 1 time(s)");
  });

  it("marks the missing item and no others", () => {
    render(<LibrarySection />);

    // `missingAt` is a timestamp: an item that was found must carry nothing, and
    // a `0` would have marked every row — which is the bug the section's own
    // `toItem` writes a comment about, tested here rather than trusted.
    //
    // Scoped to the grid, and that scoping is a fact about the workbench rather
    // than a way to dodge a duplicate. The grid shows eight items in two rows;
    // the list shows one item per row and `VirtualList` renders
    // `viewport + 1 + overscan` of them, which in jsdom — where every box
    // measures zero — is the first five. The eighth item, the missing one, is
    // below that fold. So the grid is the specimen that can see all eight, and
    // "counted once" means the same thing here.
    const grid = document.querySelector('[data-slot="library-grid"][data-presentation="grid"]');
    expect(grid).not.toBeNull();

    expect(within(grid as HTMLElement).getByText("Winter Reel")).toBeInTheDocument();
    expect(within(grid as HTMLElement).getAllByText(/File not found/)).toHaveLength(1);
  });
});

describe("SubtitlesSection", () => {
  /**
   * The overlay, and nothing else.
   *
   * Scoped because the section prints the raw VTT underneath it — the file's own
   * text, "which nothing ever renders" — and that `<pre>` contains the same
   * sentences the overlay does. Searching the whole body would find the source
   * listing and call it a subtitle, which is a test that would pass with the
   * overlay deleted.
   */
  function overlay(): HTMLElement {
    const node = document.querySelector('[data-slot="subtitle-overlay"]');
    if (node === null) throw new Error("the section rendered no subtitle overlay");
    return node as HTMLElement;
  }

  it("renders both layers at the same instant, from different documents", () => {
    render(<SubtitlesSection />);

    // Cue 1 of the VTT and cue 1 of the ASS file overlap the playhead's start
    // position, and they are unrelated sentences. Two strings concatenated into
    // one paragraph could produce this too — so what follows is the part that
    // could not: each is inside its own layer, and the layers are siblings.
    const primary = overlay().querySelector('[data-layer="primary"]');
    const secondary = overlay().querySelector('[data-layer="secondary"]');
    expect(primary).not.toBeNull();
    expect(secondary).not.toBeNull();

    expect(within(primary as HTMLElement).getByText(/The tape was in the/)).toBeInTheDocument();
    expect(
      within(secondary as HTMLElement).getByText(/Subtitle engine, standalone\./),
    ).toBeInTheDocument();
  });

  it("gives each layer its own controls", () => {
    render(<SubtitlesSection />);

    // Two layers with one set of controls would be one layer with two labels.
    // The ids are prefixed per side precisely so that both can exist.
    const primary = document.getElementById("showcase-primary-track");
    const secondary = document.getElementById("showcase-secondary-track");
    expect(primary).not.toBeNull();
    expect(secondary).not.toBeNull();
    expect(primary).not.toBe(secondary);
  });

  it("renders subtitle text as a tree of runs, never as markup", () => {
    render(<SubtitlesSection />);

    // The sanitiser's whole job. `<b>basement</b>` in the source file becomes a
    // `<b>` element with text in it; the escaped `&lt;click&gt;` stays text, and
    // nothing anywhere produces an element named `click`.
    expect(screen.getByText("basement").tagName).toBe("B");
    expect(screen.getByText(/<click>/)).toBeInTheDocument();
    expect(document.querySelector("click")).toBeNull();
  });

  it("keeps ASS comment lines out until they are asked for", async () => {
    const user = userEvent.setup();
    render(<SubtitlesSection />);

    // `Comment:` rows are part of what the file says and are not dialogue, so
    // whether they appear is the caller's decision. Both halves are asserted:
    // the line is absent now, and the checkbox is what brings it back.
    //
    // The playhead has to be moved onto the comment cue first. The file puts it
    // at 18–24 seconds and the section starts at 3, so a test that clicked the
    // box without scrubbing would be asserting against a cue that is off screen
    // either way — and would pass for the wrong reason if it ever did pass.
    const scrubber = screen.getByLabelText("Playhead, in seconds");
    fireEvent.change(scrubber, { target: { value: "20" } });

    // At 20 seconds the primary VTT track is mid-cue, so the assertion that
    // follows is about a *change in the secondary layer* rather than about an
    // overlay that went blank.
    expect(within(overlay()).getByText(/What did you expect\?/)).toBeInTheDocument();
    expect(within(overlay()).queryByText(/This line is a comment/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox"));

    expect(within(overlay()).getByText(/This line is a comment/)).toBeInTheDocument();
  });
});
