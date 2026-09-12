/*
 * One subtitle layer's controls.
 *
 * ## Why this is a separate component from the menu around it
 *
 * § 21 wants two subtitle tracks with independent size, position and styling —
 * and "independent" is a property of the *state*, not of the rendering. The way
 * a dual-subtitle UI goes wrong is that the second layer quietly shares a
 * setting with the first, and the way that happens in code is that one panel is
 * written and then a boolean is threaded through it. So the panel is written
 * once, takes exactly one layer's settings, and returns exactly one layer's next
 * settings; the menu renders two of them and nothing else. There is no branch
 * anywhere below that asks which layer it is, and there cannot be one, because
 * the component has no way to find out.
 *
 * ## Every control here is a Radix primitive from `@luma/ui`
 *
 * `Switch`, `Select`, `Slider` and `RadioGroup` are all keyboard operable and
 * screen-reader labelled by construction — arrow keys move a slider, a select
 * opens with Enter and is navigated with arrows, a radio group is one tab stop
 * with arrow-key movement inside it. The delay stepper is the one control with
 * no primitive behind it, so it is built from real `<button>` elements rather
 * than clickable `<span>`s; the readout between them is a live `<output>`, so a
 * user who cannot see the number hears it change.
 *
 * ## Colour comes from a fixed list, never from the file
 *
 * The swatches below are literals written in this file. A preset or a
 * hand-picked colour reaches the renderer as one of these values or not at all,
 * which is the § 68 rule applied at the point of entry: the user picks from a
 * closed set, so no string a subtitle file wrote can ever be the thing that ends
 * up in the `color` declaration. The alternative — a free-text colour field —
 * would hand an arbitrary string to `resolveLayerStyle`, and "validate it on the
 * way in" is exactly the arrangement the renderer's own validation exists to
 * stop depending on.
 */

import { Button, Radio, RadioGroup, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Slider, Switch } from "@luma/ui";

import {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  SUBTITLE_DELAY_STEP_MS,
  SUBTITLE_LAYER_LIMITS,
  applyLayerPreset,
  nudgeSubtitleDelay,
  patchLayerSettings,
  resetLayerSettings,
  setLayerAlignment,
  setLayerDelay,
  setLayerVerticalOffset,
  subtitleLayerLabel,
} from "../lib/subtitle-layers";
import { formatSubtitleDelay, subtitlePresetOptions } from "../lib/subtitle-menu-model";
import type { SubtitleLayerId, SubtitleLayerSettings } from "../lib/subtitle-layers";
import type { SubtitleTrackOption } from "../lib/subtitle-menu-model";
import type { SubtitleAlignment, SubtitleStylePresetId } from "@luma/subtitles";

/**
 * The value a "no track" row carries.
 *
 * Radix's `Select` treats `""` as "no selection" and refuses it as an item
 * value, so "Off" — which is a real, selectable state, not an absence — needs a
 * sentinel. It is a string no track id can be, because track ids are generated
 * by the engine and this one starts with two underscores and is not a valid
 * identifier in any container format's namespace.
 */
export const SUBTITLE_OFF_VALUE = "__off__";

/** How far one press of the size slider moves, as a percentage of frame height. */
const FONT_SIZE_STEP = 0.5;

/** How far one press of the position slider moves, as a percentage of height. */
const VERTICAL_OFFSET_STEP = 1;

/**
 * Text colours the menu offers, plus the absence of a choice.
 *
 * `undefined` means "leave the file's own colour alone", and it is listed first
 * because it is the default: a user who never opens this menu must see the
 * typesetting the file's author chose, and a menu whose first swatch is a colour
 * would imply we had already overridden it.
 */
const COLOR_CHOICES: readonly { readonly value: string | undefined; readonly name: string }[] = [
  { value: undefined, name: "File default" },
  { value: "#ffffff", name: "White" },
  { value: "#ffe066", name: "Yellow" },
  { value: "#7ee787", name: "Green" },
  { value: "#79c0ff", name: "Blue" },
  { value: "#ffa6c9", name: "Pink" },
];

