import { blobSource, filePathSource } from "@luma/media-core";
import { isLive } from "@luma/player-core";
import { describe, expect, it, vi } from "vitest";

import { IMAGE_ENGINE_ID, createImageEngine } from "./image-engine";

function defineImageDimensions(img: HTMLImageElement, width: number, height: number): void {
  Object.defineProperty(img, "naturalWidth", { configurable: true, value: width });
  Object.defineProperty(img, "naturalHeight", { configurable: true, value: height });
}

describe("ImagePlaybackEngine", () => {
  it("loads a blob image, reports finite non-live ready state, and exposes image dimensions", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:luma-img-1");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    try {
      const img = document.createElement("img");
      defineImageDimensions(img, 1920, 1080);

      const engine = createImageEngine({ element: img });
      const events: string[] = [];
      engine.subscribe((event) => {
        events.push(event.type);
      });

      const source = blobSource(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), {
        origin: "drop",
        displayName: "photo.png",
        mimeType: "image/png",
      });

      await engine.load(source);
      expect(engine.getState().status).toBe("loading");
      expect(img.src).toBe("blob:luma-img-1");

      img.dispatchEvent(new Event("load"));

      const state = engine.getState();
      expect(state.status).toBe("ready");
      expect(isLive(state)).toBe(false);
      expect(engine.getCapabilities().id).toBe(IMAGE_ENGINE_ID);
      expect(events).toContain("media-loaded");

      const tracks = engine.getTracks();
      expect(tracks.video).toHaveLength(1);
      expect(tracks.video[0]).toMatchObject({
        codec: "PNG",
        width: 1920,
        height: 1080,
      });

      // Transport controls are safe no-ops on still images.
      await expect(engine.play()).resolves.toBeUndefined();
      await expect(engine.pause()).resolves.toBeUndefined();
      await expect(engine.seek(0.5)).resolves.toBeUndefined();
      await expect(engine.setVolume(0.5)).resolves.toBeUndefined();
      await expect(engine.setMuted(true)).resolves.toBeUndefined();
      await expect(engine.setRate(1.5)).resolves.toBeUndefined();

      await engine.destroy();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:luma-img-1");
      expect(img.hasAttribute("src")).toBe(false);
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });

  it("resolves local file paths via resolveLocalSource and reports decode errors cleanly", async () => {
    const img = document.createElement("img");
    const resolveLocalSource = vi.fn(async () => "luma://localhost/media/test-token");
    const engine = createImageEngine({ element: img, resolveLocalSource });

    const source = filePathSource("/pictures/cover.webp", { origin: "picker" });
    await engine.load(source);
    expect(resolveLocalSource).toHaveBeenCalledTimes(1);
    expect(img.src).toBe("luma://localhost/media/test-token");

    img.dispatchEvent(new Event("error"));
    expect(engine.getState().status).toBe("error");

    await engine.destroy();
  });
});
