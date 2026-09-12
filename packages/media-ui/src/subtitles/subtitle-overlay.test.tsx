/*
 * The subtitle overlay's tests, in the order the risks matter.
 *
 * 1. § 68 — subtitle content is untrusted input, and the renderer must never
 *    let it become markup. This group was checked by mutation: routing the text
 *    segment through `dangerouslySetInnerHTML` fails two of these tests — the
 *    one that hands `SubtitleText` a hostile segment directly, and the one that
 *    decodes character references — and leaves the others passing. Which ones
 *    fail is not arbitrary and the difference is documented where it matters,
 *    below the first test: the ones that go through `createCue` are testing the
 *    sanitizer and the renderer together, and a sanitizer that has already
 *    deleted the payload gives a hostile renderer nothing to inject.
 * 2. § 21 — two layers, independent in size, position and delay.
 * 3. The plumbing: a disabled layer, the container query contract, the memo
 *    boundary.
 *
 * What jsdom cannot check is stated where it applies rather than asserted
 * against a mock: there is no layout engine here, so nothing below claims the
 * two layers end up at different *pixels*.
 */

/// <reference types="@testing-library/jest-dom/vitest" />
/*
 * The triple-slash reference above is load-bearing and is not a stray import.
 *
 * `packages/media-ui/tsconfig.json` sets `"types": ["vitest/globals"]`, and a
 * `types` array *replaces* the default inclusion rather than adding to it — so
 * `@testing-library/jest-dom`'s augmentation of Vitest's `expect` is never
 * loaded, and every `toHaveAttribute` below is a type error while the test
 * passes at runtime. `@luma/ui`'s tsconfig carries
 * `"types": ["vitest/globals", "@testing-library/jest-dom/vitest"]` for exactly
 * this reason; this package's does not, and adding it there would be a one-line
 * fix in a config file the other half of this package is also building against.
 * The reference scopes the fix to the file that needs it.
 */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { createCue, DEFAULT_PRIMARY_STYLE } from "@luma/subtitles";

import {
  DEFAULT_SUBTITLE_LAYER_SETTINGS,
  setLayerAlignment,
  setLayerVerticalOffset,
} from "../lib/subtitle-layers";
import { sameSubtitleLayer, SubtitleOverlay } from "./subtitle-overlay";
import { SubtitleText } from "./subtitle-text";

import type { Cue, SubtitleDialect } from "@luma/subtitles";
import type { DualSubtitleSettings, SubtitleLayerSettings } from "../lib/subtitle-layers";

let nextIndex = 0;

function cue(start: number, end: number, rawText: string, dialect: SubtitleDialect = "srt"): Cue {
  return createCue({ start, end, rawText, index: nextIndex++, idPrefix: "test", dialect });
}

function settings(
  overrides: {
    readonly primary?: Partial<SubtitleLayerSettings>;
    readonly secondary?: Partial<SubtitleLayerSettings>;
  } = {},
): DualSubtitleSettings {
  return {
    primary: { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.primary, ...overrides.primary },
    secondary: { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary, ...overrides.secondary },
  };
}

function layerOf(container: HTMLElement, id: "primary" | "secondary"): HTMLElement {
  const layer = container.querySelector<HTMLElement>(`[data-slot="subtitle-layer"][data-layer="${id}"]`);
  if (!layer) throw new Error(`no ${id} subtitle layer was rendered`);
  return layer;
}

/** A custom property as the browser resolved it, off the inline style. */
function subtitleVar(element: HTMLElement, name: string): string {
  return element.style.getPropertyValue(`--luma-subtitle-${name}`).trim();
}

