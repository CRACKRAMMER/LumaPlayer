import {
  Button,
  Radio,
  RadioGroup,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
} from "@luma/ui";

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

export const SUBTITLE_OFF_VALUE = "__off__";

const FONT_SIZE_STEP = 0.5;
const VERTICAL_OFFSET_STEP = 1;

const COLOR_VALUES: readonly { readonly value: string | undefined; readonly key: keyof SubtitleColorLabels }[] = [
  { value: undefined, key: "fileDefault" },
  { value: "#ffffff", key: "white" },
  { value: "#ffe066", key: "yellow" },
  { value: "#7ee787", key: "green" },
  { value: "#79c0ff", key: "blue" },
  { value: "#ffa6c9", key: "pink" },
];

const ALIGNMENT_VALUES: readonly SubtitleAlignment[] = [
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "middle-left",
  "middle-center",
  "middle-right",
  "top-left",
  "top-center",
  "top-right",
];

const CHOICE_UNSET = "__unset__";

export interface SubtitleColorLabels {
  readonly fileDefault: string;
  readonly white: string;
  readonly yellow: string;
  readonly green: string;
  readonly blue: string;
  readonly pink: string;
}

export interface SubtitleLayerControlsLabels {
  readonly layerName?: (side: SubtitleLayerId) => string;
  readonly showLayer?: (layerName: string) => string;
  readonly track?: string;
  readonly trackAria?: (layerName: string) => string;
  readonly off?: string;
  readonly style?: string;
  readonly styleAria?: (layerName: string) => string;
  readonly fileDefault?: string;
  readonly presetLabel?: (id: SubtitleStylePresetId, fallbackName: string, fallbackDescription: string) => string;
  readonly size?: string;
  readonly sizeReadout?: (percent: number) => string;
  readonly background?: string;
  readonly colorLegend?: string;
  readonly colorGroupAria?: string;
  readonly colors?: Partial<SubtitleColorLabels>;
  readonly position?: string;
  readonly positionAria?: (layerName: string) => string;
  readonly alignments?: Partial<Record<SubtitleAlignment, string>>;
  readonly nudge?: string;
  readonly nudgeReadout?: (percent: number, edge: "top" | "middle" | "bottom") => string;
  readonly sync?: string;
  readonly noDelay?: string;
  readonly earlierAria?: (layerName: string) => string;
  readonly laterAria?: (layerName: string) => string;
  readonly reset?: string;
  readonly resetAria?: (layerName: string) => string;
}

const DEFAULT_COLORS: SubtitleColorLabels = {
  fileDefault: "File default",
  white: "White",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  pink: "Pink",
};

const DEFAULT_ALIGNMENTS: Record<SubtitleAlignment, string> = {
  "bottom-left": "Bottom left",
  "bottom-center": "Bottom",
  "bottom-right": "Bottom right",
  "middle-left": "Middle left",
  "middle-center": "Middle",
  "middle-right": "Middle right",
  "top-left": "Top left",
  "top-center": "Top",
  "top-right": "Top right",
};

export interface SubtitleLayerControlsProps {
  readonly side: SubtitleLayerId;
  readonly settings: SubtitleLayerSettings;
  readonly onChange: (next: SubtitleLayerSettings) => void;
  readonly tracks: readonly SubtitleTrackOption[];
  readonly trackId: string | null;
  readonly onSelectTrack: (id: string | null) => void;
  readonly idPrefix: string;
  readonly labels?: SubtitleLayerControlsLabels;
}

