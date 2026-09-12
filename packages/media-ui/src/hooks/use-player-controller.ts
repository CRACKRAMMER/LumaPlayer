/**
 * How the player's components find the controller.
 *
 * The app builds the engine, hands it to a `PlayerController`, and gives the
 * controller to the UI. Every component below `PlayerRoot` needs that one object
 * and nothing else, so it travels through context rather than as a prop drilled
 * through a viewport, a controls bar, a timeline and eleven buttons.
 *
 * ## Why this is a context and not a module-level singleton
 *
 * A module-level "current controller" would be simpler and wrong for every
 * consumer that is not a single-page app with one player: a picture-in-picture
 * preview beside a full player, a story that renders three players, and every
 * test that mounts two of them. Context is what makes "which player is this
 * button talking to" a question with an answer.
 *
 * ## Why the missing-controller error is thrown rather than defaulted
 *
 * `usePlayerController` throws; `usePlayerControllerMaybe` returns `null` and
 * exists for the components that have a legitimate life without a player.
 * Defaulting to a no-op controller would turn a wiring mistake into a player
 * that renders perfectly and does nothing when clicked, which is the single
 * hardest class of bug to find in a UI.
 */

import { createContext, createElement, useContext } from "react";
import type { ReactElement, ReactNode } from "react";

import type { PlayerController } from "@luma/player-core";

/**
 * `null` rather than `undefined` so that the context has no "default player".
 *
 * Exported for the rare consumer that needs to provide a controller for a
 * subtree without rendering a whole `PlayerRoot` — a test harness, or an app
 * that positions the controls outside the player's own box.
 */
export const PlayerControllerContext = createContext<PlayerController | null>(null);

export interface PlayerControllerProviderProps {
  readonly controller: PlayerController;
  readonly children?: ReactNode;
}

/**
 * Provide a controller to a subtree.
 *
 * Written with `createElement` rather than JSX because every file under
 * `src/hooks/` is a `.ts` file — the package's export map declares
 * `./hooks/*` as `./src/hooks/*.ts` — and JSX needs `.tsx`. The alternative
 * would be moving this one provider into `src/player/`, which would put the
 * context in a different module from the hooks that read it.
 */
export function PlayerControllerProvider({
  controller,
  children,
}: PlayerControllerProviderProps): ReactElement {
  return createElement(PlayerControllerContext.Provider, { value: controller }, children);
}

/**
 * The controller this component is inside, or a thrown explanation.
 *
 * The message names the fix rather than the mistake, because the mistake is
 * always the same one and the fix is not obvious from the stack trace: a
 * component that renders a transport button has rendered outside a
 * `PlayerRoot`.
 */
export function usePlayerController(): PlayerController {
  const controller = useContext(PlayerControllerContext);
  if (controller === null) {
    throw new Error(
      "No PlayerController in context. Render this component inside <PlayerRoot>, " +
        "or provide one with <PlayerControllerProvider>.",
    );
  }
  return controller;
}

/** The controller, or `null` where having none is a legitimate state. */
export function usePlayerControllerMaybe(): PlayerController | null {
  return useContext(PlayerControllerContext);
}