describe("subtitle content is untrusted", () => {
  it("renders a tag from a subtitle file as text, not as an element", () => {
    // The end-to-end claim, and the one a user's safety actually rests on:
    // whatever a file writes, the document the player builds from it contains
    // no element and no handler that the file chose. In a Tauri WebView that is
    // not a cosmetic property — the WebView's origin can reach the local
    // filesystem and the IPC bridge.
    //
    // What this test does *not* do is isolate the renderer, and the mutation
    // check is what showed me the difference. Routing the text segment through
    // `dangerouslySetInnerHTML` leaves this test passing: the sanitizer has
    // already deleted the `<img>` before the renderer is reached, so a hostile
    // renderer has nothing dangerous left to inject, and the assertions below
    // hold for a reason that has nothing to do with the renderer. Two tests in
    // this group do catch that mutation; this is not one of them. The test
    // directly after it catches it by handing the renderer a segment no
    // sanitizer would produce, and the character-reference test below catches
    // it because a decoded entity is literal text by the time it arrives.
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, "<b>bold</b><img src=x onerror=alert(1)>", "srt")] }}
        currentTime={2}
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    // The recognised tag is dropped and its text kept, so what reaches the
    // screen is the dialogue and only the dialogue.
    expect(container.textContent).toBe("bold");
  });

  it("keeps a hostile text segment as characters when the sanitizer is bypassed", () => {
    /*
     * The renderer's own half of § 68, isolated from the sanitizer.
     *
     * `SubtitleText` is handed a text segment directly, so nothing has run in
     * front of it to pre-clean the string: this is the state a sanitizer bug —
     * a missed entity, a tag the tokeniser does not know, a future format added
     * without a sanitising pass — would hand it. The value below is literal
     * characters, which is exactly the form `innerHTML` turns back into an
     * element with a live `onerror` handler attached.
     *
     * This is the test that fails under the mutation, and it fails for the
     * right reason rather than incidentally: the renderer is the only thing
     * between the string and the document.
     */
    const hostile = "<img src=x onerror=alert(1)>";
    const { container } = render(
      <SubtitleText segments={[{ type: "text", value: hostile }]} />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    // Not merely "no element was created" — the characters are all still
    // there. Dropping the text would satisfy the two assertions above and
    // would be a different bug: dialogue that vanishes when it contains a
    // less-than sign.
    expect(container.textContent).toBe(hostile);
  });

  it("keeps the characters of a decoded tag as characters", () => {
    // The other half of the same property, and the reason the sanitizer decodes
    // character references by hand rather than leaving them to the browser: a
    // file can write `&lt;script&gt;` and, if the renderer forwards that string
    // to `innerHTML`, the browser turns it *back* into a tag. Decoding at
    // sanitisation time and rendering the result through React means the
    // characters arrive as a text node and stay nine characters of dialogue.
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, "&lt;img src=x onerror=alert(1)&gt;", "vtt")] }}
        currentTime={2}
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("never lets a script element reach the document", () => {
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, "<script>alert(1)</script>after", "vtt")] }}
        currentTime={2}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    // The tag itself is dropped and the text between the tags survives, which
    // is the sanitizer's documented fail-closed behaviour: unrecognised markup
    // never becomes markup *or* blind text.
    expect(container.textContent).toContain("after");
  });

  it("never writes a URL or a declaration from a file into an element's style", () => {
    // A `face` that tries to escape the `font-family` declaration and add a
    // background image. Whatever the sanitizer decided about it, the renderer
    // is the last line: no inline style anywhere in the tree may contain a URL
    // or a second declaration.
    const payload =
      '<font color="#ff0000" face="Comic Sans; background-image:url(http://evil.example/steal)">hi</font>';
    const { container } = render(
      <SubtitleOverlay cues={{ primary: [cue(1, 4, payload, "srt")] }} currentTime={2} />,
    );

    for (const element of container.querySelectorAll<HTMLElement>("*")) {
      const style = element.getAttribute("style") ?? "";
      expect(style).not.toContain("url(");
      expect(style).not.toContain("evil.example");
    }
  });

  it("keeps a file's class and speaker names out of the class attribute", () => {
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, '<v Narrator><c.red>hello</c></v>', "vtt")] }}
        currentTime={2}
        announce
      />,
    );

    // The names are preserved as data — a stylesheet may address them — but the
    // `class` attribute is the app's own namespace, and a downloaded file must
    // not be able to write into it.
    expect(container.querySelector('[data-cue-voice="Narrator"]')).not.toBeNull();
    expect(container.querySelector('[data-cue-class="red"]')).not.toBeNull();
    for (const element of container.querySelectorAll<HTMLElement>("*")) {
      expect(element.className).not.toContain("red");
      expect(element.className).not.toContain("Narrator");
    }
  });
});

