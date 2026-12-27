import { describe, expect, it, vi } from "vitest";
import { DesktopMpvAdapter } from "./mpv";
import type { Bridge } from "./bridge";

describe("desktop mpv selection", () => {
  it("drops queued events after replace or stop, including two loads of the same file", async () => {
    const call = vi.fn(async () => ({}));
    let dispatch: (payload: unknown) => void = () => {};
    const adapter = await DesktopMpvAdapter.create({
      call: call as Bridge["call"],
      async listen<T>(_name: string, handler: (payload: T) => void) {
        dispatch = (payload) => handler(payload as T);
        return () => {};
      },
    });
    const ended = vi.fn();
    await adapter.onEvent(ended);
    const source = { path: "/music/demo.wav" };
    await adapter.load(source);
    await adapter.load(source);
    expect(call).toHaveBeenLastCalledWith(
      "mpv_load",
      { request: { source, autoplay: true, requestId: 2 } },
      "decode",
    );
    dispatch({ requestId: 1, type: "ended" });
    expect(ended).not.toHaveBeenCalled();
    dispatch({ requestId: 2, type: "ended" });
    await adapter.command({ action: "stop" });
    dispatch({ requestId: 2, type: "ended" });
    expect(ended).toHaveBeenCalledTimes(1);
  });
});
