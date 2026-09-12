/**
 * Settings coercion. The point of the module is that it never refuses to load,
 * so the tests are about what a *broken* record becomes and whether the user is
 * told — not about rejecting anything.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIBRARY_SETTINGS,
  SETTINGS_KEYS,
  SETTINGS_LIMITS,
  applySettingsPatch,
  coerceLibrarySettings,
} from "./settings";
import { DEFAULT_HISTORY_POLICY, MAX_HISTORY_RETENTION } from "../history";
import { DEFAULT_COMPLETION_THRESHOLD } from "../progress";

describe("coerceLibrarySettings", () => {
  it("returns the defaults for an empty record, and reports nothing", () => {
    // A fresh install must not read as "your settings were repaired".
    const { settings, repaired } = coerceLibrarySettings({});
    expect(settings).toEqual(DEFAULT_LIBRARY_SETTINGS);
    expect(repaired).toEqual([]);
  });

  it("accepts a complete, valid record unchanged", () => {
    const stored = {
      playbackHistoryEnabled: false,
      historyRetention: 250,
      completionThreshold: 0.9,
      nearStartSeconds: 30,
      nearStartRatio: 0.01,
      cacheMaxTotalBytes: 1024 * 1024 * 1024,
      cacheCategoryBudgets: { thumbnail: 1024, waveform: 0 },
      scanConcurrency: 4,
      jobConcurrency: 1,
      maxJobAttempts: 2,
    };
    const { settings, repaired } = coerceLibrarySettings(stored);

    expect(repaired).toEqual([]);
    expect(settings).toEqual(stored);
  });

  it("replaces a value of the wrong type and names it", () => {
    // These come from a hand-edited JSON file and a half-written record.
    const { settings, repaired } = coerceLibrarySettings({
      playbackHistoryEnabled: "true",
      completionThreshold: "0.95",
      scanConcurrency: null,
      cacheMaxTotalBytes: Number.NaN,
    });

    expect(settings.playbackHistoryEnabled).toBe(DEFAULT_LIBRARY_SETTINGS.playbackHistoryEnabled);
    expect(settings.completionThreshold).toBe(DEFAULT_COMPLETION_THRESHOLD);
    expect(settings.scanConcurrency).toBe(DEFAULT_LIBRARY_SETTINGS.scanConcurrency);
    expect(settings.cacheMaxTotalBytes).toBe(DEFAULT_LIBRARY_SETTINGS.cacheMaxTotalBytes);
    expect([...repaired].sort()).toEqual([
      "cacheMaxTotalBytes",
      "completionThreshold",
      "playbackHistoryEnabled",
      "scanConcurrency",
    ]);
  });

  it("clamps an out-of-range number instead of discarding it", () => {
    // A stale file from an older build usually holds a value that was valid
    // then; clamping keeps the user's intent where replacing it would not.
    const { settings, repaired } = coerceLibrarySettings({
      completionThreshold: 4,
      nearStartSeconds: -30,
      jobConcurrency: 99,
      maxJobAttempts: 0,
    });

    expect(settings.completionThreshold).toBe(SETTINGS_LIMITS.completionThreshold.max);
    expect(settings.nearStartSeconds).toBe(0);
    expect(settings.jobConcurrency).toBe(SETTINGS_LIMITS.jobConcurrency.max);
    expect(settings.maxJobAttempts).toBe(1);
    expect(repaired.length).toBe(4);
  });

  it("never lets a field make the app unusable, whatever the input", () => {
    // The invariant behind the whole module: a record that cannot be read is an
    // app that will not start, and there is no way to fix that from inside it.
    const junk = {
      playbackHistoryEnabled: {},
      historyRetention: [],
      completionThreshold: -1e9,
      nearStartSeconds: Number.POSITIVE_INFINITY,
      nearStartRatio: "0.5",
      cacheMaxTotalBytes: -1,
      cacheCategoryBudgets: "none",
      scanConcurrency: Number.NaN,
      jobConcurrency: -0.5,
      maxJobAttempts: Number.MAX_SAFE_INTEGER,
    };
    const { settings } = coerceLibrarySettings(junk);

    for (const key of SETTINGS_KEYS) {
      expect(settings[key]).toBeDefined();
    }
    expect(settings.completionThreshold).toBeGreaterThanOrEqual(
      SETTINGS_LIMITS.completionThreshold.min,
    );
    expect(settings.scanConcurrency).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(settings.cacheMaxTotalBytes)).toBe(true);
  });

  it("reports a retention that had to be coerced, including one of the wrong type", () => {
    // Retention is bounded twice — by the history module, which owns what a
    // usable retention is, and by the settings range — and either one changing
    // the stored value is a repair the user can see.
    expect(coerceLibrarySettings({ historyRetention: 250 }).settings.historyRetention).toBe(250);
    expect(coerceLibrarySettings({ historyRetention: 250 }).repaired).toEqual([]);

    const absurd = coerceLibrarySettings({ historyRetention: 1e12 });
    expect(absurd.settings.historyRetention).toBe(MAX_HISTORY_RETENTION);
    expect(absurd.repaired).toContain("historyRetention");

    const unusable = coerceLibrarySettings({ historyRetention: 0 });
    expect(unusable.settings.historyRetention).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(unusable.repaired).toContain("historyRetention");

    const wrongType = coerceLibrarySettings({ historyRetention: "500" });
    expect(wrongType.settings.historyRetention).toBe(DEFAULT_HISTORY_POLICY.maxEntries);
    expect(wrongType.repaired).toContain("historyRetention");
  });

  it("names a repaired field once, however many ways it was wrong", () => {
    const { repaired } = coerceLibrarySettings({ historyRetention: "many" });
    expect(new Set(repaired).size).toBe(repaired.length);
  });

  it("drops a broken category budget rather than inventing one", () => {
    // "No budget for this category" is a valid state — the total still bounds
    // it — whereas inventing a budget silently caps something the user never
    // mentioned.
    const { settings, repaired } = coerceLibrarySettings({
      cacheCategoryBudgets: { thumbnail: 1024, waveform: -1, metadata: "small" },
    });

    expect(settings.cacheCategoryBudgets).toEqual({ thumbnail: 1024 });
    expect(repaired).toContain("cacheCategoryBudgets.waveform");
    expect(repaired).toContain("cacheCategoryBudgets.metadata");
  });

  it("keeps a zero category budget, which means 'cache none of these'", () => {
    const { settings, repaired } = coerceLibrarySettings({ cacheCategoryBudgets: { waveform: 0 } });
    expect(settings.cacheCategoryBudgets.waveform).toBe(0);
    expect(repaired).toEqual([]);
  });

  it("falls back to the default budgets when the whole object is unusable", () => {
    expect(
      coerceLibrarySettings({ cacheCategoryBudgets: [] }).settings.cacheCategoryBudgets,
    ).toEqual(DEFAULT_LIBRARY_SETTINGS.cacheCategoryBudgets);
    expect(coerceLibrarySettings({ cacheCategoryBudgets: null }).repaired).toContain(
      "cacheCategoryBudgets",
    );
  });

  it("ignores keys this version does not know", () => {
    // Downgrade tolerance is the repository's job on write; here it just must
    // not blow up or leak an unknown key into the typed settings.
    const { settings, repaired } = coerceLibrarySettings({
      futureThing: 1,
      completionThreshold: 0.9,
    });
    expect("futureThing" in settings).toBe(false);
    expect(repaired).toEqual([]);
  });
});

describe("applySettingsPatch", () => {
  it("changes only what the patch mentions", () => {
    const stored = { playbackHistoryEnabled: true, completionThreshold: 0.9, futureThing: 1 };
    const next = applySettingsPatch(stored, { completionThreshold: 0.8 });

    expect(next).toEqual({
      playbackHistoryEnabled: true,
      completionThreshold: 0.8,
      futureThing: 1,
    });
  });

  it("carries an unknown key through, so a downgrade cannot erase it", () => {
    // The bug: a newer build writes a key this one does not know; the user
    // changes one setting; the key is gone, and the newer build reads a default.
    const next = applySettingsPatch(
      { futureThing: { nested: true }, completionThreshold: 0.9 },
      { completionThreshold: 0.8 },
    );
    expect(next["futureThing"]).toEqual({ nested: true });
  });

  it("does not mutate the record it was given", () => {
    const stored = { completionThreshold: 0.9 };
    applySettingsPatch(stored, { completionThreshold: 0.5 });
    expect(stored.completionThreshold).toBe(0.9);
  });

  it("cannot remove a key by passing undefined", () => {
    // A patch object built from a form has `undefined` for every absent field;
    // treating that as "delete" would wipe settings on an unrelated save.
    const stored = { playbackHistoryEnabled: false, completionThreshold: 0.9 };
    const next = applySettingsPatch(stored, {
      playbackHistoryEnabled: undefined,
      completionThreshold: 0.8,
    });

    expect(next).toEqual({ playbackHistoryEnabled: false, completionThreshold: 0.8 });
  });
});
