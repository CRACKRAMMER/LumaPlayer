/*
 * The subtitle menu's tests.
 *
 * The first group is § 21 at the menu level: two layers, and a control on one of
 * them that does not touch the other. That is the property the whole dual-layer
 * design exists for, and it is testable without a layout engine — the assertion
 * is on the settings the menu reports, which is where cross-talk would appear.
 *
 * The second group is the surface: what it says when there is nothing to show,
 * what it does about a track it cannot draw, and whether it opens from the
 * keyboard.
 *
 * ## What jsdom cannot check, stated rather than mocked
 *
 * There is no layout engine and no pointer. Radix's `Select` opens on a real
 * pointer sequence, so the tests that go through it disable user-event's
 * pointer-events guard — Radix sets `pointer-events: none` on the body while a
 * select is open, which is correct behaviour that jsdom reports as an
 * uninhabitable element. That is a workaround for the environment, not a claim
 * that the interaction was verified end to end; what is verified is that the
 * right option reaches the right callback.
 *
 * Nothing here asserts anything about *where* a control ends up on screen.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent, { PointerEventsCheckLevel } from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_SUBTITLE_LAYER_SETTINGS, SUBTITLE_DELAY_STEP_MS } from "../lib/subtitle-layers";
import { SubtitleMenu } from "./subtitle-menu";

import type { MediaTracks, SubtitleTrack } from "@luma/media-core";
import type { DualSubtitleSettings, SubtitleLayerSettings } from "../lib/subtitle-layers";
import type { SubtitleSelection } from "./subtitle-menu";

/**
 * Radix's `Select` sets `pointer-events: none` on the body while it is open.
 *
 * That is the correct thing for it to do and it is what jsdom cannot reconcile:
 * user-event refuses to click an element it believes is unhittable. Disabling
 * the guard is the documented way through, and it is scoped to this file's
 * `setup` so every other test keeps the guard.
 */
const setup = () => userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });

let nextTrackId = 0;

function track(overrides: Partial<SubtitleTrack> = {}): SubtitleTrack {
  const index = overrides.index ?? nextTrackId++;
  return {
    id: overrides.id ?? `sub-${index}`,
    type: "subtitle",
    index,
    isDefault: false,
    isForced: false,
    delivery: "native",
    isBitmap: false,
    isNative: true,
    ...overrides,
  };
}

function tracks(subtitle: readonly SubtitleTrack[]): MediaTracks {
  return { video: [], audio: [], subtitle, chapters: [] };
}

const OFF: SubtitleSelection = { primary: null, secondary: null };

/**
 * The menu with settings it actually owns.
 *
 * A controlled component tested against a fixed prop cannot show that a second
 * interaction builds on the first, and the independence property is exactly
 * that: two edits in a row that must not see each other's layer. So the harness
 * owns the state and applies the menu's own reported changes back to it.
 */
function Harness({
  mediaTracks,
  initial,
  selection = OFF,
  onSelectTrack = () => {},
  onSettings = () => {},
}: {
  readonly mediaTracks: MediaTracks;
  /**
   * A partial layer each, not a partial `DualSubtitleSettings`.
   *
   * `Partial<DualSubtitleSettings>` leaves `secondary` optional but, when
   * present, demands a *whole* `SubtitleLayerSettings` — so
   * `initial={{ secondary: { enabled: true } }}` is an error about a missing
   * `delayMs` rather than the convenience a fixture is supposed to be.
   */
  readonly initial?: {
    readonly primary?: Partial<SubtitleLayerSettings>;
    readonly secondary?: Partial<SubtitleLayerSettings>;
  };
  readonly selection?: SubtitleSelection;
  readonly onSelectTrack?: (slot: "primary" | "secondary", id: string | null) => void;
  readonly onSettings?: (next: DualSubtitleSettings) => void;
}) {
  const [settings, setSettings] = useState<DualSubtitleSettings>({
    primary: { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.primary, ...initial?.primary },
    secondary: { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary, ...initial?.secondary },
  });

  return (
    <SubtitleMenu
      tracks={mediaTracks}
      settings={settings}
      onSettingsChange={(next) => {
        setSettings(next);
        onSettings(next);
      }}
      selection={selection}
      onSelectTrack={onSelectTrack}
    />
  );
}

async function open(user: ReturnType<typeof setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole("button"));
  return screen.getByRole("dialog", { name: "Subtitle settings" });
}

