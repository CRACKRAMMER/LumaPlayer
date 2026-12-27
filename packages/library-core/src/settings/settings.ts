/**
 * Library settings: the values the rules in this package read.
 *
 * ## Why coercion rather than validation
 *
 * These values arrive from three places that are all untrusted in practice: a
 * hand-edited JSON file, a synced profile written by a *different version* of
 * Luma, and an IndexedDB record that a half-finished write left incomplete.
 * Refusing to load a corrupt settings record would leave the user with an app
 * that will not start and no way to fix it from inside the app.
 *
 * So every field is coerced into a usable range, and the list of repaired fields
 * is returned so the UI can say "the completion threshold was out of range and
 * has been reset" instead of silently changing behaviour. Unknown keys are *not*
 * dropped on write — see `LibraryRepository.writeSettings` — because a key
 * written by a newer version is data, and discarding it during a downgrade is
 * how settings get lost.
 *
 * Defaults live here, next to the fields, so there is one place to read to know
 * what a fresh install does.
 */

import { CACHE_CATEGORIES, type CacheCategory } from "../cache/accounting";
import { DEFAULT_HISTORY_POLICY, MAX_HISTORY_RETENTION, normaliseRetention } from "../history";
import {
  COMPLETION_THRESHOLD_MAX,
  COMPLETION_THRESHOLD_MIN,
  DEFAULT_COMPLETION_THRESHOLD,
  DEFAULT_NEAR_START_RATIO,
  DEFAULT_NEAR_START_SECONDS,
} from "../progress";

const MEBIBYTE = 1024 * 1024;

export interface LibrarySettings {
  /**
   * The privacy setting from § 三十五. Off means nothing new is recorded;
   * existing entries are kept until the user clears them.
   */
  readonly playbackHistoryEnabled: boolean;
  /** Upper bound on retained history entries. */
  readonly historyRetention: number;
  /** Fraction of a duration at which an item counts as finished (§ 三十四). */
  readonly completionThreshold: number;
  /** Absolute not-started window, in seconds. */
  readonly nearStartSeconds: number;
  /** Proportional not-started window, as a fraction of the duration. */
  readonly nearStartRatio: number;
  /** Total cache budget. Eviction is planned against this and per category. */
  readonly cacheMaxTotalBytes: number;
  /** Per-category budget; a category with no entry is bounded by the total only. */
  readonly cacheCategoryBudgets: Readonly<Partial<Record<CacheCategory, number>>>;
  /** Files probed at once during a scan. ffprobe is CPU- and IO-heavy. */
  readonly scanConcurrency: number;
  /** Background jobs running at once. */
  readonly jobConcurrency: number;
  /** Hard cap on attempts per job, retries included (§ 五十四). */
  readonly maxJobAttempts: number;
}

export const DEFAULT_LIBRARY_SETTINGS: LibrarySettings = {
  playbackHistoryEnabled: DEFAULT_HISTORY_POLICY.enabled,
  historyRetention: DEFAULT_HISTORY_POLICY.maxEntries,
  completionThreshold: DEFAULT_COMPLETION_THRESHOLD,
  nearStartSeconds: DEFAULT_NEAR_START_SECONDS,
  nearStartRatio: DEFAULT_NEAR_START_RATIO,
  cacheMaxTotalBytes: 10 * 1024 * MEBIBYTE,
  cacheCategoryBudgets: {
    thumbnail: 1024 * MEBIBYTE,
    "timeline-preview": 2048 * MEBIBYTE,
    waveform: 512 * MEBIBYTE,
    metadata: 64 * MEBIBYTE,
    "remux-output": 8192 * MEBIBYTE,
  },
  scanConcurrency: 2,
  jobConcurrency: 2,
  maxJobAttempts: 3,
};

/** Bounds the UI and the coercion both use, so the slider and the clamp agree. */
export const SETTINGS_LIMITS = {
  historyRetention: { min: 1, max: MAX_HISTORY_RETENTION },
  completionThreshold: { min: COMPLETION_THRESHOLD_MIN, max: COMPLETION_THRESHOLD_MAX },
  nearStartSeconds: { min: 0, max: 600 },
  nearStartRatio: { min: 0, max: 0.25 },
  /** 64 MiB floor: below this the cache cannot hold one thumbnail sheet. */
  cacheMaxTotalBytes: { min: 64 * MEBIBYTE, max: 2048 * 1024 * MEBIBYTE },
  scanConcurrency: { min: 1, max: 16 },
  jobConcurrency: { min: 1, max: 8 },
  maxJobAttempts: { min: 1, max: 5 },
} as const;

/** The raw bag a repository stores. Values are untrusted; keys are not dropped. */
export type SettingsRecord = Readonly<Record<string, unknown>>;

export type LibrarySettingsPatch = Readonly<Record<string, unknown>>;

export interface CoercedSettings {
  readonly settings: LibrarySettings;
  /** Field names that were unusable and were replaced with a default. */
  readonly repaired: readonly string[];
}

/** The stored keys, so an unknown key can be told apart from a known one. */
export const SETTINGS_KEYS: readonly (keyof LibrarySettings)[] = [
  "playbackHistoryEnabled",
  "historyRetention",
  "completionThreshold",
  "nearStartSeconds",
  "nearStartRatio",
  "cacheMaxTotalBytes",
  "cacheCategoryBudgets",
  "scanConcurrency",
  "jobConcurrency",
  "maxJobAttempts",
];

