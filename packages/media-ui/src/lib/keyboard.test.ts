import { describe, expect, it } from "vitest";

import {
  SEEK_STEP_LARGE_SECONDS,
  SEEK_STEP_SECONDS,
  VOLUME_STEP,
  allowsKeyRepeat,
  isTextEntry,
  ownsKeyHandling,
  resolvePlayerCommand,
  type PlayerKeyInput,
} from "./keyboard";

/** A key press aimed at nothing in particular. */
const input = (key: string, overrides: Partial<PlayerKeyInput> = {}): PlayerKeyInput => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  textEntry: false,
  ownsKeys: false,
  ...overrides,
});

describe("resolvePlayerCommand", () => {
  it("plays and pauses on Space and on K", () => {
    // The brief's table. Both cases of K, because a shortcut that only works
    // with caps lock off is a shortcut that half works.
    expect(resolvePlayerCommand(input(" "))).toEqual({ kind: "toggle-play" });
    expect(resolvePlayerCommand(input("k"))).toEqual({ kind: "toggle-play" });
    expect(resolvePlayerCommand(input("K"))).toEqual({ kind: "toggle-play" });
  });

  it("seeks by the small step on the arrow keys", () => {
    expect(resolvePlayerCommand(input("ArrowLeft"))).toEqual({
      kind: "seek-by",
      seconds: -SEEK_STEP_SECONDS,
    });
    expect(resolvePlayerCommand(input("ArrowRight"))).toEqual({
      kind: "seek-by",
      seconds: SEEK_STEP_SECONDS,
    });
  });

  it("seeks by the large step with Shift held", () => {
    expect(resolvePlayerCommand(input("ArrowLeft", { shiftKey: true }))).toEqual({
      kind: "seek-by",
      seconds: -SEEK_STEP_LARGE_SECONDS,
    });
    expect(resolvePlayerCommand(input("ArrowRight", { shiftKey: true }))).toEqual({
      kind: "seek-by",
      seconds: SEEK_STEP_LARGE_SECONDS,
    });
  });

  it("changes the volume on the up and down arrows", () => {
    expect(resolvePlayerCommand(input("ArrowUp"))).toEqual({
      kind: "volume-by",
      delta: VOLUME_STEP,
    });
    expect(resolvePlayerCommand(input("ArrowDown"))).toEqual({
      kind: "volume-by",
      delta: -VOLUME_STEP,
    });
  });

  it("mutes on M, toggles page fullscreen on W, and goes fullscreen on F", () => {
    expect(resolvePlayerCommand(input("m"))).toEqual({ kind: "toggle-mute" });
    expect(resolvePlayerCommand(input("M"))).toEqual({ kind: "toggle-mute" });
    expect(resolvePlayerCommand(input("w"))).toEqual({ kind: "toggle-page-fullscreen" });
    expect(resolvePlayerCommand(input("W"))).toEqual({ kind: "toggle-page-fullscreen" });
    expect(resolvePlayerCommand(input("f"))).toEqual({ kind: "toggle-fullscreen" });
    expect(resolvePlayerCommand(input("F"))).toEqual({ kind: "toggle-fullscreen" });
  });

  it("steps frames on the full stop and the comma", () => {
    expect(resolvePlayerCommand(input("."))).toEqual({ kind: "step-frames", frames: 1 });
    expect(resolvePlayerCommand(input(","))).toEqual({ kind: "step-frames", frames: -1 });
  });

  it("has no opinion about anything else", () => {
    // `undefined` rather than a `"none"` command: one of the two has to call
    // `preventDefault` and the other must not, and collapsing them makes that
    // decision a coin toss at the call site.
    for (const key of ["a", "Enter", "Escape", "Tab", "0", "PageUp", "Home", "p", "ArrowLeftt"]) {
      expect(resolvePlayerCommand(input(key))).toBeUndefined();
    }
  });

  it("declines when a modifier is held", () => {
    // The app's own chords. A player that ate Ctrl+O would make its host's
    // shortcuts unreachable, and the host could not tell that it happened.
    expect(resolvePlayerCommand(input(" ", { ctrlKey: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input(" ", { metaKey: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input(" ", { altKey: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input("k", { ctrlKey: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input("ArrowRight", { metaKey: true }))).toBeUndefined();
  });

  it("declines while the key is aimed at a text field", () => {
    expect(resolvePlayerCommand(input(" ", { textEntry: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input("f", { textEntry: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input("ArrowUp", { textEntry: true }))).toBeUndefined();
  });

  it("declines while a focused control handles keys itself", () => {
    // A focused button's Space is a click and a focused slider's arrows move the
    // slider. Both events still reach the player's document listener, so the
    // refusal has to be explicit.
    expect(resolvePlayerCommand(input(" ", { ownsKeys: true }))).toBeUndefined();
    expect(resolvePlayerCommand(input("ArrowRight", { ownsKeys: true }))).toBeUndefined();
  });

  it("checks the modifiers before the key, so nothing is claimed by accident", () => {
    // Order matters for the one key that is both: Shift+ArrowRight is a large
    // step, Ctrl+Shift+ArrowRight is the app's.
    expect(resolvePlayerCommand(input("ArrowRight", { shiftKey: true, ctrlKey: true }))).toBeUndefined();
  });
});

describe("allowsKeyRepeat", () => {
  it("repeats for seeking and for volume", () => {
    expect(allowsKeyRepeat({ kind: "seek-by", seconds: 5 })).toBe(true);
    expect(allowsKeyRepeat({ kind: "volume-by", delta: 0.05 })).toBe(true);
  });

  it("does not repeat for anything that toggles", () => {
    // A held Space that toggles playback at the OS's repeat rate ends in
    // whichever state the parity of that rate produced.
    expect(allowsKeyRepeat({ kind: "toggle-play" })).toBe(false);
    expect(allowsKeyRepeat({ kind: "toggle-mute" })).toBe(false);
    expect(allowsKeyRepeat({ kind: "toggle-page-fullscreen" })).toBe(false);
    expect(allowsKeyRepeat({ kind: "toggle-fullscreen" })).toBe(false);
    expect(allowsKeyRepeat({ kind: "step-frames", frames: 1 })).toBe(false);
  });
});

describe("isTextEntry", () => {
  it("recognises the fields a key press would be a character in", () => {
    expect(isTextEntry(document.createElement("textarea"))).toBe(true);
    expect(isTextEntry(document.createElement("input"))).toBe(true);
    for (const type of ["text", "search", "email", "password", "number", "url"]) {
      const field = document.createElement("input");
      field.type = type;
      expect(isTextEntry(field)).toBe(true);
    }
  });

  it("does not treat a non-text input as text entry", () => {
    // A player that refused to respond because a checkbox had focus would look
    // dead — and the checkbox is exactly what a Space press is trying to toggle.
    for (const type of ["range", "checkbox", "radio", "button"]) {
      const field = document.createElement("input");
      field.type = type;
      expect(isTextEntry(field)).toBe(false);
    }
  });

  it("recognises a contenteditable region", () => {
    const region = document.createElement("div");
    region.setAttribute("contenteditable", "true");
    // jsdom implements neither `contentEditable` nor `isContentEditable`, so the
    // browser's answer is stubbed here rather than derived. The attribute above
    // is the intent; this is the fact jsdom does not produce from it. Noted in
    // the package report as something jsdom cannot exercise.
    Object.defineProperty(region, "isContentEditable", { value: true, configurable: true });
    expect(isTextEntry(region)).toBe(true);
  });

  it("is false for everything else, including nothing", () => {
    expect(isTextEntry(null)).toBe(false);
    expect(isTextEntry(document.createElement("div"))).toBe(false);
    expect(isTextEntry(document.createElement("button"))).toBe(false);
  });
});

describe("ownsKeyHandling", () => {
  it("recognises the elements that act on keys natively", () => {
    for (const tag of ["button", "a", "select", "input", "textarea"]) {
      expect(ownsKeyHandling(document.createElement(tag))).toBe(true);
    }
  });

  it("recognises a custom control by the role that claims its keys", () => {
    // Radix's slider thumb is a `<span>` whose role is the only thing saying it
    // handles arrows — and it is the reason one ArrowRight does not raise the
    // volume twice.
    for (const role of ["slider", "menuitem", "tab", "option", "switch", "textbox"]) {
      const element = document.createElement("span");
      element.setAttribute("role", role);
      expect(ownsKeyHandling(element)).toBe(true);
    }
  });

  it("is false for a plain element and for nothing", () => {
    expect(ownsKeyHandling(null)).toBe(false);
    expect(ownsKeyHandling(document.createElement("div"))).toBe(false);
    const labelled = document.createElement("div");
    labelled.setAttribute("role", "presentation");
    expect(ownsKeyHandling(labelled)).toBe(false);
  });
});
