import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaSource } from "@luma/media-core";
import { DEFAULT_SUBTITLE_LAYER_SETTINGS, type DualSubtitleSettings } from "@luma/media-ui";
import type { Cue, SubtitleStylePatch } from "@luma/subtitles";
import type { PickedSubtitle } from "@luma/platform";

import { useI18n } from "./i18n";
import {
  loadSubtitleVisualPreferences,
  saveSubtitleVisualPreferences,
} from "./playback-preferences";
import type { LumaSession } from "./session";

export interface DroppedSubtitles {
  readonly token: number;
  readonly files: readonly PickedSubtitle[];
}

type Slot = "primary" | "secondary";

interface LoadedSubtitle {
  readonly id: string;
  readonly filename: string;
  readonly cues: readonly Cue[];
  readonly documentStyle?: SubtitleStylePatch;
}

let externalTrackCounter = 0;

/**
 * Dynamically imports `@luma/subtitles` on demand so the 190 kB subtitle parser
 * stays out of the initial entry bundle until a subtitle file is opened or dropped.
 */
async function parseAllAsync(files: readonly PickedSubtitle[]): Promise<{
  loaded: LoadedSubtitle[];
  error?: string;
}> {
  const { parseSubtitle, styleFor, stylePatchFromDefinition } = await import("@luma/subtitles");
  const loaded: LoadedSubtitle[] = [];
  let error: string | undefined;

  for (const file of files) {
    try {
      const parsed = parseSubtitle(file.text, { filename: file.name });
      if (!parsed.ok) {
        error = parsed.error.message || file.name;
        continue;
      }
      const defaultDef =
        styleFor(parsed.value.document, "default") ??
        parsed.value.document.styles.values().next().value;
      const documentStyle =
        defaultDef === undefined
          ? undefined
          : stylePatchFromDefinition(defaultDef, parsed.value.document.resolution);
      externalTrackCounter += 1;
      loaded.push({
        id: `external:${String(externalTrackCounter)}:${file.name}`,
        filename: file.name,
        cues: parsed.value.document.cues,
        ...(documentStyle === undefined ? {} : { documentStyle }),
      });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : file.name;
    }
  }

  return error === undefined ? { loaded } : { loaded, error };
}

function freeSlot(current: { primary?: LoadedSubtitle; secondary?: LoadedSubtitle }): Slot {
  return current.primary === undefined ? "primary" : "secondary";
}

function resetPerTrackTiming(prev: DualSubtitleSettings): DualSubtitleSettings {
  return {
    primary: {
      ...prev.primary,
      enabled: DEFAULT_SUBTITLE_LAYER_SETTINGS.primary.enabled,
      delayMs: 0,
    },
    secondary: {
      ...prev.secondary,
      enabled: DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary.enabled,
      delayMs: 0,
    },
  };
}

