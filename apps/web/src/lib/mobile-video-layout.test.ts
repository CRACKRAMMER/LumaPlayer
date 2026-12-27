import { afterEach, describe, expect, it, vi } from "vitest";

import { recoverMobileVideoLayout } from "./mobile-video-layout";

function mountedVideo() {
  const host = document.createElement("div");
  const video = document.createElement("video");
  host.append(video);
  document.body.append(host);
  Object.defineProperties(host, { clientWidth: { value: 801 }, clientHeight: { value: 393 } });
  const flush = vi.spyOn(video, "offsetWidth", "get").mockImplementation(() => {
    expect(video.style.display).toBe("none");
    return 0;
  });
  return { video, host, flush };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("mobile fullscreen video layout", () => {
  it("repairs a missing box in a visible player without replacing the video or seeking", () => {
    const { video, host, flush } = mountedVideo();
    video.currentTime = 2.5;
    video.style.setProperty("display", "block", "important");
    recoverMobileVideoLayout(video);
    expect(flush).toHaveBeenCalledOnce();
    expect(host.firstChild).toBe(video);
    expect(video.currentTime).toBe(2.5);
    expect(video.style.display).toBe("block");
    expect(video.style.getPropertyPriority("display")).toBe("important");
  });

  it("leaves visible, intentionally hidden and detached videos alone", () => {
    const { video, host, flush } = mountedVideo();
    vi.spyOn(video, "getClientRects").mockReturnValueOnce({ length: 1 } as DOMRectList);
    recoverMobileVideoLayout(video);
    video.style.display = "none";
    recoverMobileVideoLayout(video);
    video.style.display = "";
    host.remove();
    recoverMobileVideoLayout(video);
    expect(flush).not.toHaveBeenCalled();
  });
});