describe("dual subtitle layers", () => {
  it("renders two layers with independent styles", () => {
    const { container } = render(
      <SubtitleOverlay
        cues={{
          primary: [cue(1, 4, "hello", "plain")],
          secondary: [cue(1, 4, "bonjour", "plain")],
        }}
        settings={settings({
          secondary: { enabled: true, fontSize: 9, color: "#00ff00" },
        })}
        currentTime={2}
      />,
    );

    const primary = layerOf(container, "primary");
    const secondary = layerOf(container, "secondary");

    expect(subtitleVar(primary, "font-size")).toBe("4.5cqh");
    expect(subtitleVar(secondary, "font-size")).toBe("9cqh");
    expect(subtitleVar(secondary, "color")).toBe("#00ff00");
    expect(primary.textContent).toBe("hello");
    expect(secondary.textContent).toBe("bonjour");
  });

  it("does not move one layer when the other's size or colour changes", () => {
    const cues = {
      primary: [cue(1, 4, "hello", "plain")],
      secondary: [cue(1, 4, "bonjour", "plain")],
    };
    const before = render(
      <SubtitleOverlay cues={cues} settings={settings({ secondary: { enabled: true } })} currentTime={2} />,
    );
    const primaryBefore = layerOf(before.container, "primary");
    const baseline = {
      size: subtitleVar(primaryBefore, "font-size"),
      colour: subtitleVar(primaryBefore, "color"),
      offset: subtitleVar(primaryBefore, "vertical-offset"),
      align: subtitleVar(primaryBefore, "text-align"),
    };
    before.unmount();

    // Position lives in the style model's `position` group, so it is written
    // through the helpers rather than as loose top-level fields — which is
    // exactly the mistake this test made the first time it was run.
    const movedSecondary = setLayerVerticalOffset(
      setLayerAlignment(
        { ...DEFAULT_SUBTITLE_LAYER_SETTINGS.secondary, enabled: true, fontSize: 12, color: "#ff00ff" },
        "top-right",
      ),
      40,
    );
    const after = render(
      <SubtitleOverlay
        cues={cues}
        settings={{ primary: DEFAULT_SUBTITLE_LAYER_SETTINGS.primary, secondary: movedSecondary }}
        currentTime={2}
      />,
    );
    const primaryAfter = layerOf(after.container, "primary");

    expect(subtitleVar(primaryAfter, "font-size")).toBe(baseline.size);
    expect(subtitleVar(primaryAfter, "color")).toBe(baseline.colour);
    expect(subtitleVar(primaryAfter, "vertical-offset")).toBe(baseline.offset);
    expect(subtitleVar(primaryAfter, "text-align")).toBe(baseline.align);

    // And the two layers really did end up in different places, on the one axis
    // jsdom can speak about: which edge the offset is measured from.
    const secondaryAfter = layerOf(after.container, "secondary");
    expect(subtitleVar(secondaryAfter, "vertical-offset")).toBe("40%");
    expect(secondaryAfter.style.paddingBlockStart).not.toBe("");
    expect(primaryAfter.style.paddingBlockStart).toBe("");
    expect(primaryAfter.style.paddingBlockEnd).not.toBe("");
  });

  it("keeps each layer's delay independent", () => {
    const cues = {
      primary: [cue(1, 2, "first", "plain"), cue(2, 3, "second", "plain")],
      secondary: [cue(1, 2, "premier", "plain"), cue(2, 3, "deuxieme", "plain")],
    };
    // The secondary layer runs a second late, so at t=2 it is still showing the
    // line the primary has already replaced. A single shared delay — the
    // obvious shortcut — cannot express this.
    const { container } = render(
      <SubtitleOverlay
        cues={cues}
        settings={settings({ secondary: { enabled: true, delayMs: 1000 } })}
        currentTime={2}
      />,
    );

    expect(layerOf(container, "primary").textContent).toBe("second");
    expect(layerOf(container, "secondary").textContent).toBe("premier");
  });
});

