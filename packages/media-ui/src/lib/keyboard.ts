/**
 * The player's keyboard vocabulary, as a pure function.
 *
 * The brief's shortcut table (§ 快捷键) is a product decision, and a table is
 * something to test as a table — every key against the command it produces —
 * rather than by rendering a player and pressing keys to find out. So the
 * mapping lives here as data, and `usePlayerKeyboard` is the thin part that
 * attaches it to an element and runs the answers against a controller.
 *
 * ## Why the guards are not optional
 *
 * A player that listens on `document` and swallows Space has broken the page it
 * is embedded in: Space is the key that activates a focused button, scrolls a
 * page, and types a space into a comment box. So the resolver refuses in three
 * situations, and each is a different fact about the event:
 *
 *  - **A modifier is held.** `Ctrl+O`, `Cmd+K` and every other app-level chord
 *    belong to the app. A player that claimed them would make its own host's
 *    shortcuts unreachable, and the host cannot tell that it happened.
 *  - **The key was aimed at a text field.** Typing "f" into a title field must
 *    type an f.
 *  - **The focused control handles keys itself.** A focused button's Space is a
 *    click, a focused slider's arrows move the slider. Both events still bubble
 *    to the player's root, so the refusal has to be explicit.
 *
 * The last two are answers about the event *target*, which the resolver receives
 * as two booleans rather than inspecting the DOM itself. That keeps the table
 * testable without a browser, and keeps the DOM reading in one place — the hook
 * — where it happens once per event rather than once per rule.
 */

/** How far an arrow key seeks, and how much an arrow key changes the volume. */
export const SEEK_STEP_SECONDS = 5;
export const SEEK_STEP_LARGE_SECONDS = 30;
export const VOLUME_STEP = 0.05;

/** What a key press asks the player to do, once it has been resolved. */
export type PlayerCommand =
  | { readonly kind: "toggle-play" }
  | { readonly kind: "seek-by"; readonly seconds: number }
  | { readonly kind: "volume-by"; readonly delta: number }
  | { readonly kind: "toggle-mute" }
  | { readonly kind: "toggle-page-fullscreen" }
  | { readonly kind: "toggle-fullscreen" }
  | { readonly kind: "step-frames"; readonly frames: number };

export interface PlayerKeyInput {
  /** `KeyboardEvent.key` — the resolved key, not the physical code. */
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  /** The event came from a text field, where every key is a character. */
  readonly textEntry: boolean;
  /** The focused element acts on keys itself — a button, a link, a slider. */
  readonly ownsKeys: boolean;
}

/**
 * Resolve a key press into a command, or `undefined` to let it through.
 *
 * Returning `undefined` rather than a `"none"` command keeps "the player has no
 * opinion" and "the player deliberately declines" from being the same value at
 * the call site, where one of them has to call `preventDefault` and the other
 * must not.
 */
export function resolvePlayerCommand(input: PlayerKeyInput): PlayerCommand | undefined {
  if (input.ctrlKey || input.metaKey || input.altKey) return undefined;
  if (input.textEntry || input.ownsKeys) return undefined;

  switch (input.key) {
    case " ":
    case "k":
    case "K":
      return { kind: "toggle-play" };

    case "ArrowLeft":
      return { kind: "seek-by", seconds: input.shiftKey ? -SEEK_STEP_LARGE_SECONDS : -SEEK_STEP_SECONDS };
    case "ArrowRight":
      return { kind: "seek-by", seconds: input.shiftKey ? SEEK_STEP_LARGE_SECONDS : SEEK_STEP_SECONDS };

    // Up and down for volume, as the brief's table has it — the pair that is not
    // the one a scroll gesture is most likely to be aiming at.
    case "ArrowUp":
      return { kind: "volume-by", delta: VOLUME_STEP };
    case "ArrowDown":
      return { kind: "volume-by", delta: -VOLUME_STEP };

    case "m":
    case "M":
      return { kind: "toggle-mute" };
    case "w":
    case "W":
      return { kind: "toggle-page-fullscreen" };
    case "f":
    case "F":
      return { kind: "toggle-fullscreen" };

    // Frame stepping in both directions. The brief names `.` for forward; the
    // comma is the pair every editor and every other player uses for back, and
    // a step key with no way back is half a feature.
    case ".":
      return { kind: "step-frames", frames: 1 };
    case ",":
      return { kind: "step-frames", frames: -1 };

    default:
      return undefined;
  }
}

