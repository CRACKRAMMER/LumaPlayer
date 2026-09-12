import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

/**
 * Shared jsdom setup for component and integration tests.
 *
 * jsdom implements neither `HTMLMediaElement` playback nor the browser APIs the
 * player reaches for. We stub the minimum surface so components can mount, and
 * leave real playback behaviour to the Playwright suite where a real engine
 * exists. Anything stubbed here is marked so tests never mistake a stub for a
 * passing assertion about real playback.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// --- matchMedia (theme + reduced motion) ---
if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

// --- ResizeObserver (Radix + our virtual list) ---
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// --- IntersectionObserver ---
if (!globalThis.IntersectionObserver) {
  globalThis.IntersectionObserver = class {
    root = null;
    rootMargin = "";
    thresholds: number[] = [];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
}

// --- PointerEvent capture helpers used by our drag interactions ---
if (!Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = function setPointerCapture() {};
  Element.prototype.releasePointerCapture = function releasePointerCapture() {};
  Element.prototype.hasPointerCapture = function hasPointerCapture() {
    return false;
  };
}

// --- scrollIntoView (command palette, menus) ---
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// --- HTMLMediaElement: property-only stub. No decoding happens in jsdom. ---
Object.defineProperties(window.HTMLMediaElement.prototype, {
  play: {
    configurable: true,
    writable: true,
    value: vi.fn().mockResolvedValue(undefined),
  },
  pause: {
    configurable: true,
    writable: true,
    value: vi.fn(),
  },
  load: {
    configurable: true,
    writable: true,
    value: vi.fn(),
  },
  canPlayType: {
    configurable: true,
    writable: true,
    value: vi.fn().mockReturnValue(""),
  },
});

// --- URL.createObjectURL ---
if (!URL.createObjectURL) {
  let counter = 0;
  URL.createObjectURL = () => `blob:luma-test/${++counter}`;
  URL.revokeObjectURL = () => {};
}
