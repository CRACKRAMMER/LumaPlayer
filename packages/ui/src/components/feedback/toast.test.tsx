import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_TOAST_DURATION, ToastProvider, useToast } from "./toast";

/**
 * Timers are faked here, because the component under test is a clock.
 *
 * That needs one piece of scaffolding. Testing Library's async wrapper ends
 * every interaction by awaiting a `setTimeout(resolve, 0)` and advancing the
 * clock for it — but it only does the advancing inside `if
 * (jestFakeTimersAreEnabled())`, and that check begins with `typeof jest !==
 * "undefined"`. Under Vitest nothing ever advances that timer, so every `await
 * user.click(...)` in the file waits forever and reports a bare timeout with no
 * hint as to why. Supplying the global it is looking for is the smallest fix
 * that leaves the rest of Testing Library's behaviour intact.
 *
 * `shouldAdvanceTime` would also unblock it, and is worse: it drifts the clock
 * with real time, which turns every assertion about a five-second countdown
 * into an assertion about how loaded the machine was.
 */
beforeAll(() => {
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/**
 * Advance the clock and let React commit.
 *
 * React schedules the update from the timer callback, and the DOM does not
 * necessarily show it by the time `advanceTimersByTime` returns. Advancing
 * without flushing is how a passing test ends up asserting on the previous
 * render.
 */
function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  vi.useFakeTimers();
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  vi.useRealTimers();
});

function liveRegion(): HTMLElement {
  const region = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
  if (!region) throw new Error("the toast viewport is not mounted");
  return region;
}

function toasts(): HTMLElement[] {
  return screen.queryAllByRole("group");
}

function OneNotifier() {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast("Saved")}>
      Save
    </button>
  );
}

function Notifier() {
  const { toast, dismissAll } = useToast();
  return (
    <>
      <button
        type="button"
        onClick={() => toast({ title: "Saved", description: "3 tracks imported" })}
      >
        Save
      </button>
      <button type="button" onClick={() => toast({ title: "Second" })}>
        Second
      </button>
      <button
        type="button"
        onClick={() => toast({ id: "job", title: "Importing", description: "1 of 10" })}
      >
        Start job
      </button>
      <button
        type="button"
        onClick={() => toast({ id: "job", title: "Importing", description: "9 of 10" })}
      >
        Advance job
      </button>
      <button
        type="button"
        onClick={() => toast({ title: "Stay", duration: Number.POSITIVE_INFINITY })}
      >
        Sticky
      </button>
      <button type="button" onClick={dismissAll}>
        Clear
      </button>
    </>
  );
}

function Burst() {
  const { toast } = useToast();
  return (
    <button
      type="button"
      onClick={() => {
        for (let index = 1; index <= 6; index += 1) toast({ title: `Message ${index}` });
      }}
    >
      Burst
    </button>
  );
}

