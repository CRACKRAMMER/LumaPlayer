/*
 * The dual-subtitle layer model.
 *
 * The brief § 21 requires two subtitle tracks displayed at once, each with
 * independent size, position and styling, and says explicitly that this is not
 * a matter of joining two strings. This module is where that requirement is
 * made structural rather than aspirational.
 *
 * ## Why a layer is not a string
 *
 * A track has more state than its text. It has its own cue list, its own delay
 * (two files timed against different releases is the normal case), its own
 * style, its own alignment, and its own on/off switch. Joining two tracks into
 * one string throws all of it away: the joined string has one font size, one
 * colour, one position, and no way to say "the Japanese line goes above the
 * English one" or "the second file runs 400ms late". So each track is a
 * *layer* — a separate render root with its own resolved style — and the two
 * layers share nothing but the box they are positioned in.
 *
 * ## Why settings are a sparse patch
 *
 * A subtitle file carries its own typesetting (an ASS `Style:` line, WebVTT
 * `STYLE` blocks). A user who has never opened the subtitle menu must see the
 * file's own choices, not this package's defaults — that is what "the file was
 * typeset by someone who knew what they were doing" means. So the settings here
 * are a *patch* whose fields are absent until the user changes them, and the
 * resolved style (`resolveSubtitleStyle`) applies them last, over the file.
 * A settings object that always carried every field would silently override
 * every file's typesetting with our defaults, which looks like the file being
 * ignored and is a bug nobody would think to report.
 *
 * `enabled` and `delayMs` live on the same object even though they are not
 * style: they travel together everywhere the UI touches a layer, and splitting
 * them into two parallel records would mean two props and two chances for the
 * primary and secondary values to be crossed.
 */

import { clamp } from "@luma/shared";
import {
  DEFAULT_PRIMARY_STYLE,
  DEFAULT_SECONDARY_STYLE,
  findSubtitleStylePreset,
  resolveSubtitleStyle,
} from "@luma/subtitles";

import type {
  SubtitleAlignment,
  SubtitleStyle,
  SubtitleStyleOverrides,
  SubtitleStylePatch,
  SubtitleStylePresetId,
} from "@luma/subtitles";

/** The two slots the controller selects subtitle tracks into. */
export type SubtitleLayerId = "primary" | "secondary";

/** Both slots, in the order they are stacked on screen. */
export const SUBTITLE_LAYER_IDS = ["primary", "secondary"] as const;

/**
 * The style a layer starts from before anything is applied to it.
 *
 * The secondary default is deliberately smaller, dimmer and higher up the frame
 * than the primary (see `DEFAULT_SECONDARY_STYLE`): the two must not overlap,
 * and the eye should land on the primary language first. A caller that renders
 * only the secondary layer gets the primary's base instead — "the only subtitle
 * on screen" should look like a normal subtitle, not like a footnote.
 */
export function subtitleLayerBase(side: SubtitleLayerId): SubtitleStyle {
  return side === "primary" ? DEFAULT_PRIMARY_STYLE : DEFAULT_SECONDARY_STYLE;
}

/**
 * One layer's state: the user's sparse style patch plus the two non-style
 * switches.
 *
 * `extends SubtitleStyleOverrides` rather than holding a nested `style` field
 * because `resolveSubtitleStyle` takes the overrides object directly, and
 * wrapping it would mean every call site spelling out `settings.style`. The two
 * extra fields are named so they cannot collide with a style field.
 */
export interface SubtitleLayerSettings extends SubtitleStyleOverrides {
  /** Whether this layer is shown. The secondary layer starts off. */
  readonly enabled: boolean;
  /**
   * Milliseconds to shift this layer by. Positive shows subtitles later,
   * matching the sign of the player's own delay control.
   */
  readonly delayMs: number;
}

export interface DualSubtitleSettings {
  readonly primary: SubtitleLayerSettings;
  readonly secondary: SubtitleLayerSettings;
}

