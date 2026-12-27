/**
 * Client-local workspace UI & desktop playback preferences stored in `localStorage`.
 */

export const DESKTOP_AUTO_CONVERT_KEY = "luma.desktop.autoConvert";
export const DESKTOP_ENGINE_KEY = "luma.desktop.engine";
export const DESKTOP_HWDEC_KEY = "luma.desktop.hwdec";
export const PLAYER_SPLIT_RATIO_KEY = "luma.player.splitRatio";
export const DEFAULT_PLAYER_SPLIT_RATIO = 72;
export const MIN_PLAYER_SPLIT_RATIO = 50;
export const MAX_PLAYER_SPLIT_RATIO = 85;

export type DesktopEnginePreference = "mpv" | "webview";

export function readDesktopEnginePreference(): DesktopEnginePreference {
  try {
    return localStorage.getItem(DESKTOP_ENGINE_KEY) === "webview" ? "webview" : "mpv";
  } catch {
    return "mpv";
  }
}

export function writeDesktopEnginePreference(engine: DesktopEnginePreference): void {
  try {
    localStorage.setItem(DESKTOP_ENGINE_KEY, engine);
  } catch {
    // Storage disabled or quota exceeded.
  }
}

export function readHwdecPreference(): boolean {
  try {
    const raw = localStorage.getItem(DESKTOP_HWDEC_KEY);
    return raw === null ? true : raw !== "false";
  } catch {
    return true;
  }
}

export function writeHwdecPreference(enabled: boolean): void {
  try {
    localStorage.setItem(DESKTOP_HWDEC_KEY, String(enabled));
  } catch {
    // Storage disabled or quota exceeded.
  }
}

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PLAYER_SPLIT_RATIO;
  return Math.round(Math.min(MAX_PLAYER_SPLIT_RATIO, Math.max(MIN_PLAYER_SPLIT_RATIO, value)));
}

export function readSplitRatio(): number {
  try {
    const raw = localStorage.getItem(PLAYER_SPLIT_RATIO_KEY);
    if (raw === null) return DEFAULT_PLAYER_SPLIT_RATIO;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_PLAYER_SPLIT_RATIO || parsed > MAX_PLAYER_SPLIT_RATIO) {
      return DEFAULT_PLAYER_SPLIT_RATIO;
    }
    return clampSplitRatio(parsed);
  } catch {
    return DEFAULT_PLAYER_SPLIT_RATIO;
  }
}

export function writeSplitRatio(ratio: number): void {
  try {
    localStorage.setItem(PLAYER_SPLIT_RATIO_KEY, String(clampSplitRatio(ratio)));
  } catch {
    // Storage disabled or quota exceeded.
  }
}

export function readAutoConvertPreference(): boolean {
  try {
    return localStorage.getItem(DESKTOP_AUTO_CONVERT_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeAutoConvertPreference(enabled: boolean): void {
  try {
    localStorage.setItem(DESKTOP_AUTO_CONVERT_KEY, String(enabled));
  } catch {
    // Storage disabled or quota exceeded.
  }
}
