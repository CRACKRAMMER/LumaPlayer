> English | [简体中文](DESIGN_SYSTEM.zh-CN.md)

# Luma — Design System

> `@luma/tokens` and `@luma/ui`. The design system knows nothing about media, players, storage or
> platforms, and that is a build-time guarantee rather than an intention — see
> [ARCHITECTURE.md § 2](ARCHITECTURE.md#2-dependency-rules), where the boundary is written down.

---

## 1. The three layers

A colour is written **once**. Everything else is derived from that one place.

```
packages/tokens/src/schema.ts        ← the single source of truth (31 tokens)
        │
        ├── renderTokenCss()  ────▶  packages/tokens/src/tokens.css   (generated, committed)
        │                                    │
        │                                    ▼
        │                            @import "@luma/tokens/css"
        │                                    │
        │                    packages/ui/src/styles.css
        │                    ├── @import "tailwindcss"
        │                    ├── @source "./"                    ← load-bearing
        │                    └── @theme reference inline { … }   ← the bridge, 22 entries
        │                                    │
        │                                    ▼
        │                    packages/media-ui/src/styles.css  → apps/*/src/styles.css
        │
        └── themeTokenValues(theme) ──▶  values as data, for tests, canvas and SSR
```

| File                            | Lines | Job                                                                        |
| ------------------------------- | ----- | -------------------------------------------------------------------------- |
| `packages/tokens/src/schema.ts` | 461   | `TOKENS` — every value, its group, its description and its rationale        |
| `packages/tokens/src/css.ts`    | 183   | `renderTokenCss()` — renders the stylesheet text from the schema            |
| `packages/tokens/src/tokens.css`| 114   | **Generated and committed.** Header says so; `css.test.ts` fails on drift   |
| `packages/tokens/src/theme.ts`  | 220   | Modes, `applyTheme`, the OS-preference port                                 |
| `packages/tokens/src/contrast.ts`| 155  | WCAG maths — deliberately **not** exported from `index.ts`                  |

`tokens.css` is committed rather than generated at build time so that a consumer can read it without
running our code, and regenerated with:

```bash
LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens
```

`css.test.ts` compares the file against `renderTokenCss()` and fails if they disagree, so the
"generated" comment is enforced rather than trusted.

---

## 2. The token set

**31 tokens.** 19 are `themed` (they carry a light and a dark value); 12 are `static` (one value,
declared in the light block and inherited). Groups are also emission order.

### Surface — 5

| Token                     | Job                                                                    |
| ------------------------- | ---------------------------------------------------------------------- |
| `--color-background`      | The page. The lowest elevation.                                        |
| `--color-surface`         | A panel resting on the page.                                           |
| `--color-surface-elevated`| A panel resting on a panel — menus, dialogs, the player chrome.        |
| `--color-surface-hover`   | The fill under a pointer. Capped by the contrast test — see § 4.        |
| `--color-overlay`         | The scrim behind a modal.                                              |

### Text — 3

| Token                | Job                                                                          |
| -------------------- | ---------------------------------------------------------------------------- |
| `--color-text`       | Body.                                                                        |
| `--color-text-muted` | Secondary: captions, metadata, a control's own label.                        |
| `--color-text-subtle`| Tertiary, and the disabled-label colour. The **last step that clears 4.5:1**. |

### Status — 8

`--color-danger` / `--color-danger-foreground`, `--color-warning` / `--color-warning-foreground`,
`--color-success` / `--color-success-foreground`, and the pair they are modelled on,
`--color-accent` / `--color-accent-foreground`.

Each fill is paired with the foreground that is legible **on that fill**. `--color-accent` has to
work both as a background (a primary button) and as a foreground (a link), and the contrast test
checks both usages rather than assuming one.

### Border — 3

| Token                  | Job                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `--color-border`       | Decorative separation. WCAG 2.1 § 1.4.11 exempt — it is not the only thing marking a boundary. |
| `--color-border-strong`| A boundary that **is** what identifies a control. Held to 3:1.                       |
| `--color-focus-ring`   | The ring. Held to 3:1 against everything it is drawn on.                             |

### Player — 4

`--player-overlay`, `--player-control-background`, `--player-control-foreground`,
`--player-control-active`.

Chrome over video cannot assume a background: the frame behind it may be a blown-out white
snowfield or a black interior. These four are measured against the named worst case — 4.5:1 against
white — rather than against the app's own surfaces.

### Radius — 3

| Token              | Value  | Job                                                                     |
| ------------------ | ------ | ----------------------------------------------------------------------- |
| `--radius-control` | 8px    | Buttons, fields, anything you click.                                     |
| `--radius-panel`   | 12px   | Panels and dialogs — one step larger, so a panel reads as bigger.        |
| `--radius-pill`    | 9999px | Fully round. Not `50%`, which turns a non-square box into an ellipse.    |

### Control — 3

| Token                 | Value | Job                                                    |
| --------------------- | ----- | ------------------------------------------------------ |
| `--control-height-sm` | 28px  | Dense rows, toolbars.                                  |
| `--control-height-md` | 36px  | The default.                                           |
| `--control-height-lg` | 44px  | WCAG 2.5.5's touch minimum, and the media-control size. |

Density is chosen by **picking a height**, never by overriding a component's padding.

### Motion — 2

| Token            | Value | Job                                  |
| ---------------- | ----- | ------------------------------------ |
| `--motion-fast`  | 100ms | Hover, focus, a state that flips.    |
| `--motion-normal`| 200ms | A panel arriving, a layout settling. |

### What does **not** exist

There are no `--space-*`, `--shadow-*`, `--z-*`, `--font-*`, `--tracking-*`, `--leading-*` or
`--subtitle-*` tokens. Spacing, type and stacking are raw Tailwind utilities. That is a decision and
not an omission: those scales are already single-sourced in Tailwind's own theme, and re-declaring
them would give one value two names. Elevation is deliberately **not** a shadow — see § 4.

---

## 3. Themes

Three modes, two resolved themes.

```ts
THEME_MODES    = ["light", "dark", "system"]
RESOLVED_THEMES= ["light", "dark"]
THEME_ATTRIBUTE= "data-theme"
THEME_STORAGE_KEY = "luma.theme"
```

`applyTheme(root, mode)` writes **the mode**, not the resolved theme. `data-theme="system"` is a real
attribute value and means "no override"; the stylesheet resolves it. Writing the resolved value
instead would make the app deaf to the OS changing at sunset, because the decision would already
have been made and frozen.

Four selector blocks come out of `renderTokenCss()`, all from one declaration list:

```css
:root, [data-theme="light"] { … }                                    /* light base */
[data-theme="dark"] { … }                                            /* explicit dark */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { … }                              /* system dark */
}
@media (prefers-reduced-motion: reduce) {
  :root, [data-theme="light"], [data-theme="dark"] { … }             /* motion collapse */
}
```

The dark blocks carry only the 19 themed tokens; the 12 static ones are declared once in the light
block and inherited. `color-scheme: light` / `dark` is emitted alongside — not tokenised, because it
is consumed by the browser's own widgets (scrollbars, form controls, the canvas backdrop) and not by
our CSS.

The dark selector matches **any element**, not only `:root`, so a subtree can be forced:

```html
<div data-theme="dark"><!-- a dark surface inside a light page --></div>
```

### No pre-paint flash

An inline script in `index.html` reads `localStorage["luma.theme"]` and writes the attribute before
the first paint. `useTheme` is the runtime for changing it afterwards — it is **not** a replacement
for the script, because a React hook runs after the first paint and the flash is unavoidable from
there. `onResolve` exists for the consumers that need the resolved value rather than the CSS:
`<meta name="theme-color">`, canvas rendering, and the desktop window's own chrome.

Storage access is wrapped in `try`: a blocked `localStorage` (Safari private mode, a locked-down
profile) must cost the user their remembered theme, not the application.

---

## 4. Contrast, measured

`packages/tokens/src/contrast.ts` implements WCAG relative luminance and ratio; `contrast.test.ts`
computes **every** ratio from `TOKENS` and fails the build. A colour that looks fine in a screenshot
and fails AA fails `pnpm test`.

| What                                | Bar  | Source          |
| ----------------------------------- | ---- | --------------- |
| Body text                           | 4.5:1| WCAG 2.1 § 1.4.3|
| Status fills                        | 4.5:1| WCAG 2.1 § 1.4.3|
| Boundaries that identify a control  | 3:1  | WCAG 2.1 § 1.4.11|
| The focus ring                      | 3:1  | WCAG 2.1 § 1.4.11|
| `--player-*` over a white frame     | 4.5:1| § 4.3, worst case named |

Text and fills are each checked against **six backdrops per theme** — the three elevation levels, and
the same three with the hover fill composited over them. Compositing matters: `--color-surface-hover`
is itself capped, because a heavier fill spends the margin the dimmest text needs.

Status fills are held to two bars, not one. The 4.5:1 above is the label that sits *on* the fill;
the fill itself must additionally clear **3:1 against every one of the six backdrops** (§ 1.4.11),
because a status whose fill matches the surface behind it marks nothing at all.

The hierarchy was chosen with margin, not to the line:

| Theme | `--color-text` | `--color-text-muted` | `--color-text-subtle` |
| ----- | -------------- | -------------------- | --------------------- |
| Light | 16:1           | 7:1                  | 5.2:1                 |
| Dark  | 19:1           | 13.5:1               | 7.8:1                 |

Never a step below 4.5:1. Dimmed-until-illegible is the usual way this goes wrong.
`--color-text-subtle`'s light value is bespoke rather than a stock grey for exactly this reason:
the obvious candidate measures 4.4:1, which is a fail.

### Elevation is lightness, not shadow

Hierarchy is carried by the surface ladder — `background` → `surface` → `surface-elevated` — in both
themes, without borders and without shadows. A shadow-based ladder reads as depth in dark mode and
as dirt in light mode; lightening reads as depth in both.

---

## 5. Motion

Both durations collapse to **1ms under `prefers-reduced-motion`**, not to `0s`. A zero-length
transition never fires `transitionend`, and a toast waiting on one would stay on screen forever.

Keyframe animations are deliberately **not** covered by the token rule: a spinner must keep
spinning. Components own their `animation` and switch it off themselves —
`motion-reduce:animate-none` on `Progress` and `Skeleton`, and `StatusIndicator`'s scanning arc
stops outright. `Toast` owns its own countdown and never waits on a transition.

---

## 6. Component contracts

### Focus

`focus-visible`, never `focus`. A ring on every click tells a mouse user nothing.

```
outline-none focus-visible:ring-2 focus-visible:ring-focus-ring
             focus-visible:ring-offset-2 focus-visible:ring-offset-background
```

The offset is not decoration: a flush ring on an accent-filled button is the same colour as the
thing it is marking. Applied in Button, Toggle, Switch, Checkbox, Radio, Select, Tabs (trigger and
panel), TextField, SearchField, Slider's thumb, SplitPane's and ResizablePanel's dividers, and
Toast's close.

### Disabled

`disabled:pointer-events-none disabled:opacity-50` on buttons, toggles, select and tabs triggers;
fields use `disabled:cursor-not-allowed disabled:opacity-50` so the cursor still says why.

### Invalid

Driven by `aria-invalid` and nothing else, and only `"true"` is styled:

```
aria-invalid:border-danger aria-invalid:focus-visible:ring-danger
```

`"spelling"` and `"grammar"` are the same attribute carrying a completely different meaning, and a
`[aria-invalid]` selector would paint a spellcheck squiggle as a validation error.

### Colour is a second channel, never the first

`StatusIndicator` states its state three times in order of durability: **shape** first — four
silhouettes sharing no outline, which survive greyscale, colour blindness and forced-colours mode —
then the state **word**, then colour as confirmation. Motion is a third channel that costs nothing
to remove.

### Never a raw value in a component

A component that reaches for a raw value is a value nothing measures. Overriding a semantic token is
the supported path:

```css
[data-theme="dark"] {
  --color-accent: #c084fc;
}
```

Icons are passed as the Lucide **component**, not an element, so the icon inherits size and colour
from its container. `IconButton` requires an `aria-label` — it is the only thing naming it.

---

## 7. How the Tailwind bridge works

`packages/ui/src/styles.css`:

```css
@import "tailwindcss";
@import "@luma/tokens/css";
@source "./";
@source not "./**/*.test.{ts,tsx}";

@theme reference inline {
  --color-background: var(--color-background);
  /* … 22 entries: every --color-* and every --radius-* */
}
```

- **`reference`** — register the name in Tailwind's namespace, emit nothing. Without it, Tailwind
  emits `--color-background: var(--color-background)` into a layer, which is a cycle: it looks
  correct until the tokens themselves move into a layer, and then it resolves to nothing.
- **`inline`** — keep the generated utility pointing at `var(--color-*)` rather than at a copied
  literal, so a theme switch reaches every utility.
- **`@source "./"`** — Tailwind v4 finds classes by scanning the build's working directory and
  **ignores `node_modules`**, which is exactly how every workspace package is reached. Without
  `@source`, the components compile, ship, render, and arrive unstyled: the build is green and the
  log is empty.

Only `--color-*` and `--radius-*` are bridged. `--player-*`, `--control-height-*` and `--motion-*`
are deliberately not, because Tailwind has no namespace for them and aliasing would give one token
two names. They are reached with arbitrary values:

```html
<div class="h-(--control-height-md) transition-colors duration-(--motion-fast)">
```

### Import chain

An app imports **`@luma/media-ui/styles.css` and nothing else**:

```
apps/web/src/styles.css
  └── @import "@luma/media-ui/styles.css"
        └── @import "@luma/ui/styles.css"
              ├── @import "tailwindcss"
              └── @import "@luma/tokens/css"
```

Two stylesheets in one app would make the cascade depend on which import the bundler happened to
reach first. One entry, one order.

---

## 8. Using `@luma/ui` in a project that has never heard of Luma

The brief is strict about this, and it is enforced rather than promised: `@luma/ui` may not import
`@luma/media-ui`, `@luma/player-core`, `@luma/media-core`, `@luma/platform`, `@luma/library-core`,
`@luma/subtitles`, `@tauri-apps/*`, `zustand`, `hls.js`, `dashjs` or an app — `eslint.config.js`
fails the lint if it does. Its components take props and own nothing global.

```bash
pnpm add @luma/ui @luma/tokens
```

```css
/* your app's stylesheet */
@import "@luma/ui/styles.css";
```

```tsx
import { Button } from "@luma/ui/button";
import { useTheme } from "@luma/ui/theme";

export function Toolbar() {
  return <Button variant="primary">Save</Button>;
}
```

**Import from a subpath** (`@luma/ui/button`) in application code: those are the supported entry
points, and they keep a bundler from pulling in thirty components to render one. The barrel
(`@luma/ui`) exists for tests, the showcase, and consumers who do not care.

### The 29 components

| Family       | Components                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------- |
| **Button**   | `Button` (primary / secondary / ghost / danger / link; sm / md / lg + icon sizes), `IconButton`  |
| **Input**    | `TextField`, `SearchField`                                                                       |
| **Toggle**   | `Switch`, `Checkbox` (with `"indeterminate"`), `Radio` + `RadioGroup`, `Toggle`                  |
| **Select**   | `Select` + 7 parts (a Radix listbox plus a synced hidden native `<select>`)                      |
| **Slider**   | `Slider`, `RangeSlider`                                                                          |
| **Tabs**     | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`                                                 |
| **Overlays** | `Dialog`, `Drawer`, `BottomSheet`, `Tooltip`, `Popover`, `DropdownMenu` (+12 parts), `ContextMenu` (+12 parts) |
| **Layout**   | `ScrollArea`, `SplitPane`, `ResizablePanel`, `VirtualList`                                        |
| **Feedback** | `Progress`, `Skeleton`, `EmptyState`, `StatusIndicator`, `Toast` + `ToastProvider` / `useToast`   |
| **Command**  | `CommandPalette` (no global ⌘K binding by design — the app decides its own shortcuts)             |
| **Hooks**    | `useControllableState`, `useSyncedLayoutEffect`, `useTheme`                                       |

`Dialog`, `Drawer` and `BottomSheet` are one implementation with three presentations. `DropdownMenu`
and `ContextMenu` share their item recipe and differ only in what opens them.

The layout components' pure arithmetic — `buildLayout`, `anchorAt`, `splitFractionFromDrag` and the
seven virtualiser functions — is exported **by its module only**, never through the barrel. It is
testable without a DOM, and putting it in the public surface would promise it.

---

## 9. Adding a token

1. Add the entry to `TOKENS` in `schema.ts` — value, `group`, `description`, `rationale`.
   The rationale is not decoration: it is what the next person reads before changing the value.
2. If it is a colour or a radius, add it to `@theme reference inline` in
   `packages/ui/src/styles.css` so a utility exists for it.
3. Regenerate: `LUMA_TOKENS_WRITE=1 pnpm vitest run --project core packages/tokens`.
4. If it is themed, `contrast.test.ts` will now measure it. Expect to have to move the value.
5. `pnpm styles:check` will now expect a utility that points at it.

`scripts/check-styles.mjs` prints the real numbers on every run: it derives one `bg-`/`text-`/`border-`
utility per `--color-*` and one `rounded-` per `--radius-*` and asserts each exists **and points at
its own token**. It also flags self-reference, checks the bridge is spelled `@theme reference inline`,
checks there is exactly one `@import "tailwindcss"`, and probes two classes from deep inside the
component tree to prove the scan recursed.

It compiles the real stylesheet with the real Tailwind compiler, from a temp directory, against a
probe document with one utility per bridged token. That indirection is deliberate: Tailwind v4 has
no `--content` flag, so a stylesheet that scanned its own directory would harvest classes out of
comments and test literals and agree with a check that cannot fail.

**A token whose value the test cannot read is a token the test must not silently skip.**

---

## 10. Verification

| Command              | What it proves                                                             |
| -------------------- | -------------------------------------------------------------------------- |
| `pnpm test`          | The schema, the generated CSS, the theme runtime and every contrast ratio.  |
| `pnpm styles:check`  | The bridge is real: 60 utilities across 22 tokens, compiled by Tailwind.    |
| `pnpm lint`          | `@luma/ui` cannot see media, players, platforms or apps.                    |

`@luma/ui`'s own tests live beside the components and run in a quarter of a second under the `ui`
Vitest project. The showcase (`pnpm dev:showcase`) is where the *layout* claims get checked —
virtualisation, the subtitle overlay's container-query sizing and the tokens reaching computed
styles are all things jsdom cannot answer, and `e2e/showcase.spec.ts` is where they are asserted
against a real browser.
