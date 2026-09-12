import { useEffect, useLayoutEffect } from "react";

/**
 * `useLayoutEffect` in a browser, `useEffect` where there is no DOM.
 *
 * Both sync refs, and the difference is when: a layout effect runs after React
 * has mutated the DOM and *before* the browser paints, a passive effect after.
 * A ref read by an event handler, or an attribute that decides what colour the
 * next frame is, must be current by the time the browser paints — so the layout
 * effect is the correct one, and the passive fallback exists only because a
 * layout effect on the server warns.
 *
 * Chosen once, at module scope, rather than per render: the answer cannot change
 * during a session, and a hook that picked per call would be a hook whose
 * identity changes — which is the one thing a hook must never do. The cost is
 * that this is a value rather than a function, so it must still be called
 * unconditionally at the top of a component, exactly like the hook it aliases.
 */
export const useSyncedLayoutEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;
