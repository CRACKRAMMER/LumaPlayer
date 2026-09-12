/*
 * The library surfaces' tests.
 *
 * Four kinds of claim, in the order they matter:
 *
 *  1. **§ 66 — media metadata is untrusted.** A title read out of a container is
 *     a string a stranger wrote, and it must reach the screen as text. The test
 *     that proves it is written so that it fails if anyone swaps the renderer
 *     for `dangerouslySetInnerHTML`: a literal `<img>` in a title must not
 *     produce a second image element.
 *  2. **The three load states**, including the error path's retry action
 *     actually firing.
 *  3. **Keyboard operability.** A library grid navigated only by mouse is a
 *     library half the users cannot open.
 *  4. **The model's arithmetic**, which is where the bugs would otherwise hide
 *     behind a layout engine this environment does not have.
 *
 * What jsdom cannot check is stated where it applies. There is no layout engine
 * here and the `ResizeObserver` in `scripts/test-setup.ts` is a no-op that never
 * reports a size, so the *measured* path of `VirtualList` is not exercised at
 * all: every test below that renders a grid passes an explicit `height`, which
 * is the path where the window is computed from a number rather than from a
 * measurement. Nothing below claims a card is a particular number of pixels
 * tall, or that a scroll gesture moves anything.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LibraryView } from "./library-view";
import { LibraryListRow } from "./list-row";
import { PosterCard } from "./poster-card";
import {
  DEFAULT_GRID_COLUMNS,
  libraryItemView,
  libraryState,
  rowsOf,
} from "../lib/library-model";

import type { LibraryItemInput, LibraryItemView } from "../lib/library-model";

/** The window height every grid test passes, so nothing depends on measuring. */
const TEST_VIEWPORT_HEIGHT = 600;

function input(overrides: Partial<LibraryItemInput> = {}): LibraryItemInput {
  return {
    id: "blade-runner",
    kind: "video",
    metadata: { title: "Blade Runner" },
    facts: { duration: 6920, size: 8_589_934_592, width: 1920, height: 1080, container: "matroska" },
    ...overrides,
  };
}

function view(overrides: Partial<LibraryItemInput> = {}): LibraryItemView {
  return libraryItemView(input(overrides));
}

function manyItems(count: number): readonly LibraryItemView[] {
  return Array.from({ length: count }, (_, index) =>
    libraryItemView({ ...input(), id: `item-${index}`, metadata: { title: `Item ${index}` } }),
  );
}

describe("§ 66 — metadata from a container is untrusted", () => {
  it("renders a tag in a title as text, not as an element", () => {
    // The payload uses *literal* angle brackets rather than character
    // references, and that is deliberate: `innerHTML` decodes entities into a
    // text node and produces no element, so an entity-authored payload would
    // pass under the mutation this test exists to catch. The dangerous form is
    // the literal one.
    const { container } = render(
      <PosterCard
        item={view({
          metadata: {
            title: '<img src=x onerror=alert(1)>',
            artwork: { source: "embedded", url: "blob:luma-test/1" },
          },
        })}
      />,
    );

    // Exactly one image, and it is the artwork. A second would be the injected
    // one, with its `onerror` attached and ready to run.
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.querySelector("img")).toHaveAttribute("src", "blob:luma-test/1");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("never lets a script element reach the document from any metadata field", () => {
    const { container } = render(
      <PosterCard
        item={view({
          metadata: { title: "<script>alert(1)</script>after", artist: "<script>2</script>" },
          facts: { hasArtwork: false },
        })}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("after");
  });

  it("puts an artwork URL on an img src and nowhere else", () => {
    const payload = "blob:luma-test/2";
    const { container } = render(<PosterCard item={view({ facts: { hasArtwork: true }, metadata: { title: "x", artwork: { source: "embedded", url: payload } } })} />);

    for (const element of container.querySelectorAll<HTMLElement>("*")) {
      const style = element.getAttribute("style") ?? "";
      expect(style).not.toContain("blob:");
    }
  });
});

describe("keyboard operability", () => {
  it("makes a card a real button, so Enter activates it", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<PosterCard item={view()} onSelect={onSelect} />);

    const card = screen.getByRole("button", { name: /Blade Runner/ });
    // The element choice *is* the accessibility feature: a `<div onClick>`
    // cannot be reached by Tab and does not fire on Enter, and no handler
    // written here would fix that as completely as the platform does.
    expect(card.tagName).toBe("BUTTON");

    card.focus();
    expect(card).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("blade-runner");
  });

  it("activates a card with Space too", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<PosterCard item={view()} onSelect={onSelect} />);

    screen.getByRole("button", { name: /Blade Runner/ }).focus();
    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledWith("blade-runner");
  });

  it("renders an anchor when given an href, so the browser owns the navigation", () => {
    render(<PosterCard item={view()} href="/library/blade-runner" />);

    const link = screen.getByRole("link", { name: /Blade Runner/ });
    expect(link).toHaveAttribute("href", "/library/blade-runner");
  });

  it("makes a list row a real button as well", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<LibraryListRow item={view()} onSelect={onSelect} />);

    const row = screen.getByRole("button", { name: /Blade Runner/ });
    expect(row.tagName).toBe("BUTTON");
    row.focus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("blade-runner");
  });
});

