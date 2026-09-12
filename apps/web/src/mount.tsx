/**
 * Mounting, shared by both entry points.
 *
 * The web and desktop mains differ in exactly two lines — which adapter they
 * build and whether a local-source resolver comes with it — and this is what
 * keeps the rest from becoming a second copy that drifts. The container lookup,
 * the `StrictMode` wrapper and the shape of the tree are the same on both, so
 * they are written once, here.
 *
 * `StrictMode` is on in both builds, production included, on purpose: it is what
 * makes an effect that is not idempotent fail loudly in development rather than
 * subtly in front of a user. The two things it would break are already handled
 * by construction — the media element and its engine are created by the session
 * and not by a component, so they are built once, and the player screen's open
 * effect guards itself against a second run.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";
import type { LumaSession } from "./lib/session";

/** The element every Luma HTML entry point provides. */
export const ROOT_ELEMENT_ID = "root";

export function mount(
  session: LumaSession,
  container: HTMLElement | null = document.getElementById(ROOT_ELEMENT_ID),
): void {
  if (container === null) {
    // Thrown rather than logged: an entry point whose HTML has no root element
    // renders a blank page and reports nothing, which is the hardest kind of
    // bug to attribute — the build succeeded, the bundle loaded, and the screen
    // is white.
    throw new Error(`Luma needs an element with id "${ROOT_ELEMENT_ID}" to mount into.`);
  }

  createRoot(container).render(
    <StrictMode>
      <App session={session} />
    </StrictMode>,
  );
}