export function coerceLibrarySettings(record: SettingsRecord = {}): CoercedSettings {
  const repaired: string[] = [];
  const defaults = DEFAULT_LIBRARY_SETTINGS;

  // Names the field at most once, however many ways it was wrong: the UI shows
  // this list to the user, and "the completion threshold was reset" printed
  // twice for one field reads as a bug in the app.
  const report = (key: string): void => {
    if (!repaired.includes(key)) repaired.push(key);
  };

  const bool = (key: keyof LibrarySettings, fallback: boolean): boolean => {
    const value = record[key];
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    report(key);
    return fallback;
  };

  const number = (
    key: keyof LibrarySettings,
    fallback: number,
    range: { min: number; max: number },
  ): number => {
    const value = record[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      report(key);
      return fallback;
    }
    if (value < range.min || value > range.max) {
      // A value out of range is almost always a stale or hand-edited file
      // rather than a deliberate choice, so it is clamped and reported.
      report(key);
      return Math.min(range.max, Math.max(range.min, value));
    }
    return value;
  };

  // Retention is bounded twice, and the order matters: `normaliseRetention` owns
  // what a usable retention *is* (it is what bounds the log), and the settings
  // range is the bound the UI slider offers. Either one changing the stored
  // value is a repair, including a value of the wrong type — which used to fall
  // through to the default without being reported, so a hand-edited
  // `"historyRetention": "500"` silently became something else.
  const rawRetention = record["historyRetention"];
  let historyRetention = defaults.historyRetention;
  if (rawRetention !== undefined) {
    if (typeof rawRetention === "number" && Number.isFinite(rawRetention)) {
      const normalised = normaliseRetention(rawRetention);
      if (normalised !== rawRetention) report("historyRetention");
      historyRetention = clampReported(
        "historyRetention",
        normalised,
        SETTINGS_LIMITS.historyRetention,
        report,
      );
    } else {
      report("historyRetention");
    }
  }

  return {
    settings: {
      playbackHistoryEnabled: bool("playbackHistoryEnabled", defaults.playbackHistoryEnabled),
      historyRetention,
      completionThreshold: number(
        "completionThreshold",
        defaults.completionThreshold,
        SETTINGS_LIMITS.completionThreshold,
      ),
      nearStartSeconds: number(
        "nearStartSeconds",
        defaults.nearStartSeconds,
        SETTINGS_LIMITS.nearStartSeconds,
      ),
      nearStartRatio: number(
        "nearStartRatio",
        defaults.nearStartRatio,
        SETTINGS_LIMITS.nearStartRatio,
      ),
      cacheMaxTotalBytes: number(
        "cacheMaxTotalBytes",
        defaults.cacheMaxTotalBytes,
        SETTINGS_LIMITS.cacheMaxTotalBytes,
      ),
      cacheCategoryBudgets: coerceCategoryBudgets(record["cacheCategoryBudgets"], report),
      scanConcurrency: number(
        "scanConcurrency",
        defaults.scanConcurrency,
        SETTINGS_LIMITS.scanConcurrency,
      ),
      jobConcurrency: number(
        "jobConcurrency",
        defaults.jobConcurrency,
        SETTINGS_LIMITS.jobConcurrency,
      ),
      maxJobAttempts: number(
        "maxJobAttempts",
        defaults.maxJobAttempts,
        SETTINGS_LIMITS.maxJobAttempts,
      ),
    },
    repaired,
  };
}

/**
 * Category budgets come from a nested object, so an entry that is not a positive
 * number is dropped rather than replaced by a default: "no budget for this
 * category" is a valid state (bounded by the total), whereas inventing one would
 * silently cap a category the user never mentioned.
 */
function coerceCategoryBudgets(
  value: unknown,
  report: (key: string) => void,
): Readonly<Partial<Record<CacheCategory, number>>> {
  if (value === undefined) return DEFAULT_LIBRARY_SETTINGS.cacheCategoryBudgets;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    report("cacheCategoryBudgets");
    return DEFAULT_LIBRARY_SETTINGS.cacheCategoryBudgets;
  }

  const out: Partial<Record<CacheCategory, number>> = {};
  for (const category of CACHE_CATEGORIES) {
    const entry = (value as Record<string, unknown>)[category];
    if (entry === undefined) continue;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0) {
      report(`cacheCategoryBudgets.${category}`);
      continue;
    }
    out[category] = entry;
  }
  return out;
}

function clampReported(
  key: string,
  value: number,
  range: { min: number; max: number },
  report: (key: string) => void,
): number {
  if (value < range.min || value > range.max) {
    report(key);
    return Math.min(range.max, Math.max(range.min, value));
  }
  return value;
}

/**
 * Apply a patch over a stored record.
 *
 * Only the keys the caller mentions are touched; the rest of the raw record —
 * including keys this version does not know — is carried through, so writing one
 * setting cannot erase another that a newer build wrote.
 */
const FORBIDDEN_PATCH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function applySettingsPatch(
  record: SettingsRecord,
  patch: LibrarySettingsPatch,
): SettingsRecord {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (FORBIDDEN_PATCH_KEYS.has(key)) continue;
    next[key] = value;
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || FORBIDDEN_PATCH_KEYS.has(key)) continue;
    next[key] = value;
  }
  return next;
}