describe("LibraryView load states", () => {
  it("announces a load and draws shapes instead of content", () => {
    const { container } = render(
      <LibraryView state={{ status: "loading" }} height={TEST_VIEWPORT_HEIGHT} />,
    );

    expect(container.querySelector('[data-slot="library-view"]')).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading your library");
    // `Skeleton` is `aria-hidden` by its own contract, so the count is asserted
    // structurally rather than by role — asking for them by role would find
    // nothing and would be asserting the opposite of the design.
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-slot="empty-state"]')).toBeNull();
  });

  it("shows the empty state's copy, not a blank screen", () => {
    render(
      <LibraryView
        state={{ status: "empty" }}
        emptyTitle="Nothing here yet"
        emptyDescription="Point Luma at a folder."
      />,
    );

    expect(screen.getByRole("heading", { name: "Nothing here yet" })).toBeInTheDocument();
    expect(screen.getByText("Point Luma at a folder.")).toBeInTheDocument();
  });

  it("shows the error's own message and retries when asked", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <LibraryView
        state={{ status: "error", message: "The drive went away.", retryable: true }}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText("The drive went away.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers no retry for a failure that cannot be retried", () => {
    render(
      <LibraryView
        state={{ status: "error", message: "This format is not supported.", retryable: false }}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("This format is not supported.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("renders the items and reports the one that was chosen", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <LibraryView
        state={{ status: "ready", items: manyItems(3) }}
        onSelect={onSelect}
        height={TEST_VIEWPORT_HEIGHT}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Item 1/ }));
    expect(onSelect).toHaveBeenCalledWith("item-1");
  });

  it("uses the list surface when asked for the list presentation", () => {
    const { container } = render(
      <LibraryView
        state={{ status: "ready", items: manyItems(2) }}
        presentation="list"
        height={TEST_VIEWPORT_HEIGHT}
      />,
    );

    expect(container.querySelector('[data-slot="library-grid"]')).toHaveAttribute(
      "data-presentation",
      "list",
    );
  });
});

describe("libraryState precedence", () => {
  const items = manyItems(2);

  it("lets a failure win over items that are still in memory", () => {
    // The worst screen in a media app is a stale grid with the failure
    // swallowed: the user concludes the app lost their library.
    expect(libraryState(items, { error: "scan failed" })).toEqual({
      status: "error",
      message: "scan failed",
      retryable: true,
    });
  });

  it("keeps showing items while a refresh runs over them", () => {
    expect(libraryState(items, { loading: true })).toEqual({ status: "ready", items });
  });

  it("shows a load rather than an empty library on the first load", () => {
    expect(libraryState([], { loading: true })).toEqual({ status: "loading" });
  });

  it("is empty only when there is genuinely nothing and nothing running", () => {
    expect(libraryState([])).toEqual({ status: "empty" });
  });
});

