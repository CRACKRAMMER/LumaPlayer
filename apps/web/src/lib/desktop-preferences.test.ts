import { beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_PLAYER_SPLIT_RATIO,
  DESKTOP_AUTO_CONVERT_KEY,
  MAX_PLAYER_SPLIT_RATIO,
  MIN_PLAYER_SPLIT_RATIO,
  PLAYER_SPLIT_RATIO_KEY,
  clampSplitRatio,
  readAutoConvertPreference,
  readSplitRatio,
  writeAutoConvertPreference,
  writeSplitRatio,
} from "./desktop-preferences";

describe("desktop-preferences", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("clamps split ratios into [50, 85] and defaults to 72", () => {
    expect(readSplitRatio()).toBe(DEFAULT_PLAYER_SPLIT_RATIO);
    expect(clampSplitRatio(30)).toBe(MIN_PLAYER_SPLIT_RATIO);
    expect(clampSplitRatio(95)).toBe(MAX_PLAYER_SPLIT_RATIO);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_PLAYER_SPLIT_RATIO);

    writeSplitRatio(64.4);
    expect(localStorage.getItem(PLAYER_SPLIT_RATIO_KEY)).toBe("64");
    expect(readSplitRatio()).toBe(64);
  });

  it("reads and persists desktop auto-convert preference", () => {
    expect(readAutoConvertPreference()).toBe(false);
    writeAutoConvertPreference(true);
    expect(localStorage.getItem(DESKTOP_AUTO_CONVERT_KEY)).toBe("true");
    expect(readAutoConvertPreference()).toBe(true);
    writeAutoConvertPreference(false);
    expect(readAutoConvertPreference()).toBe(false);
  });
});