/**
 * Bounds on the values a user may reach through the menu.
 *
 * These are not arbitrary: `fontSize` is a percentage of the *video box height*
 * (see `toCssVariables`, which emits it as `cqh`), so 20% is a very large
 * subtitle and 1% is unreadable — the useful range is narrow. They are enforced
 * here, at the point the value becomes a style, rather than only in the slider,
 * because these values are persisted: a settings file edited by hand, or
 * written by an older build, must not be able to produce `font-size: 900cqh`
 * that covers the whole frame, or a delay of an hour that makes the subtitle
 * appear to be broken.
 */
export const SUBTITLE_LAYER_LIMITS = {
  fontSize: { min: 1, max: 20 },
  opacity: { min: 0, max: 1 },
  backgroundOpacity: { min: 0, max: 1 },
  verticalOffset: { min: 0, max: 50 },
  delayMs: { min: -60_000, max: 60_000 },
} as const;

/** The delay step a "sync subtitles earlier/later" control moves by. */
export const SUBTITLE_DELAY_STEP_MS = 100;

/** The largest delay the sync control will reach, in either direction. */
export const SUBTITLE_DELAY_RANGE_MS = SUBTITLE_LAYER_LIMITS.delayMs.max;

export const DEFAULT_SUBTITLE_LAYER_SETTINGS: DualSubtitleSettings = {
  // Both layers start with an empty patch: nothing the user has not chosen is
  // written, so the file's own typesetting survives.
  primary: { enabled: true, delayMs: 0 },
  secondary: { enabled: false, delayMs: 0 },
};

/** The settings a "reset this layer" action restores. */
export function resetLayerSettings(side: SubtitleLayerId): SubtitleLayerSettings {
  return { enabled: side === "primary", delayMs: 0 };
}

/**
 * Normalise a delay into the useful range and to whole milliseconds.
 *
 * `NaN` becomes 0 rather than the range minimum: a missing delay means "no
 * delay", and a corrupted value that snapped to −60s would look like every
 * subtitle in the file had vanished.
 */
export function clampSubtitleDelay(milliseconds: number): number {
  if (!Number.isFinite(milliseconds)) return 0;
  return clamp(
    Math.round(milliseconds),
    SUBTITLE_LAYER_LIMITS.delayMs.min,
    SUBTITLE_LAYER_LIMITS.delayMs.max,
  );
}

/** Move a delay by `steps` of `SUBTITLE_DELAY_STEP_MS`, clamped. */
export function nudgeSubtitleDelay(milliseconds: number, steps: number): number {
  if (!Number.isFinite(steps)) return clampSubtitleDelay(milliseconds);
  return clampSubtitleDelay(milliseconds + Math.round(steps) * SUBTITLE_DELAY_STEP_MS);
}

/**
 * The style patch a layer contributes, with the switches removed.
 *
 * The result is a plain `SubtitleStyleOverrides`, which is what
 * `resolveSubtitleStyle` takes — so the layer model contributes to the style
 * resolution without the style resolver having to know what a layer is.
 */
export function subtitleLayerOverrides(settings: SubtitleLayerSettings): SubtitleStyleOverrides {
  const { enabled: _enabled, delayMs: _delayMs, ...overrides } = settings;
  return overrides;
}

/**
 * The style one layer renders with, fully resolved.
 *
 * Precedence follows `resolveSubtitleStyle`: layer default → preset → the
 * file's document style → the cue's own style → the user's patch. The user
 * comes last on purpose (§ 21): someone who set the secondary language to 6%
 * wants 6% even when the script typesets it at 2%.
 */
export function resolveLayerStyle(
  settings: SubtitleLayerSettings,
  side: SubtitleLayerId,
  options: { readonly documentStyle?: SubtitleStylePatch; readonly cue?: SubtitleStylePatch } = {},
): SubtitleStyle {
  return resolveSubtitleStyle({
    base: subtitleLayerBase(side),
    ...(options.documentStyle === undefined ? {} : { document: options.documentStyle }),
    ...(options.cue === undefined ? {} : { cue: options.cue }),
    overrides: subtitleLayerOverrides(settings),
  });
}