describe("Toast", () => {
  it("announces through a live region that was already on the page", async () => {
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    // Present, empty and polite *before* the first message: a region that
    // arrives with its content is, to several screen readers, a region that has
    // always said that, and the first toast goes unannounced.
    const region = liveRegion();
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "false");
    expect(region).toBeEmptyDOMElement();

    await user.click(screen.getByRole("button", { name: "Save" }));

    // The same node, not a replacement — an insertion into a watched region is
    // the one thing that reliably announces.
    expect(liveRegion()).toBe(region);
    expect(region).toHaveTextContent("Saved");
  });

  it("keeps the live region mounted after the last toast has gone", async () => {
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );
    const region = liveRegion();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();

    expect(liveRegion()).toBe(region);
    expect(region).toBeEmptyDOMElement();
  });

  it("does not re-insert a toast when the queue re-renders around it", async () => {
    // The parent of an app-level provider re-renders constantly — this is a
    // player, where that is the whole design constraint. A toast that is
    // re-created on every one of those renders is a toast a screen reader
    // announces on every one of them.
    const { rerender } = render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    const announced = screen.getByText("Saved");

    rerender(
      <ToastProvider limit={5}>
        <OneNotifier />
      </ToastProvider>,
    );

    expect(screen.getByText("Saved")).toBe(announced);
  });

  it("does not restart the countdown when the queue re-renders around it", async () => {
    // The other half of the same problem, and the one a user would notice: a
    // toast that resets its timer on every parent render never expires.
    const { rerender } = render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    advance(3_000);
    rerender(
      <ToastProvider limit={5}>
        <OneNotifier />
      </ToastProvider>,
    );
    advance(3_000);

    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("dismisses itself once its duration has passed, and not before", async () => {
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    advance(DEFAULT_TOAST_DURATION - 1);
    expect(screen.getByText("Saved")).toBeInTheDocument();

    advance(1);
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("cancels the countdown while the pointer is on it, and resumes where it stopped", async () => {
    // Two assertions, and the first is the one that matters: a test that only
    // advanced the clock with no pointer involved would pass on a component
    // that ignores hover entirely.
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    const toast = screen.getByRole("group");

    await user.hover(toast);
    advance(DEFAULT_TOAST_DURATION * 12);
    expect(screen.getByText("Saved")).toBeInTheDocument();

    await user.unhover(toast);
    advance(DEFAULT_TOAST_DURATION + 1);
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("cancels the countdown for the keyboard too, so the close button cannot run away", async () => {
    // A user tabbing towards the close button is a user who has not read the
    // toast yet. A timer that keeps running takes the target away mid-reach.
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.tab();
    expect(screen.getByRole("button", { name: "Dismiss notification" })).toHaveFocus();

    advance(DEFAULT_TOAST_DURATION * 12);
    expect(screen.getByText("Saved")).toBeInTheDocument();
  });

  it("dismisses from the close button, by mouse and by keyboard", async () => {
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();

    // Tab → Enter: the same control, without a pointer anywhere near it.
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("takes Escape only when the focus is inside the toast", async () => {
    render(
      <ToastProvider>
        <OneNotifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    // Focus is on the page, where Escape means something else. Clearing the
    // notification here would be a component that swallows a key it was never
    // given.
    await user.keyboard("{Escape}");
    expect(screen.getByText("Saved")).toBeInTheDocument();

    await user.tab();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("names the toast after its title, so the queue can be navigated", async () => {
    render(
      <ToastProvider>
        <Notifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("group", { name: "Saved" })).toBeInTheDocument();
  });

  it("bounds the queue by dropping the oldest, not the newest", async () => {
    render(
      <ToastProvider limit={2}>
        <Burst />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Burst" }));

    expect(toasts()).toHaveLength(2);
    expect(screen.getByText("Message 6")).toBeInTheDocument();
    expect(screen.queryByText("Message 1")).not.toBeInTheDocument();
  });

  it("keeps nothing on screen when the limit is zero", async () => {
    // `slice(-0)` is `slice(0)`: the arithmetic has to be told about zero
    // rather than absorbing it, or "toasts off" shows everything.
    render(
      <ToastProvider limit={0}>
        <Burst />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Burst" }));
    expect(toasts()).toHaveLength(0);
  });

  it("replaces a toast that is pushed again under the same id", async () => {
    // A job that reports progress: one notification that updates, not one per
    // update.
    render(
      <ToastProvider>
        <Notifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Start job" }));
    await user.click(screen.getByRole("button", { name: "Advance job" }));

    expect(toasts()).toHaveLength(1);
    expect(screen.getByText("9 of 10")).toBeInTheDocument();
    expect(screen.queryByText("1 of 10")).not.toBeInTheDocument();
  });

  it("leaves a toast that asked not to expire alone", async () => {
    render(
      <ToastProvider>
        <Notifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Sticky" }));
    advance(DEFAULT_TOAST_DURATION * 100);
    expect(screen.getByText("Stay")).toBeInTheDocument();
  });

  it("clears the whole queue on request", async () => {
    render(
      <ToastProvider>
        <Notifier />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Second" }));
    expect(toasts()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(toasts()).toHaveLength(0);
    expect(liveRegion()).toBeInTheDocument();
  });

  it("tells a caller who forgot the provider how to fix it", () => {
    // Silenced: React reports the same failure, and two stacks for one mistake
    // buries the message that says what to do.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<OneNotifier />)).toThrow(/ToastProvider/);
    quiet.mockRestore();
  });
});
