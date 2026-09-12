/*
 * Tests for the audio and music surfaces.
 *
 * Ordered by risk, not by file:
 *
 *  1. §66 — track metadata is untrusted, and both the artwork loader and the
 *     text renderer are places it could become more than text. The payloads are
 *     written with *literal* angle brackets, not character references; see the
 *     note on the first test and on `subtitle-overlay.test.tsx` for why an
 *     entity-encoded payload proves nothing.
 *  2. The places where a component would silently do the wrong thing rather
 *     than fail: a live stream's infinite duration, a blank title, a partial
 *     `artist`/`album`/`year` set.
 *  3. The interactions a person actually performs, via real buttons and real
 *     key events.
 *
 * ## What jsdom cannot check here, stated rather than mocked
 *
 * There is no layout engine and no image loader in jsdom, so:
 *
 *  - **Nothing below claims a size, a position, or that artwork is visible.**
 *    `AlbumArt`'s placeholder-under-image trick has no observable effect in
 *    jsdom, because no `<img>` ever finishes loading and no element is ever
 *    painted. The test asserts the *DOM contract* — which element exists for
 *    which input — and says so.
 *  - **A failed image load is not exercised.** jsdom fires no `error` event on
 *    an `<img>` that has no bytes to fail on. `onError` is therefore untested
 *    here; the failure path is a one-line state set and asserting it would mean
 *    dispatching the event by hand, which tests the dispatcher.
 *  - **`VirtualList`'s virtualisation is not exercised.** It measures its
 *    viewport with a `ResizeObserver`, which jsdom does not run, so every test
 *    passes an explicit `height` and the list renders the same window it would
 *    on screen. Scroll behaviour is `@luma/ui`'s and is tested there.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AudioPlayerBar } from "../audio/audio-player-bar";
import { AlbumArt, safeArtworkUrl } from "./album-art";
import { NowPlaying, describeTrack } from "./now-playing";
import { QueueView } from "./queue-view";

/**
 * A markup payload with literal angle brackets.
 *
 * Deliberately not `&lt;img …&gt;`. An entity-encoded payload passes under a
 * renderer that forwards the string to `innerHTML`, because the browser decodes
 * the entities into a *text node* and produces no element — so a test written
 * that way reports success while the vulnerability is present. The literal form
 * is the one that becomes an element, so it is the only form worth asserting on.
 */
const MARKUP_PAYLOAD = "<img src=x onerror=alert(1)>";

const QUEUE = [
  { id: "a", title: "First", subtitle: "Artist One", duration: 65 },
  { id: "b", title: "Second", subtitle: "Artist Two", duration: 108 },
  { id: "c", title: "Third", duration: 200 },
];

/** The list is short, so an explicit height keeps every row inside the window. */
const TALL_ENOUGH_FOR_ALL_ROWS = 400;