/**
 * Apply a preset to a layer, clearing the fields it defines.
 *
 * A preset is a *starting point*, not a layer of paint. Picking "Large" after
 * setting the size to 7% has to actually produce large text, so the fields the
 * preset names are dropped from the user's patch and the preset supplies them
 * instead. Without this the preset would be merged under a stale explicit
 * field and appear to do nothing — the single most common bug in a subtitle
 * style menu.
 *
 * Fields the preset does *not* name (a hand-picked colour, say) are kept: the
 * user asked for a size, not for their colour to be forgotten.
 */
export function applyLayerPreset(
  settings: SubtitleLayerSettings,
  preset: SubtitleStylePresetId,
): SubtitleLayerSettings {
  const patch = findSubtitleStylePreset(preset)?.patch;
  if (!patch) return { ...settings, preset };

  const next = { ...settings } as Record<string, unknown>;
  for (const [field, value] of Object.entries(patch)) {
    const isGroup =
      typeof value === "object" && value !== null && !Array.isArray(value) && value !== undefined;
    if (!isGroup) {
      delete next[field];
      continue;
    }
    // A grouped field (outline, shadow, background, position) is merged key by
    // key rather than dropped whole: the user's hand-picked outline *colour*
    // is not what "Large" is about, and discarding it would make picking a size
    // silently throw away an unrelated choice.
    const existing = next[field];
    if (typeof existing !== "object" || existing === null) continue;
    const remaining = { ...(existing as Record<string, unknown>) };
    for (const key of Object.keys(value as Record<string, unknown>)) delete remaining[key];
    if (Object.keys(remaining).length === 0) delete next[field];
    else next[field] = remaining;
  }
  next.preset = preset;
  return next as unknown as SubtitleLayerSettings;
}

/**
 * Merge a patch into a layer's settings.
 *
 * `undefined` values in the patch clear a field rather than being ignored, so
 * "reset this one control" is expressible by passing `undefined`. Every other
 * merge in this package treats `undefined` as "leave alone"; this one has to
 * differ because a style patch's fields are all optional and there would
 * otherwise be no way to unset one.
 */
export function patchLayerSettings(
  settings: SubtitleLayerSettings,
  patch: SubtitleStyleOverrides,
): SubtitleLayerSettings {
  const next: SubtitleLayerSettings = { ...settings };
  const target = next as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
  return next;
}

/**
 * A human-readable name for a layer, for menu labels and aria text.
 *
 * Both languages are just "subtitle tracks" to the controller, so the UI has to
 * supply the only distinguishing word the user will ever see. "Primary" and
 * "Secondary" are the words the brief uses, so they are the words here.
 */
export function subtitleLayerLabel(side: SubtitleLayerId): string {
  return side === "primary" ? "Primary subtitles" : "Secondary subtitles";
}

/**
 * Set a layer's alignment, keeping the rest of its position intact.
 *
 * `position` is a group in the style model (`SubtitlePositionStyle`), so
 * writing one field of it by hand means spreading the existing group — and a
 * caller who forgets turns "align this to the top" into "and reset the vertical
 * offset to nothing", because `mergeSubtitleStyle` merges groups key by key and
 * an absent key is an absent key. These two helpers exist so the menu never has
 * to remember that, and so the reason is written down once.
 */
export function setLayerAlignment(
  settings: SubtitleLayerSettings,
  alignment: SubtitleAlignment,
): SubtitleLayerSettings {
  return {
    ...settings,
    position: { ...settings.position, alignment },
  };
}

/** Set a layer's vertical offset, clamped to the usable range. */
export function setLayerVerticalOffset(
  settings: SubtitleLayerSettings,
  verticalOffset: number,
): SubtitleLayerSettings {
  return {
    ...settings,
    position: {
      ...settings.position,
      verticalOffset: Number.isFinite(verticalOffset)
        ? clamp(
            verticalOffset,
            SUBTITLE_LAYER_LIMITS.verticalOffset.min,
            SUBTITLE_LAYER_LIMITS.verticalOffset.max,
          )
        : SUBTITLE_LAYER_LIMITS.verticalOffset.min,
    },
  };
}

/** Set a layer's delay, clamped to the usable range. */
export function setLayerDelay(
  settings: SubtitleLayerSettings,
  delayMs: number,
): SubtitleLayerSettings {
  return { ...settings, delayMs: clampSubtitleDelay(delayMs) };
}