describe("two layers are independent", () => {
  it("moves one layer's delay without touching the other's", async () => {
    const user = setup();
    const changes: DualSubtitleSettings[] = [];
    render(
      <Harness
        mediaTracks={tracks([
          track({ index: 0, language: "eng", label: "English" }),
          track({ index: 1, language: "jpn", label: "Japanese" }),
        ])}
        // The secondary starts 200ms late, so the test can tell "unchanged"
        // from "reset to the default" — a bug that a both-layers-at-zero
        // fixture would hide completely.
        initial={{ secondary: { enabled: true, delayMs: 200 } }}
        onSettings={({ primary, secondary }) => changes.push({ primary, secondary })}
      />,
    );

    const panel = await open(user);
    await user.click(within(panel).getByRole("tab", { name: "Secondary" }));
    await user.click(within(panel).getByRole("button", { name: /secondary subtitles later/i }));

    const last = changes.at(-1);
    expect(last?.secondary.delayMs).toBe(200 + SUBTITLE_DELAY_STEP_MS);
    // The primary is compared to the value it was rendered with rather than to
    // zero, because zero is also what "the primary was reset" looks like.
    expect(last?.primary.delayMs).toBe(DEFAULT_SUBTITLE_LAYER_SETTINGS.primary.delayMs);
    expect(last?.primary.enabled).toBe(true);
    // The secondary's *other* fields survive too: a stepper that rebuilt the
    // layer from scratch would drop `enabled` and hide the second layer the
    // moment its delay was nudged.
    expect(last?.secondary.enabled).toBe(true);
  });

  it("shows the second layer's tab once the file has two tracks", async () => {
    const user = setup();
    render(
      <Harness
        mediaTracks={tracks([
          track({ index: 0, language: "eng" }),
          track({ index: 1, language: "jpn" }),
        ])}
      />,
    );

    const panel = await open(user);
    expect(within(panel).getByRole("tab", { name: "Primary" })).toBeTruthy();
    expect(within(panel).getByRole("tab", { name: "Secondary" })).toBeTruthy();
  });

  it("keeps the second layer's tab reachable when the file has only one track", async () => {
    // A file with one subtitle track can still have a secondary layer left on
    // from the last file. If the tab disappeared with the second track, the
    // switch that turns it off would be unreachable and the layer would stay on
    // invisibly across every subsequent file.
    const user = setup();
    render(
      <Harness
        mediaTracks={tracks([track({ index: 0, language: "eng" })])}
        initial={{ secondary: { enabled: true } }}
      />,
    );

    const panel = await open(user);
    expect(within(panel).getByRole("tab", { name: "Secondary" })).toBeTruthy();
  });

  it("does not offer a second layer when the file has one track and it is off", async () => {
    const user = setup();
    render(<Harness mediaTracks={tracks([track({ index: 0, language: "eng" })])} />);

    const panel = await open(user);
    expect(within(panel).queryByRole("tab")).toBeNull();
  });
});

describe("the track list", () => {
  it("reports a chosen track against the layer it was chosen for", async () => {
    const user = setup();
    const onSelectTrack = vi.fn();
    render(
      <Harness
        mediaTracks={tracks([
          track({ index: 0, language: "eng", label: "English" }),
          track({ index: 1, language: "jpn", label: "Japanese" }),
        ])}
        onSelectTrack={onSelectTrack}
      />,
    );

    const panel = await open(user);
    await user.click(within(panel).getByRole("tab", { name: "Secondary" }));
    await user.click(within(panel).getByLabelText("Secondary subtitles track"));
    await user.click(await screen.findByRole("option", { name: "Japanese" }));

    expect(onSelectTrack).toHaveBeenCalledWith("secondary", "sub-1");
  });

  it("lists a track it cannot draw, and says why", async () => {
    const user = setup();
    render(
      <Harness
        mediaTracks={tracks([
          track({ index: 0, language: "eng", label: "English" }),
          // A Blu-ray's PGS stream: present in the container, and not something
          // this player can render without OCR.
          track({ index: 1, isBitmap: true, label: "Signs" }),
        ])}
      />,
    );

    const panel = await open(user);
    await user.click(within(panel).getByLabelText("Primary subtitles track"));
    const bitmap = await screen.findByRole("option", { name: /Signs/ });

    // Listed, not hidden: an empty subtitle menu is the worst possible answer
    // to "why are there no subtitles", so the row exists and carries the reason.
    expect(bitmap.textContent).toContain("OCR");
    expect(bitmap.getAttribute("aria-disabled")).toBe("true");
  });

  it("says so when the item has no subtitle tracks at all", async () => {
    const user = setup();
    render(<Harness mediaTracks={tracks([])} />);

    const panel = await open(user);
    expect(within(panel).getByText(/no subtitle tracks/i)).toBeTruthy();
  });
});

describe("keyboard operability", () => {
  it("opens from the keyboard", async () => {
    // The trigger is a real `<Button>`, so Enter activates it and Radix moves
    // focus into the panel. A menu that only opened on `onMouseDown` would pass
    // every pointer test in this file and be unusable without a mouse.
    const user = setup();
    render(<Harness mediaTracks={tracks([track({ index: 0, language: "eng" })])} />);

    const trigger = screen.getByRole("button");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Subtitle settings" })).toBeTruthy();
  });

  it("closes on Escape and gives focus back to the trigger", async () => {
    const user = setup();
    render(<Harness mediaTracks={tracks([track({ index: 0, language: "eng" })])} />);

    const trigger = screen.getByRole("button");
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Subtitle settings" })).toBeTruthy();

    await user.keyboard("{Escape}");
    // Focus returning is the part that matters and the part a hand-rolled
    // popover forgets: without it, keyboard focus is left on an element that no
    // longer exists and the next Tab starts from the top of the document.
    expect(document.activeElement).toBe(trigger);
  });

  it("names the trigger with the track it is showing", async () => {
    render(
      <Harness
        mediaTracks={tracks([track({ index: 0, label: "English" })])}
        selection={{ primary: "sub-0", secondary: null }}
      />,
    );

    expect(screen.getByRole("button", { name: "English" })).toBeTruthy();
  });

  it("names the trigger Off when the layer is showing nothing", async () => {
    render(<Harness mediaTracks={tracks([track({ index: 0, label: "English" })])} />);

    expect(screen.getByRole("button", { name: "Off" })).toBeTruthy();
  });
});