describe("track metadata is untrusted (§66)", () => {
  it("renders a tag in a title as text, not as an element", () => {
    const { container } = render(<NowPlaying title={MARKUP_PAYLOAD} artist="Someone" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    // And the characters survive as characters: the user sees what the file
    // says, which is the other half of "render it as text".
    expect(screen.getByText(MARKUP_PAYLOAD)).toBeTruthy();
  });

  it("renders a tag in a queue entry's title, subtitle and duration cell as text", () => {
    const { container } = render(
      <QueueView
        entries={[{ id: "a", title: MARKUP_PAYLOAD, subtitle: MARKUP_PAYLOAD }]}
        currentId="a"
        height={TALL_ENOUGH_FOR_ALL_ROWS}
      />,
    );

    expect(container.querySelector("[onerror]")).toBeNull();
    // Two occurrences: the title line and the subtitle line.
    expect(screen.getAllByText(MARKUP_PAYLOAD)).toHaveLength(2);
  });

  it("never writes an artwork URL into a style attribute", () => {
    // The §68 CSS-injection route into this package's other half. A URL is
    // passed as a prop, and the only place it may land is an `src` attribute —
    // a `style` string containing `url(…)` is not escaped by React, and a URL
    // carrying `)` and `;` closes the declaration and opens its own.
    const payload = "https://evil.example/a.png);background-image:url(https://evil.example/b.png";
    const { container } = render(<NowPlaying title="Track" artworkSrc={payload} />);

    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    expect(image?.getAttribute("src")).toBe(payload);

    for (const element of container.querySelectorAll<HTMLElement>("*")) {
      const style = element.getAttribute("style") ?? "";
      expect(style).not.toContain("url(");
      expect(style).not.toContain("evil.example");
    }
  });
});

describe("artwork URLs", () => {
  it("refuses a scheme that executes, and shows the placeholder instead", () => {
    const { container } = render(<AlbumArt src="javascript:alert(1)" alt="Cover" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-slot="album-art-placeholder"]')).not.toBeNull();
  });

  it("refuses a scheme hidden behind a control character", () => {
    // `java\tscript:` is the standard bypass: the browser strips control
    // characters before resolving the URL, so a check against the raw string
    // sees a scheme it does not recognise and lets it through. The tab here is
    // written as an escape so it is visible in the source.
    const { container } = render(<AlbumArt src={"java\tscript:alert(1)"} alt="Cover" />);

    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps every scheme a desktop app actually uses", () => {
    // The guard is a denylist precisely so these survive. An allowlist built
    // from what a browser app uses would silently drop every album cover in a
    // packaged Tauri build, where artwork arrives as an `asset:` URL.
    for (const url of [
      "https://cdn.example/cover.png",
      "file:///home/user/cover.png",
      "asset://localhost/cover.png",
      "blob:https://app/9f0c",
      "data:image/png;base64,iVBORw0KGgo=",
      "covers/local.png",
      "/absolute/cover.png",
    ]) {
      expect(safeArtworkUrl(url)).toBe(url);
    }
  });

  it("treats a missing or empty URL as no artwork", () => {
    expect(safeArtworkUrl(undefined)).toBeUndefined();
    expect(safeArtworkUrl("")).toBeUndefined();
    expect(safeArtworkUrl("   ")).toBeUndefined();
  });
});

describe("what a metadata line says when the tags are empty", () => {
  it("joins only the parts that are present", () => {
    expect(describeTrack({ artist: "A", album: "B", year: 1997 })).toBe("A · B · 1997");
    expect(describeTrack({ artist: "A" })).toBe("A");
    expect(describeTrack({ album: "B", year: 1997 })).toBe("B · 1997");
    expect(describeTrack({})).toBe("");
  });

  it("drops blank fields rather than rendering a hole", () => {
    // A tagger that clears a field by writing spaces is common enough that this
    // is not a hypothetical.
    expect(describeTrack({ artist: "   ", album: "B" })).toBe("B");
    expect(describeTrack({ artist: "A", album: "\t" })).toBe("A");
  });

  it("drops a year that is not a number", () => {
    expect(describeTrack({ artist: "A", year: Number.NaN })).toBe("A");
    expect(describeTrack({ artist: "A", year: Number.POSITIVE_INFINITY })).toBe("A");
  });

  it("renders no description line at all when there is nothing to say", () => {
    const { container } = render(<NowPlaying title="Track" />);

    expect(container.querySelector('[data-slot="now-playing-description"]')).toBeNull();
  });

  it("names an untitled track rather than rendering an empty heading", () => {
    const { container } = render(<NowPlaying title="   " />);

    // Scoped to the heading rather than queried by text across the document:
    // the artwork placeholder also puts a character on screen, and for a while
    // it put this one there too, because the alt fell back to the heading. That
    // was the bug this test found — the "no value" mark had become the cover's
    // initial letter. The assertion is scoped so the two can never be confused
    // for one another again.
    const heading = container.querySelector('[data-slot="now-playing-title"]');
    expect(heading?.textContent).toBe("—");
    // And the cover is decorative, so it carries no alternative text at all.
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("the audio bar", () => {
  const bar = (overrides: Partial<Parameters<typeof AudioPlayerBar>[0]> = {}) => (
    <AudioPlayerBar
      title="Track"
      subtitle="Artist"
      position={65}
      duration={108}
      volume={0.4}
      muted={false}
      {...overrides}
    />
  );

  it("shows the position and the length, formatted by the shared clock", () => {
    render(bar());

    expect(screen.getByText("1:05 / 1:48")).toBeTruthy();
  });

  it("shows a live stream as live, and offers no seek control", () => {
    // `Infinity` is what `@luma/player-core` uses for a live stream. A slider
    // given that as its maximum divides by an infinite range, lands on `NaN`
    // and becomes a control that cannot be moved — so there must be no slider.
    render(bar({ duration: Number.POSITIVE_INFINITY }));

    expect(screen.getByText("Live")).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Seek" })).toBeNull();
    // The position is still shown, and the unknown length is the shared
    // formatter's placeholder rather than the string "Infinity".
    expect(screen.getByText("1:05")).toBeTruthy();
  });

  it("offers no seek control when the length is not yet known", () => {
    render(bar({ duration: 0 }));

    expect(screen.queryByRole("slider", { name: "Seek" })).toBeNull();
  });

  it("reports a keyboard seek once, through the commit callback", async () => {
    const onSeek = vi.fn();
    const user = userEvent.setup();
    render(bar({ onSeek }));

    const seek = screen.getByRole("slider", { name: "Seek" });
    seek.focus();
    await user.keyboard("{ArrowRight}");

    // One step of `SEEK_STEP_SECONDS` from 65, and called exactly once: the
    // whole point of committing rather than seeking per change is that a drag
    // produces one seek, and a key press is already one gesture.
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenCalledWith(66);
  });

  it("reports a volume change as a fraction, announced as a percentage", async () => {
    const onVolumeChange = vi.fn();
    const user = userEvent.setup();
    render(bar({ onVolumeChange }));

    const volume = screen.getByRole("slider", { name: "Volume" });
    expect(volume.getAttribute("aria-valuetext")).toBe("40%");

    volume.focus();
    await user.keyboard("{ArrowRight}");

    expect(onVolumeChange).toHaveBeenCalledWith(0.41);
  });

  it("labels the mute control by what it does, and marks the state separately", async () => {
    const onMutedChange = vi.fn();
    const user = userEvent.setup();
    render(bar({ muted: true, onMutedChange }));

    const button = screen.getByRole("button", { name: "Unmute" });
    expect(button.getAttribute("aria-pressed")).toBe("true");

    await user.click(button);
    expect(onMutedChange).toHaveBeenCalledWith(false);
  });

  it("disables every control when the player cannot act on them", () => {
    render(bar({ disabled: true, onSeek: vi.fn(), onVolumeChange: vi.fn(), onMutedChange: vi.fn() }));

    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("data-disabled", "");
    expect(screen.getByRole("slider", { name: "Volume" })).toHaveAttribute("data-disabled", "");
    expect(screen.getByRole("button", { name: "Mute" }).hasAttribute("disabled")).toBe(true);
  });

  it("says a control is unavailable rather than offering one that does nothing", () => {
    // No `onSeek` and no `onVolumeChange`: the bar is being rendered read-only,
    // and a control that accepts a gesture and discards it is worse than one
    // that is visibly unavailable.
    //
    // `data-disabled` and not `aria-disabled`, which is what this test asserted
    // when it was first run and why it failed. Radix puts `aria-disabled` on the
    // slider *root* — a `role`-less `<span>`, which is not the element a screen
    // reader announces — and puts only `data-disabled` on the thumb, which is
    // the element with `role="slider"`. `data-disabled` is therefore the real
    // contract, and it is the one `@luma/ui`'s own slider test asserts.
    render(bar());

    expect(screen.getByRole("slider", { name: "Seek" })).toHaveAttribute("data-disabled", "");
    expect(screen.getByRole("button", { name: "Mute" }).hasAttribute("disabled")).toBe(true);
  });

  it("clamps a position that outran a re-probed duration", () => {
    // A file whose reported length shrank while the playhead was past the end.
    // A controlled value outside `[min, max]` makes the thumb jump to an end
    // while the label still reads the stale number, so the bar clamps.
    render(bar({ position: 500, duration: 108, onSeek: vi.fn() }));

    expect(screen.getByRole("slider", { name: "Seek" }).getAttribute("aria-valuenow")).toBe("108");
    // The *label* still reports where the playhead really is: the clamp is a
    // correction for the control, not a lie about the player.
    expect(screen.getByText("8:20 / 1:48")).toBeTruthy();
  });
});

describe("the queue", () => {
  it("shows an empty state rather than an empty list", () => {
    const { container } = render(<QueueView entries={[]} currentId={null} />);

    expect(container.querySelector('[data-slot="queue-view"]')?.getAttribute("data-empty")).toBe(
      "true",
    );
    expect(screen.getByText("Nothing in the queue")).toBeTruthy();
    expect(container.querySelector('[data-slot="queue-row"]')).toBeNull();
  });

  it("lets a caller replace the empty state", () => {
    render(<QueueView entries={[]} currentId={null} emptyState={<p>Add a file to begin</p>} />);

    expect(screen.getByText("Add a file to begin")).toBeTruthy();
    expect(screen.queryByText("Nothing in the queue")).toBeNull();
  });

  it("is operable from the keyboard, because every row is a real button", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <QueueView
        entries={QUEUE}
        currentId="a"
        height={TALL_ENOUGH_FOR_ALL_ROWS}
        onSelect={onSelect}
      />,
    );

    const row = screen.getByRole("button", { name: /Second/ });
    row.focus();
    expect(document.activeElement).toBe(row);

    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalledWith("b");
  });

  it("marks the current entry for a screen reader and for the eye", () => {
    const { container } = render(
      <QueueView entries={QUEUE} currentId="b" height={TALL_ENOUGH_FOR_ALL_ROWS} />,
    );

    const current = container.querySelectorAll('[data-slot="queue-row"][data-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute("aria-current")).toBe("true");
    // Colour is not an indicator: the current row also says so in words.
    expect(screen.getByText("Playing")).toBeTruthy();
  });

  it("moves an entry by absolute index, and cannot move past either end", async () => {
    const onMove = vi.fn();
    const user = userEvent.setup();
    render(
      <QueueView
        entries={QUEUE}
        currentId={null}
        height={TALL_ENOUGH_FOR_ALL_ROWS}
        onMove={onMove}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Move Second up" }));
    expect(onMove).toHaveBeenCalledWith("b", 0);

    await user.click(screen.getByRole("button", { name: "Move Second down" }));
    expect(onMove).toHaveBeenCalledWith("b", 2);

    // The ends are disabled rather than clamped silently to a no-op.
    expect(screen.getByRole("button", { name: "Move First up" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Move Third down" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("offers no controls the caller did not ask for", () => {
    // Read-only rendering: no handlers, so no buttons at all. A button that
    // takes focus, is announced as a control, and does nothing is worse than no
    // button.
    const { container } = render(
      <QueueView entries={QUEUE} currentId="a" height={TALL_ENOUGH_FOR_ALL_ROWS} />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelectorAll('[data-slot="queue-row"]')).toHaveLength(QUEUE.length);
  });

  it("names the list, so the region is not an anonymous one", () => {
    render(<QueueView entries={QUEUE} currentId="a" height={TALL_ENOUGH_FOR_ALL_ROWS} label="Up next" />);

    expect(screen.getByRole("list", { name: "Up next" })).toBeTruthy();
  });

  it("marks itself without overwriting the list it is built on", () => {
    // `VirtualList` spreads a caller's props onto its root after its own, so a
    // `data-slot` handed to it silently replaces `data-slot="virtual-list"` and
    // anything querying the list by its own name stops finding it. That is what
    // the first version of this component did; the wrapper is the fix, and this
    // is the assertion that keeps it.
    const { container } = render(
      <QueueView entries={QUEUE} currentId="a" height={TALL_ENOUGH_FOR_ALL_ROWS} />,
    );

    const wrapper = container.querySelector('[data-slot="queue-view"]');
    const list = container.querySelector('[data-slot="virtual-list"]');

    expect(wrapper).not.toBeNull();
    expect(list).not.toBeNull();
    // Two elements, not one attribute winning over the other: the queue's mark
    // is on its own element and the list's mark is intact underneath it.
    expect(wrapper).not.toBe(list);
    expect(wrapper?.contains(list)).toBe(true);
  });
});