/** The nine alignments, named the way they sit on screen. */
const ALIGNMENTS: readonly { readonly value: SubtitleAlignment; readonly name: string }[] = [
  { value: "bottom-left", name: "Bottom left" },
  { value: "bottom-center", name: "Bottom" },
  { value: "bottom-right", name: "Bottom right" },
  { value: "middle-left", name: "Middle left" },
  { value: "middle-center", name: "Middle" },
  { value: "middle-right", name: "Middle right" },
  { value: "top-left", name: "Top left" },
  { value: "top-center", name: "Top" },
  { value: "top-right", name: "Top right" },
];

const CHOICE_UNSET = "__unset__";

export interface SubtitleLayerControlsProps {
  readonly side: SubtitleLayerId;
  readonly settings: SubtitleLayerSettings;
  /** Called with the whole next settings object for this layer. */
  readonly onChange: (next: SubtitleLayerSettings) => void;
  readonly tracks: readonly SubtitleTrackOption[];
  /** The track this layer is currently showing, or `null` for off. */
  readonly trackId: string | null;
  readonly onSelectTrack: (id: string | null) => void;
  /**
   * Prefix for every `id`/`htmlFor` pair in the panel.
   *
   * Two instances of this component are on screen at once and both have a
   * "Font size" label, so without a per-layer prefix the second panel's label
   * would point at the first panel's slider — a real bug that only shows up for
   * someone using a screen reader.
   */
  readonly idPrefix: string;
}

