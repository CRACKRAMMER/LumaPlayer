import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useControllableState } from "./use-controllable-state";

describe("useControllableState", () => {
  it("owns its value when nothing is passed", () => {
    const { result } = renderHook(() => useControllableState({ defaultValue: 1 }));

    expect(result.current[0]).toBe(1);
    act(() => result.current[1](2));
    expect(result.current[0]).toBe(2);
  });

  it("reads the prop and ignores its own state once controlled", () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value }) => useControllableState({ value, defaultValue: 1, onChange }),
      { initialProps: { value: 5 as number | undefined } },
    );

    expect(result.current[0]).toBe(5);

    // The click happened; the component reports it and does not move, because
    // the caller owns the value. That is the contract, and the reason the test
    // asserts `onChange` rather than the rendered value.
    act(() => result.current[1](6));
    expect(onChange).toHaveBeenCalledWith(6);
    expect(result.current[0]).toBe(5);

    rerender({ value: 6 });
    expect(result.current[0]).toBe(6);
  });

  it("resolves a functional update against the controlled value", () => {
    // The trap: an implementation that remembered its own state would compute
    // `previous + 1` from a stale number and report the wrong next value.
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useControllableState({ value: 10, defaultValue: 0, onChange }),
    );

    act(() => result.current[1]((previous) => previous + 1));
    expect(onChange).toHaveBeenCalledWith(11);
  });

  it("reports changes in both modes", () => {
    const uncontrolled = vi.fn();
    const { result } = renderHook(() =>
      useControllableState({ defaultValue: 0, onChange: uncontrolled }),
    );

    act(() => result.current[1](7));
    expect(uncontrolled).toHaveBeenCalledWith(7);
    expect(result.current[0]).toBe(7);
  });

  it("keeps the setter's identity across renders", () => {
    // It is passed to `useEffect` dependency arrays and to memoised children. A
    // setter that changed identity every render would re-run those effects
    // forever.
    const { result, rerender } = renderHook(
      ({ value }) => useControllableState({ value, defaultValue: 0 }),
      {
        initialProps: { value: 0 as number | undefined },
      },
    );

    const first = result.current[1];
    rerender({ value: 1 });
    expect(result.current[1]).toBe(first);
  });

  it("warns when a component changes between controlled and uncontrolled", () => {
    // Not a crash, and always reported as "the slider stopped working". The
    // warning is the only thing that names the actual cause.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = renderHook(
      ({ value }) => useControllableState({ value, defaultValue: 0 }),
      {
        initialProps: { value: undefined as number | undefined },
      },
    );

    expect(error).not.toHaveBeenCalled();
    rerender({ value: 3 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toContain("controlled and uncontrolled");
  });

  it("warns once, not on every subsequent render", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = renderHook(
      ({ value }) => useControllableState({ value, defaultValue: 0 }),
      {
        initialProps: { value: undefined as number | undefined },
      },
    );

    rerender({ value: 1 });
    rerender({ value: 2 });
    rerender({ value: 3 });
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("does not warn when the value simply changes", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = renderHook(
      ({ value }) => useControllableState({ value, defaultValue: 0 }),
      {
        initialProps: { value: 1 },
      },
    );

    rerender({ value: 2 });
    rerender({ value: 3 });
    expect(error).not.toHaveBeenCalled();
  });
});
