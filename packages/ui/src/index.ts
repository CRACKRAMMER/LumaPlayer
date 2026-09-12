/**
 * `@luma/ui` — Luma's design system.
 *
 * Accessible, themeable React components that know nothing about Luma. No
 * player, no storage, no routing, no platform SDK, no media: this package is
 * meant to be liftable into an unrelated React project unchanged, and every
 * import that would prevent that is a bug the architecture tests catch.
 *
 * ## Using it
 *
 * ```ts
 * import "@luma/ui/styles.css";              // once, in the app entry
 * import { Button, Slider } from "@luma/ui";
 * ```
 *
 * The stylesheet is not optional and not imported by the components. A component
 * that imported its own CSS would make styles arrive in whatever order the
 * bundler happened to walk the module graph; having the app import one file is
 * what makes the cascade predictable.
 *
 * ## Why subpaths exist alongside this barrel
 *
 * Every component is reachable from its own subpath — `@luma/ui/button`,
 * `@luma/ui/dialog` — and the barrel re-exports the whole set. The subpaths are
 * the *supported* entry points for an application that cares about its bundle:
 * importing `{ Dialog }` from the root pulls in the module graph of everything
 * else the barrel touches, and a component that only ever appears in a settings
 * dialog should not be in the initial chunk of a player.
 *
 * The barrel is for tests, the showcase, and consumers who do not care. Both are
 * supported; neither is discouraged.
 *
 * ## What is not here
 *
 * No `MediaX` components — those are `@luma/media-ui`, which is allowed to know
 * what a timeline is and this package is not. No palette: the tokens package owns
 * the colours and the `data-theme` attribute, and this package only paints with
 * them. `useTheme` is state *about* the theme, not the theme itself — which is why
 * it is a hook here and not a value in there.
 */

export { cn } from "./lib/cn";

export { useControllableState } from "./hooks/use-controllable-state";
export type { ControllableStateOptions } from "./hooks/use-controllable-state";
export { useSyncedLayoutEffect } from "./hooks/use-synced-layout-effect";
export { useTheme } from "./hooks/use-theme";
export type { ThemeController, ThemeStore, UseThemeOptions } from "./hooks/use-theme";

export { Button, buttonVariants } from "./components/button/button";
export type { ButtonProps, ButtonSize, ButtonVariant } from "./components/button/button";
export { IconButton } from "./components/button/icon-button";
export type { IconButtonProps, IconButtonSize } from "./components/button/icon-button";
