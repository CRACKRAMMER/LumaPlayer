/*
 * The segment renderer: untrusted cue text becomes DOM, one typed node at a
 * time.
 *
 * This file is the reason the subtitle overlay can be safe without escaping
 * anything. `@luma/subtitles` tokenises a cue into a tree of typed segments —
 * `text`, `bold`, `color`, `ruby`, … — and this component walks that tree and
 * returns elements. No part of it is a string of markup, so there is nothing to
 * escape and nothing to sanitise at this layer: the only thing that ever
 * reaches the DOM as text is `SubtitleTextSegment.value`, which React renders
 * as a text node.
 *
 * The threat model, the properties that keep it true, and why each validation
 * exists rather than trusting the parser, are in `src/lib/subtitle-safety.ts`.
 * Read that first; the short version is:
 *
 *  - **Never `dangerouslySetInnerHTML`.** Cue text is a file the user
 *    downloaded. In a Tauri WebView, script that runs here reaches the local
 *    filesystem and the IPC bridge.
 *  - **Never interpolate a file's string into `style`.** Colours and font names
 *    go through `safeSubtitleColor`/`safeSubtitleFontFamily` and are dropped
 *    when they fail, because `background-image: url(…)` needs no script to
 *    exfiltrate what it can select.
 *  - **Never let a name from the file become `class`, an element name, an
 *    event handler or a URL.** At most it becomes a `data-*` attribute, and
 *    only after the sanitizer already restricted it to a short
 *    alphanumeric-and-punctuation pattern.
 *
 * The one place the segment model and the DOM disagree is text size. An ASS
 * `\fs` or a `<font size>` is expressed in the source format's own units
 * (PlayRes units for ASS), and `SubtitleFontSegment.size` says so explicitly:
 * "nothing downstream should assume pixels". Converting it would need the
 * document's play resolution *and* the current font size to be meaningful, and
 * getting it wrong makes text unreadable rather than merely wrong-sized. So the
 * size is not applied — the file's size is already carried by the resolved
 * `SubtitleStyle.fontSize`, which the user can override — and a per-run size
 * renders at the line's size. Dropping a decoration is the only failure mode
 * this renderer is allowed to have.
 */

import { Fragment, type CSSProperties, type ReactNode } from "react";

import { assertNever } from "@luma/shared";

import {
  safeSubtitleColor,
  safeSubtitleFontFamily,
  safeSubtitleLanguage,
} from "../lib/subtitle-safety";

import type { SubtitleSegment } from "@luma/subtitles";

export interface SubtitleTextProps {
  /** The sanitised segment tree of one cue. */
  readonly segments: readonly SubtitleSegment[];
  /**
   * Prefix for the React keys.
   *
   * Several cues can be on screen at once (a sign and its translation), so keys
   * are scoped per cue: two cues both starting with a text segment would
   * otherwise collide, and React would reuse one cue's text node for the
   * other's — which shows up as a subtitle that flickers between two languages.
   */
  readonly keyPrefix?: string;
  readonly className?: string;
}

/**
 * Render one cue's segments.
 *
 * Inline by design: a caller places this inside the element that carries the
 * layer's typography, so a cue's own emphasis nests inside the line's style
 * rather than replacing it.
 */
export function SubtitleText({ segments, keyPrefix = "s", className }: SubtitleTextProps): ReactNode {
  return (
    <span className={className} data-slot="subtitle-text">
      {segments.map((segment, index) => (
        <Fragment key={`${keyPrefix}:${index}`}>{renderSegment(segment, `${keyPrefix}:${index}`)}</Fragment>
      ))}
    </span>
  );
}

/**
 * One segment as an element.
 *
 * `assertNever` in the default arm is what makes a new segment type in
 * `@luma/subtitles` a compile error here rather than a silent blank: a union
 * this wide is exactly where a renderer quietly stops handling a case, and the
 * symptom (one kind of emphasis missing from every subtitle) is nearly
 * impossible to trace back from the screen.
 */
