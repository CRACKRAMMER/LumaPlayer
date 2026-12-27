import { describe, expect, it, vi } from "vitest";

import { fileHandleSource, filePathSource, isMediaError } from "@luma/media-core";
import type { LocalFolderAccessContract } from "@luma/platform";
import { createMemoryPlatformAdapter } from "@luma/platform/memory";

import {
  createWebLocalSourceResolver,
  isFolderPermissionPromptError,
  replayableFileHandles,
} from "./web-local-source";

function buildPlatformWithFolders(
  overrides: Partial<LocalFolderAccessContract> = {},
) {
  const localFolders: LocalFolderAccessContract = {
    persistsHandles: true,
    ready: vi.fn(async () => {}),
    accessState: vi.fn(async () => "missing" as const),
    requestAccess: vi.fn(async () => false),
    resolveFile: vi.fn(async () => undefined),
    forget: vi.fn(async () => {}),
    ...overrides,
  };
  return {
    ...createMemoryPlatformAdapter(),
    kind: "web" as const,
    localFolders,
  };
}

describe("createWebLocalSourceResolver", () => {
  it("checks granted handles once and preserves prompts without requesting permission", async () => {
    const requestFileHandleAccess = vi.fn(async () => false);
    const resolveFileHandle = vi.fn(async (id: string) => {
      if (id === "expired") throw new DOMException("Picker URI expired", "NotFoundError");
      return id === "readable" ? new File(["sample"], "clip.mp4") : undefined;
    });
    const platform = buildPlatformWithFolders({
      fileHandleAccessState: async (id) =>
        id === "prompt" || id === "denied" || id === "missing" ? id : "granted",
      requestFileHandleAccess,
      resolveFileHandle,
    });
    const ids = ["readable", "expired", "prompt", "denied", "missing", "moved", "readable"];
    expect(await replayableFileHandles(platform, ids)).toEqual(new Set(["readable", "prompt"]));
    expect(resolveFileHandle).toHaveBeenCalledTimes(3);
    expect(requestFileHandleAccess).not.toHaveBeenCalled();
  });

  it("returns undefined for non-FSA local file paths when no handle matches", async () => {
    const resolver = createWebLocalSourceResolver(buildPlatformWithFolders());
    expect(await resolver(filePathSource("/movies/a.mp4", { origin: "library" }))).toBeUndefined();
  });

  it("resolves a File object directly when folder access is granted", async () => {
    const file = new File(["demo"], "clip.mp4", { type: "video/mp4" });
    const platform = buildPlatformWithFolders({
      resolveFile: vi.fn(async () => file),
    });
    const resolver = createWebLocalSourceResolver(platform);
    const source = filePathSource("/@luma-fsa/Movies/clip.mp4", { origin: "library" });

    expect(await resolver(source)).toBe(file);
  });

  it("throws a typed retryable permission MediaError when handle needs a user gesture", async () => {
    const platform = buildPlatformWithFolders({
      accessState: vi.fn(async () => "prompt" as const),
    });
    const resolver = createWebLocalSourceResolver(platform);
    const source = filePathSource("/@luma-fsa/Movies/clip.mp4", { origin: "library" });

    let caught: unknown;
    try {
      await resolver(source);
    } catch (error) {
      caught = error;
    }

    expect(isFolderPermissionPromptError(caught)).toBe(true);
    expect(isMediaError(caught) && caught.retryable).toBe(true);
    expect(isMediaError(caught) && caught.details?.["location"]).toBe("/@luma-fsa/Movies/clip.mp4");
  });

  it("throws a non-retryable permission error when denied and file-not-found when missing", async () => {
    const deniedResolver = createWebLocalSourceResolver(
      buildPlatformWithFolders({ accessState: vi.fn(async () => "denied" as const) }),
    );
    await expect(
      deniedResolver(filePathSource("/@luma-fsa/Movies/clip.mp4", { origin: "library" })),
    ).rejects.toMatchObject({ kind: "permission", retryable: false });

    const missingResolver = createWebLocalSourceResolver(
      buildPlatformWithFolders({ accessState: vi.fn(async () => "missing" as const) }),
    );
    await expect(
      missingResolver(filePathSource("/@luma-fsa/Movies/clip.mp4", { origin: "library" })),
    ).rejects.toMatchObject({ kind: "file-not-found", retryable: false });
  });

  it("checks accessState before resolveFile and recovers persisted single-file handles", async () => {
    const resolveFile = vi.fn(async () => new File(["demo"], "clip.mp4"));
    const platform = buildPlatformWithFolders({
      accessState: vi.fn(async () => "prompt" as const),
      resolveFile,
      fileHandleAccessState: vi.fn(async () => "prompt" as const),
    });
    const resolver = createWebLocalSourceResolver(platform);

    await expect(
      resolver(filePathSource("/@luma-fsa/Movies/clip.mp4", { origin: "library" })),
    ).rejects.toMatchObject({ kind: "permission", retryable: true });
    expect(resolveFile).not.toHaveBeenCalled();

    const handleSrc = fileHandleSource(
      { kind: "file", name: "single.mp4", getFile: async () => new File([], "single.mp4") },
      { id: "handle:test-1", origin: "picker" },
    );
    await expect(resolver(handleSrc)).rejects.toMatchObject({
      kind: "permission",
      retryable: true,
      details: { handleId: "handle:test-1" },
    });
  });
});
