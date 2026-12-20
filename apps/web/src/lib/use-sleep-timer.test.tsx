import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";
import { ToastProvider } from "@luma/ui";
import { createSession } from "./session";
import { useSleepTimer } from "./use-sleep-timer";

function setupTimer() {
  vi.useFakeTimers();
  const session = createSession({ platform: createMemoryPlatformAdapter() });
  const pause = vi.spyOn(session.player.controller, "pause").mockResolvedValue();
  const view = renderHook((active: boolean) => useSleepTimer(session, active), {
    wrapper: ToastProvider,
    initialProps: true,
  });
  return { ...view, pause };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("sleep timer", () => {
  it("expires once on wake even when timers were throttled", async () => {
    const { result, pause } = setupTimer();
    act(() => result.current.start(15));
    expect(result.current.remaining).toBe(900);
    vi.setSystemTime(Date.now() + 901000);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.current.deadline).toBeNull();
  });
  it("replaces a previous deadline and cancels on stop or clear", async () => {
    const { result, pause, rerender } = setupTimer();
    act(() => result.current.start(1));
    act(() => result.current.start(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(result.current.remaining).toBe(60);
    act(() => result.current.start(0));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61000);
    });
    act(() => result.current.start(1));
    rerender(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61000);
    });
    expect(pause).not.toHaveBeenCalled();
    expect(result.current.deadline).toBeNull();
  });
});