function renderSegment(segment: SubtitleSegment, key: string): ReactNode {
  switch (segment.type) {
    case "text":
      // The only path from file bytes to the screen. React creates a text node;
      // no parsing happens, so `<script>` here is nine characters of dialogue.
      return segment.value;

    // `b` and `i` rather than `strong` and `em`: a subtitle file's bold marks
    // typographic offset (a speaker's name, an on-screen sign), not importance,
    // and `strong`/`em` would make a screen reader announce every line of a
    // dubbed song as emphasised. The sanitizer accepts `<strong>`/`<em>` as
    // aliases on the way in; both mean "bold" by the time they get here.
    case "bold":
      return <b>{children(segment.children, key)}</b>;
    case "italic":
      return <i>{children(segment.children, key)}</i>;
    case "underline":
      return <u>{children(segment.children, key)}</u>;
    case "strike":
      return <s>{children(segment.children, key)}</s>;

    case "color": {
      const color = safeSubtitleColor(segment.color);
      const content = children(segment.children, key);
      // An invalid colour renders the text without one rather than not at all.
      // Dropping the whole run would lose dialogue because of a formatting
      // mistake in the file, which is a much worse trade than losing a colour.
      if (color === undefined) return content;
      return <span style={{ color }}>{content}</span>;
    }

    case "font": {
      const family = safeSubtitleFontFamily(segment.family);
      const color = safeSubtitleColor(segment.color);
      const style: CSSProperties = {};
      if (family !== undefined) style.fontFamily = family;
      if (color !== undefined) style.color = color;
      const content = children(segment.children, key);
      if (family === undefined && color === undefined) return content;
      return <span style={style}>{content}</span>;
    }

    // WebVTT's class and speaker annotations are structure the *file* declared,
    // so they are preserved as data rather than thrown away — a stylesheet can
    // address `[data-cue-voice="Narrator"]` — but they are never `class`, which
    // would let a downloaded file collide with the app's own utility classes
    // and, with an arbitrary selector, restyle parts of the player it should
    // not reach. The value is a plain attribute, escaped by React.
    case "class":
      return <span data-cue-class={segment.name ?? ""}>{children(segment.children, key)}</span>;
    case "voice":
      return <span data-cue-voice={segment.name}>{children(segment.children, key)}</span>;

    case "lang": {
      const language = safeSubtitleLanguage(segment.language);
      const content = children(segment.children, key);
      if (language === undefined) return content;
      // A real `lang` attribute, not a data one: the browser uses it to choose a
      // font and a screen reader uses it to choose a voice, which is the whole
      // reason a file bothers to mark a run as another language.
      return <span lang={language}>{content}</span>;
    }

    case "ruby":
      return (
        <ruby>
          {children(segment.children, `${key}:b`)}
          <rt>{children(segment.annotation, `${key}:r`)}</rt>
        </ruby>
      );

    case "linebreak":
      // Both kinds become a break. A *soft* break (`\n` in ASS) is one a
      // renderer may collapse when the text already fits, which requires
      // measuring the rendered line — and there is no layout engine here, in
      // jsdom or in a headless test. Breaking always is what libass does when
      // wrapping is disabled, and it is the honest behaviour for a renderer
      // that cannot measure. `kind` is kept on the node so a stylesheet or a
      // future measuring pass can still tell them apart.
      return <br data-break={segment.kind} />;

    // Karaoke markers carry the timing of the text that *follows* them; they
    // are positional, not wrappers, and have nothing to render. The syllable
    // list they produce lives on `Cue.karaoke` for a karaoke view to use; a
    // normal subtitle shows the whole line, which is what the file said.
    case "karaoke":
      return null;

    // A cue-internal WebVTT timestamp is an authoring marker (it times a word
    // for a karaoke-style highlight). Rendering it would print a timestamp over
    // the dialogue.
    case "timestamp":
      return null;

    default:
      return assertNever(segment, "subtitle segment");
  }
}

/** Render a nested segment list under the parent's key path. */
function children(segments: readonly SubtitleSegment[], key: string): ReactNode {
  return segments.map((segment, index) => (
    <Fragment key={`${key}.${index}`}>{renderSegment(segment, `${key}.${index}`)}</Fragment>
  ));
}
