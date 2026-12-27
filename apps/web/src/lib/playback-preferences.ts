import type { HistorySourceRef, LibraryItemSort } from "@luma/library-core";
import {
  fileHandleSource,
  filePathSource,
  isAllowedMediaUrl,
  urlSource,
  type MediaSource,
} from "@luma/media-core";
import type { DualSubtitleSettings, SubtitleLayerSettings } from "@luma/media-ui";
import type { RepeatMode } from "@luma/player-core";

export const PLAYBACK_PREFS_KEY = "luma.playback.prefs.v1";
export const PLAYBACK_SESSION_KEY = "luma.playback.session.v1";
export const SUBTITLE_PREFS_KEY = "luma.subtitles.prefs.v1";
export const LIBRARY_PREFS_KEY = "luma.library.prefs.v1";

const MAX_PERSISTED_QUEUE_ENTRIES = 50;

export interface PlaybackPreferences {
  readonly volume: number;
  readonly muted: boolean;
  readonly rate: number;
  readonly repeat: RepeatMode;
  readonly shuffle: boolean;
}

export interface PersistedSessionEntry {
  readonly ref: HistorySourceRef;
  readonly title: string;
  readonly kind: "video" | "audio" | "image";
}

export interface PersistedPlaybackSession {
  readonly entries: readonly PersistedSessionEntry[];
  readonly currentIndex: number;
  readonly updatedAt: number;
}

export interface LibraryViewPreferences {
  readonly viewMode: "grid" | "list";
  readonly sort: LibraryItemSort;
}

function readJson(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage quota exceeded or blocked in private browsing.
  }
}

