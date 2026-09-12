/*
 * The subtitle menu: which track each layer shows, and how each layer looks.
 *
 * ## Why it is a popover and not a dropdown
 *
 * A dropdown menu is a list of commands. This is not a list of commands: it has
 * two tracks' worth of state, four sliders, three selects and a stepper, and a
 * user opens it to compare and adjust rather than to fire one action and have
 * the menu close. `Popover` is the design system's component for a panel of
 * controls anchored to a trigger, and it brings the two things that matter —
 * Escape closes it and focus returns to the trigger, and the panel is a labelled
 * `dialog` rather than a roving-focus menu the arrow keys would fight the
 * sliders over.
 *
 * § 21's requirement is the reason for the tabs. Two layers are two independent
 * sets of settings, so they are two panels, and the tab strip is what makes
 * "which one am I editing" visible at every moment. The alternative — both
 * panels stacked — puts eight sliders in one column with no way to tell which
 * "Size" belongs to which language.
 *
 * ## Controlled, with no controller
 *
 * This component takes the tracks, the settings and the selection, and calls
 * back with changes; it does not reach for a `PlayerController`. That keeps it
 * renderable in a test and in a story without a player, and it keeps the
 * decision of *what* a track selection means (`selectSubtitleTrack(id, slot)`,
 * which is asynchronous and can fail) in the layer that already owns error
 * handling. The one thing lost is the convenience of a self-wiring menu, and
 * that convenience is what makes a menu untestable.
 */

import { useMemo, useState } from "react";

import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@luma/ui";

import {
  canShowSecondarySubtitles,
  describeSubtitleSelection,
  subtitleTrackOptions,
} from "../lib/subtitle-menu-model";
import { SubtitleLayerControls } from "./subtitle-layer-controls";

import type { ReactNode } from "react";
import type { MediaTracks } from "@luma/media-core";
import type { DualSubtitleSettings, SubtitleLayerId, SubtitleLayerSettings } from "../lib/subtitle-layers";

/** Which track each slot is showing. `null` means the slot is off. */
export interface SubtitleSelection {
  readonly primary: string | null;
  readonly secondary: string | null;
}

export interface SubtitleMenuProps {
  /**
   * The media's tracks.
   *
   * Untrusted (§ 66) — a container a stranger produced wrote every label in it.
   * The labels are passed to React as strings and nowhere else; see
   * `subtitleTrackOptions`, which is where they are bounded.
   */
  readonly tracks: MediaTracks;
  readonly settings: DualSubtitleSettings;
  readonly onSettingsChange: (next: DualSubtitleSettings) => void;
  readonly selection: SubtitleSelection;
  /**
   * A track was chosen for a slot.
   *
   * Not `onSettingsChange`, because the selection is not a setting: the
   * controller owns it (`selectSubtitleTrack` is a command that can fail), and a
   * menu that wrote it into local settings would show a track the engine never
   * switched to.
   */
  readonly onSelectTrack: (slot: SubtitleLayerId, id: string | null) => void;
  /**
   * The control that opens the menu. Defaults to a button naming the current
   * track, which is what a control bar wants.
   */
  readonly trigger?: ReactNode;
  /** Which layer's tab is open first. Defaults to the primary layer. */
  readonly initialLayer?: SubtitleLayerId;
  readonly className?: string;
}

export function SubtitleMenu({
  tracks,
  settings,
  onSettingsChange,
  selection,
  onSelectTrack,
  trigger,
  initialLayer = "primary",
  className,
}: SubtitleMenuProps) {
  const [layer, setLayer] = useState<SubtitleLayerId>(initialLayer);
  const options = useMemo(() => subtitleTrackOptions(tracks), [tracks]);

  /*
   * Whether the second tab exists.
   *
   * `canShowSecondarySubtitles` answers "is there a second track to show", which
   * is the question for *offering* the feature. It is not the question for
   * *hiding* it: a file with one subtitle track can still have a secondary layer
   * switched on from the last file played, and if the tab vanished with it the
   * user would have no way to reach the switch that turns it off — the setting
   * would be stuck on, invisibly, across every subsequent file. So the tab is
   * shown when the feature is available *or* when the layer is already on.
   */
  const showSecondLayer = canShowSecondarySubtitles(tracks) || settings.secondary.enabled;

  const setLayerSettings = (side: SubtitleLayerId) => (next: SubtitleLayerSettings) =>
    onSettingsChange({ ...settings, [side]: next });

  const controlsFor = (side: SubtitleLayerId) => (
    <SubtitleLayerControls
      side={side}
      idPrefix={`subtitle-${side}`}
      settings={settings[side]}
      onChange={setLayerSettings(side)}
      tracks={options}
      trackId={selection[side]}
      onSelectTrack={(id) => onSelectTrack(side, id)}
    />
  );

  return (
    <Popover>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button type="button" variant="ghost" size="sm" className={className}>
            <CaptionsGlyph />
            {describeSubtitleSelection(options, selection.primary)}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        // The panel is a `dialog` to Radix and has no name of its own. Without
        // this it is announced as an unnamed dialog, which is worse than no role
        // at all: a screen reader says "dialog" and then nothing about which one.
        aria-label="Subtitle settings"
        className="max-h-[min(32rem,80vh)] w-80 overflow-y-auto p-4"
      >
        {options.length === 0 ? (
          /*
           * No subtitle tracks. A line of text rather than an `EmptyState`: an
           * empty state is a whole screen's way of saying something is missing,
           * and this is a popover the user opened deliberately — they need one
           * sentence, not a headline and an illustration.
           */
          <p data-slot="subtitle-menu-empty" className="text-sm text-text-muted">
            This item has no subtitle tracks. You can add one from the media's own track list, or
            load an external file while it plays.
          </p>
        ) : showSecondLayer ? (
          <Tabs value={layer} onValueChange={(value: string) => setLayer(value as SubtitleLayerId)}>
            <TabsList aria-label="Subtitle layer">
              <TabsTrigger value="primary">Primary</TabsTrigger>
              <TabsTrigger value="secondary">Secondary</TabsTrigger>
            </TabsList>
            <TabsContent value="primary" className="pt-4">
              {controlsFor("primary")}
            </TabsContent>
            <TabsContent value="secondary" className="pt-4">
              {controlsFor("secondary")}
            </TabsContent>
          </Tabs>
        ) : (
          controlsFor("primary")
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The captions mark.
 *
 * Drawn here rather than imported for the reason `src/lib/icons.tsx` sets out:
 * `@luma/ui`'s `IconButton` types its `icon` prop as `lucide-react`'s
 * `LucideIcon`, and `lucide-react` is a dependency of that package rather than
 * of this one, so the type is not importable here. This is one glyph used as a
 * `Button`'s child, so it needs no icon typing at all — and it is
 * `stroke="currentColor"` on Lucide's 24×24 grid, so it inherits the button's
 * colour and sits beside a genuine Lucide icon without looking foreign.
 */
function CaptionsGlyph() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 12h3M14 12h3" />
    </svg>
  );
}