// A subtitle belongs to a source, not to a route. Manual picks and drops
// share the same state so closing the player view cannot reapply an old drop.
export function useSubtitleSession(
  session: LumaSession,
  source: MediaSource | undefined,
  dropped?: DroppedSubtitles,
) {
  const { t } = useI18n();
  const { controller } = session.player;
  const generation = useRef(0);
  const appliedDropToken = useRef<number | undefined>(undefined);
  const [sourceId, setSourceId] = useState(source?.id);
  const [subtitles, setSubtitles] = useState<{
    primary?: LoadedSubtitle;
    secondary?: LoadedSubtitle;
  }>({});
  const [subtitleSettings, setSubtitleSettingsState] = useState<DualSubtitleSettings>(() =>
    session.platform.kind === "memory"
      ? DEFAULT_SUBTITLE_LAYER_SETTINGS
      : loadSubtitleVisualPreferences(DEFAULT_SUBTITLE_LAYER_SETTINGS),
  );
  const subtitleSettingsRef = useRef(subtitleSettings);
  useEffect(() => {
    subtitleSettingsRef.current = subtitleSettings;
  }, [subtitleSettings]);
  const [subtitleError, setSubtitleError] = useState<string | undefined>(undefined);

  if (source?.id !== sourceId) {
    setSourceId(source?.id);
    setSubtitles({});
    setSubtitleError(undefined);
    setSubtitleSettingsState(resetPerTrackTiming);
  }

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [source?.id],
  );

  // Parse dropped subtitle files asynchronously in an effect rather than blocking render.
  useEffect(() => {
    if (dropped === undefined || dropped.token === appliedDropToken.current) return;
    appliedDropToken.current = dropped.token;
    const request = ++generation.current;
    let cancelled = false;

    void parseAllAsync(dropped.files).then(({ loaded, error }) => {
      if (cancelled || generation.current !== request) return;
      setSubtitleError(error);
      if (loaded.length === 0) return;

      let enabledPrimary = false;
      let enabledSecondary = false;
      setSubtitles((current) => {
        const next: Partial<Record<Slot, LoadedSubtitle>> = { ...current };
        for (const file of loaded.slice(0, 2)) {
          const slot =
            loaded.length > 1 ? (file === loaded[0] ? "primary" : "secondary") : freeSlot(next);
          next[slot] = file;
          if (slot === "primary") enabledPrimary = true;
          else enabledSecondary = true;
        }
        return next;
      });
      if (enabledPrimary || enabledSecondary) {
        setSubtitleSettingsState((prev) => ({
          primary: enabledPrimary ? { ...prev.primary, enabled: true } : prev.primary,
          secondary: enabledSecondary ? { ...prev.secondary, enabled: true } : prev.secondary,
        }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [dropped]);

  // Keep native TextTrack visibility in sync without performing side effects inside setState updaters.
  const setSubtitleSettings = useCallback(
    (
      updater:
        | DualSubtitleSettings
        | ((prev: DualSubtitleSettings) => DualSubtitleSettings),
    ): void => {
      const prev = subtitleSettingsRef.current;
      const next = typeof updater === "function" ? updater(prev) : updater;
      subtitleSettingsRef.current = next;
      setSubtitleSettingsState(next);

      if (session.platform.kind !== "memory") {
        saveSubtitleVisualPreferences(next);
      }

      if (prev.primary.enabled && !next.primary.enabled) {
        const snapshot = controller.getSnapshot();
        if (snapshot.subtitles.primary !== null) {
          void controller.selectSubtitleTrack(null, "primary").catch(() => {});
        }
      }
    },
    [controller, session.platform.kind],
  );

  const openSubtitle = useCallback(
    async (slot: Slot): Promise<void> => {
      const request = ++generation.current;
      const picked = await session.platform.dialogs.openSubtitle().catch(() => {
        if (generation.current === request) setSubtitleError(t.subtitles.parseError);
      });
      if (generation.current !== request || picked === undefined) return;
      const { loaded, error } = await parseAllAsync([picked]);
      if (generation.current !== request) return;
      setSubtitleError(error === undefined ? undefined : t.subtitles.parseError);
      const file = loaded[0];
      if (file !== undefined) {
        setSubtitles((current) => ({ ...current, [slot]: file }));
        setSubtitleSettingsState((prev) =>
          prev[slot].enabled
            ? prev
            : {
                ...prev,
                [slot]: { ...prev[slot], enabled: true },
              },
        );
      }
    },
    [session.platform.dialogs, t.subtitles.parseError],
  );

  const clearSubtitleSlot = useCallback(
    (slot: Slot): void => {
      setSubtitles((current) => {
        const next = { ...current };
        delete next[slot];
        return next;
      });
      void controller.selectSubtitleTrack(null, slot).catch(() => {});
    },
    [controller],
  );

  return {
    subtitles,
    setSubtitles,
    subtitleSettings,
    setSubtitleSettings,
    subtitleError,
    openSubtitle,
    clearSubtitleSlot,
  };
}
export type SubtitleSession = ReturnType<typeof useSubtitleSession>;