export function SubtitleLayerControls({
  side,
  settings,
  onChange,
  tracks,
  trackId,
  onSelectTrack,
  idPrefix,
  labels,
}: SubtitleLayerControlsProps) {
  const layerLabel = labels?.layerName ? labels.layerName(side) : subtitleLayerLabel(side);
  const presetOptions = subtitlePresetOptions();
  const alignment =
    settings.position?.alignment ??
    DEFAULT_SUBTITLE_LAYER_SETTINGS[side].position?.alignment ??
    "bottom-center";
  const verticalOffset = settings.position?.verticalOffset ?? 0;
  const colors: SubtitleColorLabels = { ...DEFAULT_COLORS, ...labels?.colors };
  const alignments: Record<SubtitleAlignment, string> = {
    ...DEFAULT_ALIGNMENTS,
    ...labels?.alignments,
  };
  const edge = edgeWord(alignment);
  const fontSize = settings.fontSize ?? DEFAULT_FONT_SIZE_PERCENT;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${idPrefix}-enabled`} className="text-sm font-medium text-text">
          {labels?.showLayer ? labels.showLayer(layerLabel) : `Show ${layerLabel.toLowerCase()}`}
        </label>
        <Switch
          id={`${idPrefix}-enabled`}
          checked={settings.enabled}
          onCheckedChange={(enabled: boolean) => onChange({ ...settings, enabled })}
        />
      </div>

      <Field id={`${idPrefix}-track`} label={labels?.track ?? "Track"}>
        <Select
          value={trackId ?? SUBTITLE_OFF_VALUE}
          onValueChange={(value: string) =>
            onSelectTrack(value === SUBTITLE_OFF_VALUE ? null : value)
          }
        >
          <SelectTrigger
            id={`${idPrefix}-track`}
            aria-label={labels?.trackAria ? labels.trackAria(layerLabel) : `${layerLabel} track`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SUBTITLE_OFF_VALUE}>{labels?.off ?? "Off"}</SelectItem>
            {tracks.map((track) => (
              <SelectItem key={track.id} value={track.id} disabled={!track.selectable}>
                {track.label}
                {track.description === undefined ? null : ` — ${track.description}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field id={`${idPrefix}-preset`} label={labels?.style ?? "Style"}>
        <Select
          value={settings.preset ?? CHOICE_UNSET}
          onValueChange={(value: string) =>
            onChange(
              value === CHOICE_UNSET
                ? patchLayerSettings(settings, { preset: undefined })
                : applyLayerPreset(settings, value as SubtitleStylePresetId),
            )
          }
        >
          <SelectTrigger
            id={`${idPrefix}-preset`}
            aria-label={labels?.styleAria ? labels.styleAria(layerLabel) : `${layerLabel} style`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CHOICE_UNSET}>{labels?.fileDefault ?? "File default"}</SelectItem>
            {presetOptions.map((preset) => (
              <SelectItem key={preset.id} value={preset.id}>
                {labels?.presetLabel
                  ? labels.presetLabel(preset.id, preset.name, preset.description)
                  : `${preset.name} — ${preset.description}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <SliderRow
        id={`${idPrefix}-size`}
        label={labels?.size ?? "Size"}
        value={fontSize}
        min={SUBTITLE_LAYER_LIMITS.fontSize.min}
        max={SUBTITLE_LAYER_LIMITS.fontSize.max}
        step={FONT_SIZE_STEP}
        readout={
          labels?.sizeReadout
            ? labels.sizeReadout(fontSize)
            : `${fontSize.toFixed(1)}% of height`
        }
        onChange={(nextFontSize) => onChange(patchLayerSettings(settings, { fontSize: nextFontSize }))}
      />

      <SliderRow
        id={`${idPrefix}-background`}
        label={labels?.background ?? "Background"}
        value={settings.background?.opacity ?? 0}
        min={SUBTITLE_LAYER_LIMITS.backgroundOpacity.min}
        max={SUBTITLE_LAYER_LIMITS.backgroundOpacity.max}
        step={0.05}
        readout={percentLabel(settings.background?.opacity ?? 0)}
        onChange={(opacity) =>
          onChange(patchLayerSettings(settings, { background: { ...settings.background, opacity } }))
        }
      />

      <fieldset className="flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium text-text">
          {labels?.colorLegend ?? "Colour"}
        </legend>
        <ColorChoices
          name={`${idPrefix}-color`}
          value={settings.color}
          colors={colors}
          ariaLabel={labels?.colorGroupAria ?? "Subtitle colour"}
          onChange={(color) => onChange(patchLayerSettings(settings, { color }))}
        />
      </fieldset>

      <Field id={`${idPrefix}-align`} label={labels?.position ?? "Position"}>
        <Select
          value={alignment}
          onValueChange={(value: string) =>
            onChange(setLayerAlignment(settings, value as SubtitleAlignment))
          }
        >
          <SelectTrigger
            id={`${idPrefix}-align`}
            aria-label={
              labels?.positionAria ? labels.positionAria(layerLabel) : `${layerLabel} position`
            }
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ALIGNMENT_VALUES.map((option) => (
              <SelectItem key={option} value={option}>
                {alignments[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <SliderRow
        id={`${idPrefix}-offset`}
        label={labels?.nudge ?? "Nudge"}
        value={verticalOffset}
        min={SUBTITLE_LAYER_LIMITS.verticalOffset.min}
        max={SUBTITLE_LAYER_LIMITS.verticalOffset.max}
        step={VERTICAL_OFFSET_STEP}
        readout={
          labels?.nudgeReadout
            ? labels.nudgeReadout(Math.round(verticalOffset), edge)
            : `${Math.round(verticalOffset)}% from the ${edge} edge`
        }
        onChange={(next) => onChange(setLayerVerticalOffset(settings, next))}
      />

      <DelayStepper
        idPrefix={idPrefix}
        label={layerLabel}
        delayMs={settings.delayMs}
        syncLabel={labels?.sync ?? "Sync"}
        noDelayLabel={labels?.noDelay}
        earlierAria={
          labels?.earlierAria
            ? labels.earlierAria(layerLabel)
            : `Show ${layerLabel.toLowerCase()} earlier`
        }
        laterAria={
          labels?.laterAria ? labels.laterAria(layerLabel) : `Show ${layerLabel.toLowerCase()} later`
        }
        onChange={(delayMs) => onChange(setLayerDelay(settings, delayMs))}
      />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => onChange(resetLayerSettings(side))}
        aria-label={
          labels?.resetAria
            ? labels.resetAria(layerLabel)
            : `Reset ${layerLabel.toLowerCase()} to the file's own styling`
        }
      >
        {labels?.reset ?? "Reset this layer"}
      </Button>
    </div>
  );
}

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
  colors,
  ariaLabel,
  onChange,
}: {
  readonly name: string;
  readonly value: string | undefined;
  readonly colors: SubtitleColorLabels;
  readonly ariaLabel: string;
  readonly onChange: (value: string | undefined) => void;
}) {
  return (
    <RadioGroup
      aria-label={ariaLabel}
      className="flex flex-wrap gap-2"
      value={value ?? CHOICE_UNSET}
      onValueChange={(next: string) => onChange(next === CHOICE_UNSET ? undefined : next)}
    >
      {COLOR_VALUES.map((choice) => {
        const id = `${name}-${choice.value ?? "default"}`;
        return (
          <div key={id} className="flex items-center gap-1.5">
            <Radio
              id={id}
              value={choice.value ?? CHOICE_UNSET}
              className={choice.value === undefined ? undefined : "border-border-strong"}
              style={choice.value === undefined ? undefined : { backgroundColor: choice.value }}
            />
            <label htmlFor={id} className="text-xs text-text-muted">
              {colors[choice.key]}
            </label>
          </div>
        );
      })}
    </RadioGroup>
  );
}

