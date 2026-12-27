type ContainerWithMoveBefore = HTMLElement & {
  moveBefore?: (node: Node, child: Node | null) => void;
};

/**
 * Reparents an active media element without tearing down playback state.
 *
 * Uses the DOM `moveBefore()` primitive when both container and element are
 * already connected to the same document so Chromium/WebKit preserve active
 * video decoding and fullscreen/PiP state without triggering a spurious pause.
 * Falls back cleanly to `appendChild()` for initial mounts or older engines.
 */
export function attachMediaElement(container: HTMLElement, element: HTMLElement): void {
  if (element.parentElement === container) return;
  const host = container as ContainerWithMoveBefore;
  if (
    typeof host.moveBefore === "function" &&
    container.isConnected &&
    element.isConnected &&
    element.ownerDocument === container.ownerDocument
  ) {
    try {
      host.moveBefore(element, null);
      return;
    } catch {
      // Fall through to appendChild if the browser rejects the atomic move.
    }
  }
  container.appendChild(element);
}