function removeKey(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Ignore storage access errors.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRepeatMode(value: unknown): value is RepeatMode {
  return value === "off" || value === "all" || value === "one";
}

export function loadPlaybackPreferences(): Partial<PlaybackPreferences> | undefined {
  const raw = readJson(PLAYBACK_PREFS_KEY);
  if (!isRecord(raw)) return undefined;
  const result: {
    volume?: number;
    muted?: boolean;
    rate?: number;
    repeat?: RepeatMode;
    shuffle?: boolean;
  } = {};

  if (typeof raw["volume"] === "number" && Number.isFinite(raw["volume"])) {
    result.volume = Math.max(0, Math.min(1, raw["volume"]));
  }
  if (typeof raw["muted"] === "boolean") {
    result.muted = raw["muted"];
  }
  if (typeof raw["rate"] === "number" && Number.isFinite(raw["rate"])) {
    result.rate = Math.max(0.25, Math.min(4, raw["rate"]));
  }
  if (isRepeatMode(raw["repeat"])) {
    result.repeat = raw["repeat"];
  }
  if (typeof raw["shuffle"] === "boolean") {
    result.shuffle = raw["shuffle"];
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function savePlaybackPreferences(prefs: PlaybackPreferences): void {
  writeJson(PLAYBACK_PREFS_KEY, {
    volume: Math.max(0, Math.min(1, prefs.volume)),
    muted: prefs.muted,
    rate: Math.max(0.25, Math.min(4, prefs.rate)),
    repeat: prefs.repeat,
    shuffle: prefs.shuffle,
  });
}

// Play links with arbitrary query strings in memory. Persist only the small
// set of public media selectors, so CDN credentials never enter auto-history.
const MEDIA_SELECTORS = new Set(["id", "v", "format", "quality", "start", "end", "t", "lang"]);

function canRememberUrl(value: string): boolean {
  if (!isAllowedMediaUrl(value)) return false;
  try {
    const url = new URL(value, "https://luma.invalid/");
    if (url.hash !== "" || url.username || url.password) return false;
    return [...url.searchParams.keys()].every((key) => MEDIA_SELECTORS.has(key.toLowerCase()));
  } catch {
    return false;
  }
}

export function sourceRefFromMediaSource(source: MediaSource): HistorySourceRef | undefined {
  if (source.kind === "file") {
    if (source.path.trim() === "") return undefined;
    return {
      kind: "file",
      location: source.path,
      ...(source.mimeType === undefined ? {} : { mimeType: source.mimeType }),
    };
  }
  if (source.kind === "url") {
    if (!canRememberUrl(source.url)) return undefined;
    return {
      kind: "url",
      location: source.url,
      ...(source.mimeType === undefined ? {} : { mimeType: source.mimeType }),
    };
  }
  if (source.kind === "handle" && source.id.startsWith("handle:")) {
    return {
      kind: "handle",
      location: source.id,
      ...(source.mimeType === undefined ? {} : { mimeType: source.mimeType }),
    };
  }
  return undefined;
}

export function mediaSourceFromRef(
  ref: HistorySourceRef,
  options: { readonly title?: string; readonly origin?: MediaSource["origin"] } = {},
): MediaSource | undefined {
  const origin = options.origin ?? "library";
  if (ref.kind === "file") {
    if (ref.location.trim() === "") return undefined;
    return filePathSource(ref.location, {
      origin,
      ...(options.title ? { displayName: options.title } : {}),
      ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
    });
  }
  if (ref.kind === "url") {
    if (!canRememberUrl(ref.location)) return undefined;
    return urlSource(ref.location, {
      origin: "url",
      ...(options.title ? { displayName: options.title } : {}),
      ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
    });
  }
  if (ref.kind === "handle") {
    if (!ref.location.startsWith("handle:")) return undefined;
    const name = options.title || "Media";
    return fileHandleSource(
      {
        kind: "file",
        name,
        getFile: () => Promise.reject(new Error("Persisted file handle must be resolved via platform")),
      },
      {
        id: ref.location,
        origin: "picker",
        ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
      },
    );
  }
  return undefined;
}

function parseSourceRef(raw: unknown): HistorySourceRef | undefined {
  if (!isRecord(raw) || typeof raw["location"] !== "string" || raw["location"].trim() === "") {
    return undefined;
  }
  const location = raw["location"];
  const mimeType = typeof raw["mimeType"] === "string" ? raw["mimeType"] : undefined;
  if (raw["kind"] === "file") {
    return { kind: "file", location, ...(mimeType === undefined ? {} : { mimeType }) };
  }
  if (raw["kind"] === "url" && canRememberUrl(location)) {
    return { kind: "url", location, ...(mimeType === undefined ? {} : { mimeType }) };
  }
  if (raw["kind"] === "handle" && location.startsWith("handle:")) {
    return { kind: "handle", location, ...(mimeType === undefined ? {} : { mimeType }) };
  }
  return undefined;
}

export function loadPersistedPlaybackSession(): PersistedPlaybackSession | undefined {
  const raw = readJson(PLAYBACK_SESSION_KEY);
  if (!isRecord(raw) || !Array.isArray(raw["entries"])) return undefined;

  const rawIndex =
    typeof raw["currentIndex"] === "number" && Number.isInteger(raw["currentIndex"])
      ? raw["currentIndex"]
      : 0;
  const active = Math.max(0, Math.min(raw["entries"].length - 1, rawIndex));
  let currentIndex: number | undefined;
  const entries: PersistedSessionEntry[] = [];
  for (const [index, item] of raw["entries"].entries()) {
    if (!isRecord(item)) continue;
    const ref = parseSourceRef(item["ref"]);
    if (ref === undefined) continue;
    const title = typeof item["title"] === "string" ? item["title"] : "";
    const kind =
      item["kind"] === "audio" ? "audio" : item["kind"] === "image" ? "image" : "video";
    if (index === active) currentIndex = entries.length;
    entries.push({ ref, title, kind });
    if (entries.length >= MAX_PERSISTED_QUEUE_ENTRIES) break;
  }

  if (currentIndex === undefined) return undefined;
  const updatedAt = typeof raw["updatedAt"] === "number" ? raw["updatedAt"] : 0;

  return { entries, currentIndex, updatedAt };
}

export function savePersistedPlaybackSession(session: PersistedPlaybackSession | undefined): void {
  if (session === undefined || session.entries.length === 0) {
    removeKey(PLAYBACK_SESSION_KEY);
    return;
  }
  const active = Math.max(0, Math.min(session.entries.length - 1, session.currentIndex));
  const current = session.entries[active];
  const safe = session.entries.filter((entry) => parseSourceRef(entry.ref) !== undefined);
  if (!current || !safe.includes(current)) {
    removeKey(PLAYBACK_SESSION_KEY);
    return;
  }
  const index = safe.indexOf(current);
  // Keep the actual playing entry, including when it is beyond the first 50.
  const offset = Math.max(0, index - MAX_PERSISTED_QUEUE_ENTRIES + 1);
  const bounded = safe.slice(offset, offset + MAX_PERSISTED_QUEUE_ENTRIES);
  const currentIndex = index - offset;
  writeJson(PLAYBACK_SESSION_KEY, {
    entries: bounded,
    currentIndex,
    updatedAt: session.updatedAt,
  });
}

function sanitizeSubtitleLayer(
  raw: unknown,
  fallback: SubtitleLayerSettings,
): SubtitleLayerSettings {
  if (!isRecord(raw)) return fallback;
  const next: Record<string, unknown> = {
    ...fallback,
    // Never restore transient per-track timing offset or forced enabled flags.
    enabled: fallback.enabled,
    delayMs: 0,
  };
  if (typeof raw["fontSize"] === "number" && Number.isFinite(raw["fontSize"])) {
    next["fontSize"] = Math.max(1, Math.min(18, raw["fontSize"]));
  }
  if (typeof raw["color"] === "string" && raw["color"].trim() !== "") {
    next["color"] = raw["color"];
  }
  if (typeof raw["backgroundOpacity"] === "number" && Number.isFinite(raw["backgroundOpacity"])) {
    next["backgroundOpacity"] = Math.max(0, Math.min(1, raw["backgroundOpacity"]));
  }
  if (typeof raw["preset"] === "string") {
    next["preset"] = raw["preset"];
  }
  if (isRecord(raw["position"])) {
    const pos = raw["position"];
    const alignment = typeof pos["alignment"] === "string" ? pos["alignment"] : undefined;
    const verticalOffset =
      typeof pos["verticalOffset"] === "number" && Number.isFinite(pos["verticalOffset"])
        ? Math.max(0, Math.min(50, pos["verticalOffset"]))
        : undefined;
    if (alignment !== undefined || verticalOffset !== undefined) {
      next["position"] = {
        ...fallback.position,
        ...(alignment === undefined ? {} : { alignment }),
        ...(verticalOffset === undefined ? {} : { verticalOffset }),
      };
    }
  }
  return next as unknown as SubtitleLayerSettings;
}

export function loadSubtitleVisualPreferences(
  defaults: DualSubtitleSettings,
): DualSubtitleSettings {
  const raw = readJson(SUBTITLE_PREFS_KEY);
  if (!isRecord(raw)) return defaults;
  return {
    primary: sanitizeSubtitleLayer(raw["primary"], defaults.primary),
    secondary: sanitizeSubtitleLayer(raw["secondary"], defaults.secondary),
  };
}

export function saveSubtitleVisualPreferences(settings: DualSubtitleSettings): void {
  const stripTransient = (layer: SubtitleLayerSettings) => {
    const { enabled: _e, delayMs: _d, ...rest } = layer;
    return rest;
  };
  writeJson(SUBTITLE_PREFS_KEY, {
    primary: stripTransient(settings.primary),
    secondary: stripTransient(settings.secondary),
  });
}

const VALID_SORTS = new Set<LibraryItemSort>([
  "title-asc",
  "title-desc",
  "added-desc",
  "updated-desc",
  "duration-desc",
]);

export function loadLibraryViewPreferences(): Partial<LibraryViewPreferences> | undefined {
  const raw = readJson(LIBRARY_PREFS_KEY);
  if (!isRecord(raw)) return undefined;
  const viewMode =
    raw["viewMode"] === "grid" || raw["viewMode"] === "list" ? raw["viewMode"] : undefined;
  const sort =
    typeof raw["sort"] === "string" && VALID_SORTS.has(raw["sort"] as LibraryItemSort)
      ? (raw["sort"] as LibraryItemSort)
      : undefined;
  if (viewMode === undefined && sort === undefined) return undefined;
  return {
    ...(viewMode === undefined ? {} : { viewMode }),
    ...(sort === undefined ? {} : { sort }),
  };
}

export function saveLibraryViewPreferences(prefs: LibraryViewPreferences): void {
  writeJson(LIBRARY_PREFS_KEY, prefs);
}

export function clearPersistedClientState(): void {
  removeKey(PLAYBACK_SESSION_KEY);
  removeKey(PLAYBACK_PREFS_KEY);
  removeKey(SUBTITLE_PREFS_KEY);
  removeKey(LIBRARY_PREFS_KEY);
}