describe("rowsOf", () => {
  const keyOf = (item: string, index: number) => `${item}:${index}`;
  const items = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"];

  it("groups items into rows of the column count", () => {
    const rows = rowsOf(items.slice(0, 10), 5, keyOf);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.items).toEqual(["a", "b", "c", "d", "e"]);
    expect(rows[1]?.items).toEqual(["f", "g", "h", "i", "j"]);
  });

  it("gets the short last row right", () => {
    // The case a consumer recomputing `rowIndex * columns` gets wrong, and the
    // one most likely to be on screen when something breaks.
    const rows = rowsOf(items, 5, keyOf);
    expect(rows).toHaveLength(3);
    expect(rows[2]?.items).toEqual(["k"]);
    expect(rows[2]?.start).toBe(10);
  });

  it("gives every row a unique key", () => {
    const rows = rowsOf(items, 3, keyOf);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("does not hang on a column count that arrives as a broken number", () => {
    // A measured container before layout divides to NaN, and `start += NaN`
    // never advances — an infinite loop inside a list renderer.
    for (const columns of [Number.NaN, 0, -3, Number.POSITIVE_INFINITY]) {
      const rows = rowsOf(items, columns, keyOf);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.flatMap((row) => row.items)).toHaveLength(items.length);
    }
    expect(rowsOf(items, Number.NaN, keyOf)).toHaveLength(
      Math.ceil(items.length / DEFAULT_GRID_COLUMNS),
    );
  });
});

describe("libraryItemView", () => {
  it("falls back to a title rather than rendering an empty heading", () => {
    expect(view({ metadata: { title: "   " } }).title).toBe("Untitled");
  });

  it("formats a duration as a clock, and says so when it is unknown", () => {
    // The leading zero on the hour is `@luma/shared`'s `formatClock` as it is
    // implemented — it pads the hour segment whenever there is one. Its own doc
    // comment says `3725 → "1:02:05"` while the code produces `"01:02:05"`, and
    // this expectation was written from the comment and had to be corrected
    // against the code. The disagreement is recorded rather than papered over:
    // the formatter is in a frozen package this one may not change, and a card
    // reading `01:55:20` beside a timeline reading the same is the consistent
    // outcome, so matching it is right even though the comment is not.
    expect(view({ facts: { duration: 6920 } }).durationLabel).toBe("01:55:20");
    expect(view({ facts: { duration: 65 } }).durationLabel).toBe("1:05");
    expect(view({ facts: {} }).durationLabel).toBe("--:--");
  });

  it("assembles the facts line and drops the parts it does not have", () => {
    // `8.0 GB`, not `8 GB`: `formatBytes` keeps one decimal below ten so that
    // "1.4 GB" and "8.0 GB" line up in a column.
    expect(view().metaLabel).toBe("1920×1080 · 8.0 GB · MKV");

    // Spelled out rather than merged by the helper. The first version of this
    // test passed `{ container: "unknown" }` and got `undefined`, because a
    // partial `facts` replaces the whole group — the assertion was right and
    // the fixture was lying about which facts it had.
    const facts = input().facts;
    expect(view({ facts: { ...facts, container: "unknown" } }).metaLabel).toBe(
      "1920×1080 · 8.0 GB",
    );
    expect(view({ facts: {} }).metaLabel).toBeUndefined();
  });

  it("does not say an album's artist twice, but does say a compilation's", () => {
    const shared = { title: "Music Has the Right", artist: "Boards of Canada", albumArtist: "Boards of Canada" };
    expect(view({ metadata: shared }).subtitle).toBe("Boards of Canada");

    const split = { title: "x", artist: "Aphex Twin", albumArtist: "Various Artists", album: "Warp" };
    expect(view({ metadata: split }).subtitle).toBe("Aphex Twin · Various Artists · Warp");
  });

  it("passes the caller's resume offer through and carries no opinion of its own", () => {
    // The decision is library-core's; passing nothing must produce no
    // affordance, not a guess. An item with no progress row is not resumable in
    // any reading, and this is what stops a card inventing one.
    const withResume = libraryItemView(input(), {
      resume: { position: 2538, fraction: 0.37 },
    });
    expect(withResume.resume).toEqual({ position: 2538, fraction: 0.37 });
    expect(withResume.resumeLabel).toBe("Resume from 42:18");

    const without = libraryItemView(input());
    expect(without.resume).toBeUndefined();
    expect(without.resumeLabel).toBeUndefined();
  });

  it("marks a file the last scan could not find", () => {
    expect(view().missing).toBe(false);
    expect(libraryItemView({ ...input(), missingAt: 1_700_000_000_000 }).missing).toBe(true);
  });
});