export function SubtitleLayerControls({
  side,
  settings,
  onChange,
  tracks,
  trackId,
  onSelectTrack,
  idPrefix,
}: SubtitleLayerControlsProps) {
  const label = subtitleLayerLabel(side);
  const presetOptions = subtitlePresetOptions();
  const alignment = settings.position?.alignment ?? DEFAULT_SUBTITLE_LAYER_SETTINGS[side].position?.alignment ?? "bottom-center";
  const verticalOffset = settings.position?.verticalOffset ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${idPrefix}-enabled`} className="text-sm font-medium text-text">
          Show {label.toLowerCase()}
        </label>
        <Switch
          id={`${idPrefix}-enabled`}
          checked={settings.enabled}
          onCheckedChange={(enabled: boolean) => onChange({ ...settings, enabled })}
        />
      </div>

      <Field id={`${idPrefix}-track`} label="Track">
        <Select
          value={trackId ?? SUBTITLE_OFF_VALUE}
          onValueChange={(value: string) => onSelectTrack(value === SUBTITLE_OFF_VALUE ? null : value)}
        >
          <SelectTrigger id={`${idPrefix}-track`} aria-label={`${label} track`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SUBTITLE_OFF_VALUE}>Off</SelectItem>
            {tracks.map((track) => (
              <SelectItem key={track.id} value={track.id} disabled={!track.selectable}>
                {track.label}
                {track.description === undefined ? null : ` — ${track.description}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field id={`${idPrefix}-preset`} label="Style">
        <Select
          value={settings.preset ?? CHOICE_UNSET}
          onValueChange={(value: string) =>
            // Radix hands back a `string` because an item's value is a DOM
            // attribute; the only strings that can arrive here are the ones this
            // component put in, and `presetOptions` builds them from
            // `SUBTITLE_STYLE_PRESETS`, so the cast names a set this code
            // controls. An unrecognised id is not a crash either way —
            // `applyLayerPreset` looks the preset up and returns the settings
            // with the id recorded when it finds nothing.
            onChange(
              value === CHOICE_UNSET
                ? patchLayerSettings(settings, { preset: undefined })
                : applyLayerPreset(settings, value as SubtitleStylePresetId),
            )
          }
        >
          <SelectTrigger id={`${idPrefix}-preset`} aria-label={`${label} style`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CHOICE_UNSET}>File default</SelectItem>
            {presetOptions.map((preset) => (
              <SelectItem key={preset.id} value={preset.id}>
                {preset.name} — {preset.description}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <SliderRow
        id={`${idPrefix}-size`}
        label="Size"
        value={settings.fontSize ?? DEFAULT_FONT_SIZE_PERCENT}
        min={SUBTITLE_LAYER_LIMITS.fontSize.min}
        max={SUBTITLE_LAYER_LIMITS.fontSize.max}
        step={FONT_SIZE_STEP}
        readout={`${(settings.fontSize ?? DEFAULT_FONT_SIZE_PERCENT).toFixed(1)}% of height`}
        onChange={(fontSize) => onChange(patchLayerSettings(settings, { fontSize }))}
      />

      <SliderRow
        id={`${idPrefix}-background`}
        label="Background"
        value={settings.background?.opacity ?? 0}
        min={SUBTITLE_LAYER_LIMITS.backgroundOpacity.min}
        max={SUBTITLE_LAYER_LIMITS.backgroundOpacity.max}
        step={0.05}
        readout={percentLabel(settings.background?.opacity ?? 0)}
        onChange={(opacity) =>
          // The background is a group, and `patchLayerSettings` replaces a field
          // wholesale rather than merging into it — so the existing keys have to
          // be spread here or picking an opacity would drop the background's
          // colour and padding.
          onChange(patchLayerSettings(settings, { background: { ...settings.background, opacity } }))
        }
      />

      <fieldset className="flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium text-text">Colour</legend>
        <ColorChoices
          name={`${idPrefix}-color`}
          value={settings.color}
          onChange={(color) => onChange(patchLayerSettings(settings, { color }))}
        />
      </fieldset>

      <Field id={`${idPrefix}-align`} label="Position">
        <Select
          value={alignment}
          onValueChange={(value: string) => onChange(setLayerAlignment(settings, value as SubtitleAlignment))}
        >
          <SelectTrigger id={`${idPrefix}-align`} aria-label={`${label} position`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ALIGNMENTS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <SliderRow
        id={`${idPrefix}-offset`}
        label="Nudge"
        value={verticalOffset}
        min={SUBTITLE_LAYER_LIMITS.verticalOffset.min}
        max={SUBTITLE_LAYER_LIMITS.verticalOffset.max}
        step={VERTICAL_OFFSET_STEP}
        readout={`${Math.round(verticalOffset)}% from the ${edgeWord(alignment)} edge`}
        onChange={(next) => onChange(setLayerVerticalOffset(settings, next))}
      />

      <DelayStepper
        idPrefix={idPrefix}
        label={label}
        delayMs={settings.delayMs}
        onChange={(delayMs) => onChange(setLayerDelay(settings, delayMs))}
      />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => onChange(resetLayerSettings(side))}
        // Reset is a real action with a real cost — it discards every choice the
        // user made for this layer — so it is offered plainly and never as the
        // only way out of a state they cannot see.
        aria-label={`Reset ${label.toLowerCase()} to the file's own styling`}
      >
        Reset this layer
      </Button>
    </div>
  );
}

/**
 * The size a layer is shown at when the user has not chosen one.
 *
 * Only used for the slider's *display*: the value actually rendered comes from
 * `resolveLayerStyle`, which merges the file's own style over this. Showing the
 * resolved value here would mean the slider jumped around between cues as
 * different styles came into range.
 */
const DEFAULT_FONT_SIZE_PERCENT = 4.5;

function Field({
  id,
  label,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium text-text">
        {label}
      </label>
      {children}
    </div>
  );
}

function SliderRow({
  id,
  label,
  value,
  min,
  max,
  step,
  readout,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly readout: string;
  readonly onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium text-text">
          {label}
        </label>
        {/* The number the slider is on, in the units a person would say it in.
            `getValueLabel` on the slider covers a screen reader; this covers
            everyone else, and both read the same `readout` string. */}
        <span data-slot="subtitle-control-readout" className="text-xs text-text-muted">
          {readout}
        </span>
      </div>
      <Slider
        id={id}
        aria-label={label}
        getValueLabel={() => readout}
        value={value}
        min={min}
        max={max}
        step={step}
        onValueChange={onChange}
      />
    </div>
  );
}

function ColorChoices({
  name,
  value,
  onChange,
}: {
  readonly name: string;
  readonly value: string | undefined;
  readonly onChange: (value: string | undefined) => void;
}) {
  return (
    <RadioGroup
      aria-label="Subtitle colour"
      className="flex flex-wrap gap-2"
      value={value ?? CHOICE_UNSET}
      onValueChange={(next: string) => onChange(next === CHOICE_UNSET ? undefined : next)}
    >
      {COLOR_CHOICES.map((choice) => {
        const id = `${name}-${choice.value ?? "default"}`;
        return (
          <div key={id} className="flex items-center gap-1.5">
            <Radio
              id={id}
              value={choice.value ?? CHOICE_UNSET}
              // The swatch is decoration; the label is what carries the name.
              // A radio whose only content is a colour is unusable without
              // sight, and a colour name is not something a user should have to
              // infer from a hex value.
              className={choice.value === undefined ? undefined : "border-border-strong"}
              style={choice.value === undefined ? undefined : { backgroundColor: choice.value }}
            />
            <label htmlFor={id} className="text-xs text-text-muted">
              {choice.name}
            </label>
          </div>
        );
      })}
    </RadioGroup>
  );
}

/**
 * The delay control: two buttons and the number between them.
 *
 * Buttons rather than a slider, because this is the control a user reaches for
 * *while watching* — "that line came too early, nudge it" — and a step is the
 * unit they think in. A slider would make the common case (one or two steps)
 * harder to hit and would give no way to say how big a step is.
 *
 * The readout is an `<output>` with `aria-live="polite"`: it is the only visible
 * feedback that a press did anything, and for a screen-reader user a button
 * whose label never changes would be a button that appears to do nothing.
 */
function DelayStepper({
  idPrefix,
  label,
  delayMs,
  onChange,
}: {
  readonly idPrefix: string;
  readonly label: string;
  readonly delayMs: number;
  readonly onChange: (delayMs: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <span id={`${idPrefix}-delay-label`} className="text-sm font-medium text-text">
        Sync
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-describedby={`${idPrefix}-delay-label`}
          aria-label={`Show ${label.toLowerCase()} earlier`}
          disabled={delayMs <= SUBTITLE_LAYER_LIMITS.delayMs.min}
          onClick={() => onChange(nudgeSubtitleDelay(delayMs, -1))}
        >
          −{SUBTITLE_DELAY_STEP_MS} ms
        </Button>
        <output
          data-slot="subtitle-delay-readout"
          aria-live="polite"
          className="min-w-24 text-center text-sm tabular-nums text-text-muted"
        >
          {formatSubtitleDelay(delayMs)}
        </output>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-describedby={`${idPrefix}-delay-label`}
          aria-label={`Show ${label.toLowerCase()} later`}
          disabled={delayMs >= SUBTITLE_LAYER_LIMITS.delayMs.max}
          onClick={() => onChange(nudgeSubtitleDelay(delayMs, 1))}
        >
          +{SUBTITLE_DELAY_STEP_MS} ms
        </Button>
      </div>
    </div>
  );
}

/** "0%" / "45%" for the readout, with no decimals below 10%. */
function percentLabel(value: number): string {
  const percent = Math.round(value * 100);
  return `${percent}%`;
}

/**
 * The word for the edge a vertical offset is measured from.
 *
 * The readout has to name the edge, because the same offset means "up" on a
 * bottom-aligned layer and "down" on a top-aligned one, and a user who moved the
 * slider the wrong way would otherwise have no way to tell that the sign was
 * relative rather than absolute.
 */
function edgeWord(alignment: SubtitleAlignment): string {
  return alignment.startsWith("top") ? "top" : alignment.startsWith("middle") ? "middle" : "bottom";
}
