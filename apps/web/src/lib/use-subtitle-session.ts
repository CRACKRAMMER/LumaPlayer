import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaSource } from "@luma/media-core";
import { DEFAULT_SUBTITLE_LAYER_SETTINGS, type DualSubtitleSettings } from "@luma/media-ui";
import { useI18n } from "./i18n";
import type { LumaSession } from "./session";
import {
  parseSubtitle,
  styleFor,
  stylePatchFromDefinition,
  type Cue,
  type SubtitleStylePatch,
} from "@luma/subtitles";
import type { PickedSubtitle } from "@luma/platform";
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

function parseAll(files: readonly PickedSubtitle[]): {
  loaded: LoadedSubtitle[];
  error?: string;
} {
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
      loaded.push({
        id: `external:${file.name}`,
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
  const [sourceId, setSourceId] = useState(source?.id);
  const [subtitles, setSubtitles] = useState<{
    primary?: LoadedSubtitle;
    secondary?: LoadedSubtitle;
  }>({});
  const [subtitleSettings, setSubtitleSettings] = useState<DualSubtitleSettings>(
    DEFAULT_SUBTITLE_LAYER_SETTINGS,
  );
  const [subtitleError, setSubtitleError] = useState<string | undefined>(undefined);

  if (source?.id !== sourceId) {
    setSourceId(source?.id);
    setSubtitles({});
    setSubtitleError(undefined);
  }
  useEffect(
    () => () => {
      generation.current++;
    },
    [source?.id],
  );
  // Absorb dropped subtitle files without mounting extra sliders or flashing stale state.
  const [appliedDrop, setAppliedDrop] = useState<number | undefined>(undefined);
  if (dropped !== undefined && dropped.token !== appliedDrop) {
    setAppliedDrop(dropped.token);
    const { loaded, error } = parseAll(dropped.files);
    setSubtitleError(error);
    if (loaded.length > 0) {
      const next: Partial<Record<Slot, LoadedSubtitle>> =
        source?.id === sourceId ? { ...subtitles } : {};
      let enabledPrimary = false;
      let enabledSecondary = false;
      for (const file of loaded.slice(0, 2)) {
        const slot =
          loaded.length > 1 ? (file === loaded[0] ? "primary" : "secondary") : freeSlot(next);
        next[slot] = file;
        if (slot === "primary") enabledPrimary = true;
        else enabledSecondary = true;
      }
      setSubtitles(next);
      if (enabledPrimary || enabledSecondary) {
        setSubtitleSettings((prev) => ({
          primary: enabledPrimary ? { ...prev.primary, enabled: true } : prev.primary,
          secondary: enabledSecondary ? { ...prev.secondary, enabled: true } : prev.secondary,
        }));
      }
    }
  }

  const openSubtitle = useCallback(
    async (slot: Slot): Promise<void> => {
      const request = ++generation.current;
      const picked = await session.platform.dialogs.openSubtitle().catch(() => {
        if (generation.current === request) setSubtitleError(t.subtitles.parseError);
      });
      if (generation.current !== request) return;
      if (picked === undefined) return;
      const { loaded, error } = parseAll([picked]);
      setSubtitleError(error === undefined ? undefined : t.subtitles.parseError);
      const file = loaded[0];
      if (file !== undefined) {
        setSubtitles((current) => ({ ...current, [slot]: file }));
        if (!subtitleSettings[slot].enabled) {
          setSubtitleSettings((prev) => ({
            ...prev,
            [slot]: { ...prev[slot], enabled: true },
          }));
        }
      }
    },
    [session.platform.dialogs, subtitleSettings, t.subtitles.parseError],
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