function DelayStepper({
  idPrefix,
  delayMs,
  syncLabel,
  noDelayLabel,
  earlierAria,
  laterAria,
  onChange,
}: {
  readonly idPrefix: string;
  readonly label: string;
  readonly delayMs: number;
  readonly syncLabel: string;
  readonly noDelayLabel?: string;
  readonly earlierAria: string;
  readonly laterAria: string;
  readonly onChange: (delayMs: number) => void;
}) {
  const formattedDelay =
    Math.round(delayMs) === 0 && noDelayLabel !== undefined
      ? noDelayLabel
      : formatSubtitleDelay(delayMs);

  return (
    <div className="flex flex-col gap-2">
      <span id={`${idPrefix}-delay-label`} className="text-sm font-medium text-text">
        {syncLabel}
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-describedby={`${idPrefix}-delay-label`}
          aria-label={earlierAria}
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
          {formattedDelay}
        </output>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-describedby={`${idPrefix}-delay-label`}
          aria-label={laterAria}
          disabled={delayMs >= SUBTITLE_LAYER_LIMITS.delayMs.max}
          onClick={() => onChange(nudgeSubtitleDelay(delayMs, 1))}
        >
          +{SUBTITLE_DELAY_STEP_MS} ms
        </Button>
      </div>
    </div>
  );
}

function percentLabel(value: number): string {
  const percent = Math.round(value * 100);
  return `${percent}%`;
}

function edgeWord(alignment: SubtitleAlignment): "top" | "middle" | "bottom" {
  return alignment.startsWith("top") ? "top" : alignment.startsWith("middle") ? "middle" : "bottom";
}