describe("the layer contract", () => {
  it("renders nothing at all when both layers are off", () => {
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, "hello", "plain")] }}
        settings={settings({ primary: { enabled: false } })}
        currentTime={2}
      />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("does not render a layer while nothing is showing on it", () => {
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 2, "over", "plain")], secondary: [cue(9, 10, "later", "plain")] }}
        settings={settings({ secondary: { enabled: true } })}
        currentTime={5}
      />,
    );

    expect(container.querySelector('[data-layer="primary"]')).toBeNull();
    expect(container.querySelector('[data-layer="secondary"]')).toBeNull();
  });

  it("declares a size container, which is what makes cqh resolve", () => {
    const { container } = render(
      <SubtitleOverlay cues={{ primary: [cue(1, 4, "hello", "plain")] }} currentTime={2} />,
    );

    const root = container.querySelector<HTMLElement>('[data-slot="subtitle-overlay"]');
    expect(root?.className).toContain("[container-type:size]");
  });

  it("stays out of the accessibility tree unless it is the only source of text", () => {
    const cues = { primary: [cue(1, 4, "hello", "plain")] };
    const hidden = render(<SubtitleOverlay cues={cues} currentTime={2} />);
    expect(hidden.container.querySelector('[data-slot="subtitle-overlay"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    hidden.unmount();

    const announced = render(<SubtitleOverlay cues={cues} currentTime={2} announce />);
    expect(announced.container.querySelector('[data-slot="subtitle-overlay"]')).not.toHaveAttribute(
      "aria-hidden",
    );
    expect(announced.container.querySelector('[data-slot="subtitle-line"]')).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("drops a per-run font size rather than guessing a unit", () => {
    // `<font size>` is in the source format's own units and the segment carries
    // no resolution to convert it with. Rendering it as if it were pixels would
    // make text unreadable; the documented behaviour is to drop it, and this
    // test is what keeps that a decision rather than an accident.
    const { container } = render(
      <SubtitleOverlay
        cues={{ primary: [cue(1, 4, '<font size="72">big</font>', "srt")] }}
        currentTime={2}
      />,
    );

    const text = container.querySelector('[data-slot="subtitle-text"]');
    expect(text?.textContent).toBe("big");
    expect(text?.getAttribute("style") ?? "").not.toContain("font-size");
  });
});

describe("the memo boundary", () => {
  /*
   * jsdom has no way to count React renders, and asserting on a mocked render
   * counter would test the counter rather than the component. So the comparison
   * the memo is built on is exported and tested as a table, which is the same
   * thing `@luma/ui` does with its layout arithmetic: the behaviour that
   * matters is "two states that paint the same thing compare equal", and that
   * is a pure function.
   */
  // The style is a real one rather than an empty object cast into place: the
  // point of the comparison is that two layers differing only in how they are
  // *built* compare equal, and a stub would make that true for the wrong reason.
  const line = (cues: readonly Cue[], variable: string) => ({
    line: {
      role: "primary" as const,
      cues,
      style: DEFAULT_PRIMARY_STYLE,
      cssVariables: { "--luma-subtitle-font-size": variable },
    },
  });

  it("treats a playhead move inside one cue as unchanged", () => {
    const cues = [cue(1, 4, "hello", "plain")];
    const previous = { id: "primary" as const, announce: false, keyPrefix: "p", ...line(cues, "4cqh") };
    const next = { id: "primary" as const, announce: false, keyPrefix: "p", ...line(cues, "4cqh") };

    expect(sameSubtitleLayer(previous, next)).toBe(true);
  });

  it("treats a different cue set as changed", () => {
    const previous = {
      id: "primary" as const,
      announce: false,
      keyPrefix: "p",
      ...line([cue(1, 2, "one", "plain")], "4cqh"),
    };
    const next = {
      id: "primary" as const,
      announce: false,
      keyPrefix: "p",
      ...line([cue(2, 3, "two", "plain")], "4cqh"),
    };

    expect(sameSubtitleLayer(previous, next)).toBe(false);
  });

  it("treats a changed style as changed", () => {
    const cues = [cue(1, 4, "hello", "plain")];
    const previous = { id: "primary" as const, announce: false, keyPrefix: "p", ...line(cues, "4cqh") };
    const next = { id: "primary" as const, announce: false, keyPrefix: "p", ...line(cues, "9cqh") };

    expect(sameSubtitleLayer(previous, next)).toBe(false);
  });
});