/**
 * Whether a command should run again while its key is held down.
 *
 * The distinction is whether repeating is what the user meant:
 *
 *  - **Seeking and volume.** Holding Right is how every player fast-forwards,
 *    and holding Up is how a volume slider is nudged. These want every repeat.
 *  - **Everything else.** A held Space that toggles playback thirty times a
 *    second is not a shortcut, it is a malfunction — the key auto-repeats at the
 *    OS's rate and the player ends in whichever state the parity of that rate
 *    happened to produce. Mute and fullscreen have the same problem, and a held
 *    frame-step would run through the file.
 *
 * The property belongs to the command rather than to the key, so it is answered
 * here, once, for both callers that attach this table to a real keyboard.
 */
export function allowsKeyRepeat(command: PlayerCommand): boolean {
  return command.kind === "seek-by" || command.kind === "volume-by";
}

/**
 * Whether an element swallows typing.
 *
 * `type` is checked as well as the tag because `<input type="range">` and
 * `<input type="checkbox">` are not text entry — a player that refused to
 * respond to Space because a checkbox had focus would look dead, and the
 * checkbox is exactly what a Space press is trying to toggle.
 */
export function isTextEntry(element: Element | null): boolean {
  if (element === null) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    const type = element.type.toLowerCase();
    return TEXT_ENTRY_INPUT_TYPES.has(type);
  }
  // `=== true` rather than a bare `&&` on purpose: jsdom does not implement
  // `isContentEditable` at all, so the bare form evaluates to `undefined` for a
  // plain element — a value that behaves like `false` at the call site but is
  // not the `boolean` this function promises.
  return element instanceof HTMLElement && element.isContentEditable === true;
}

/**
 * Whether the focused element handles keys on its own.
 *
 * When `key` is supplied, button and link controls only claim activation keys
 * (`Space` and `Enter`) so clicking a transport or toolbar button does not
 * disable letter and arrow shortcuts (`K`, `M`, `F`, `ArrowLeft`, etc.).
 * Sliders claim arrow/paging/Home/End keys while still allowing `K`, `M`, `F`.
 * When `key` is omitted, reports whether the element owns *any* keys.
 */
export function ownsKeyHandling(element: Element | null, key?: string): boolean {
  if (element === null) return false;
  const role = element.getAttribute("role");

  if (key !== undefined) {
    if (
      element instanceof HTMLButtonElement ||
      element instanceof HTMLAnchorElement ||
      role === "button" ||
      role === "link"
    ) {
      return key === " " || key === "Enter";
    }
    if (
      (element instanceof HTMLInputElement && element.type.toLowerCase() === "range") ||
      role === "slider" ||
      role === "spinbutton" ||
      role === "separator"
    ) {
      return SLIDER_KEYS.has(key);
    }
    if (
      (element instanceof HTMLInputElement &&
        (element.type.toLowerCase() === "checkbox" || element.type.toLowerCase() === "radio")) ||
      role === "checkbox" ||
      role === "switch" ||
      role === "radio"
    ) {
      return key === " " || key === "Enter" || SLIDER_KEYS.has(key);
    }
  }

  if (
    element instanceof HTMLButtonElement ||
    element instanceof HTMLAnchorElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return true;
  }
  return role !== null && OWN_KEY_ROLES.has(role);
}

const SLIDER_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

const TEXT_ENTRY_INPUT_TYPES = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

const OWN_KEY_ROLES = new Set([
  "slider",
  "spinbutton",
  "separator",
  "combobox",
  "listbox",
  "menu",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
  "textbox",
  "switch",
  "checkbox",
  "radio",
  "treeitem",
  "gridcell",
]);
