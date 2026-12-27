import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { formatHashRoute, parseHashRoute, useHashRoute } from "./use-hash-route";

describe("hash route helpers", () => {
  it("parses known screens and playlist detail ids", () => {
    expect(parseHashRoute("")).toEqual({ screen: "library" });
    expect(parseHashRoute("#/")).toEqual({ screen: "library" });
    expect(parseHashRoute("#/settings")).toEqual({ screen: "settings" });
    expect(parseHashRoute("#/continue")).toEqual({ screen: "continue" });
    expect(parseHashRoute("#/playlists/pl%201")).toEqual({
      screen: "playlists",
      playlistId: "pl 1",
    });
    expect(parseHashRoute("#/unknown-route")).toEqual({ screen: "library" });
    expect(parseHashRoute("#/playlists/%E0%A4%A")).toEqual({ screen: "playlists" });
  });

  it("formats hash routes canonically", () => {
    expect(formatHashRoute({ screen: "library" })).toBe("#/library");
    expect(formatHashRoute({ screen: "playlists" })).toBe("#/playlists");
    expect(formatHashRoute({ screen: "playlists", playlistId: "a/b" })).toBe("#/playlists/a%2Fb");
  });
});

describe("useHashRoute", () => {
  beforeEach(() => {
    window.location.hash = "";
  });

  afterEach(() => {
    window.location.hash = "";
  });

  it("updates location hash on navigate and reacts to hashchange", () => {
    const { result } = renderHook(() => useHashRoute());
    expect(result.current.route).toEqual({ screen: "library" });

    act(() => {
      result.current.navigate("settings");
    });
    expect(result.current.route).toEqual({ screen: "settings" });
    expect(window.location.hash).toBe("#/settings");

    act(() => {
      result.current.navigate("playlists", { playlistId: "mix-1", replace: true });
    });
    expect(result.current.route).toEqual({ screen: "playlists", playlistId: "mix-1" });
    expect(window.location.hash).toBe("#/playlists/mix-1");

    act(() => {
      window.location.hash = "#/history";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current.route).toEqual({ screen: "history" });
  });
});
