/**
 * The Tauri entry point for desktop and Android.
 */

import { createDesktopPlatformAdapter, createLocalSourceResolver } from "@luma/platform/desktop";
import {
  createSession,
  createWebLocalSourceResolver,
  mount,
  ROOT_ELEMENT_ID,
} from "@luma/web";

import "./styles.css";

function renderStartupFailure(error: unknown): void {
  const container = document.getElementById(ROOT_ELEMENT_ID);
  if (container === null) return;
  const zh = (navigator.language || "").toLowerCase().startsWith("zh");

  const wrapper = document.createElement("div");
  wrapper.setAttribute("role", "alert");
  wrapper.className =
    "flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-6 text-center text-text";

  const card = document.createElement("div");
  card.className =
    "w-full max-w-md space-y-3 rounded-2xl border border-border bg-surface p-6 text-start";

  const title = document.createElement("h1");
  title.className = "text-lg font-semibold text-text";
  title.textContent = zh ? "无法启动 Luma" : "Luma could not start";

  const message = document.createElement("p");
  message.className = "text-sm text-text-muted";
  message.textContent =
    error instanceof Error && error.message.trim() !== ""
      ? error.message
      : zh
        ? "桌面运行环境初始化失败，请重试。"
        : "The desktop runtime failed to initialise. Please try restarting.";

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className =
    "inline-flex h-10 items-center justify-center rounded-control bg-accent-solid px-4 text-sm font-medium text-accent-solid-foreground";
  retry.textContent = zh ? "重新加载" : "Reload";
  retry.addEventListener("click", () => {
    window.location.reload();
  });

  card.append(title, message, retry);
  wrapper.append(card);
  container.replaceChildren(wrapper);
}

function attachLifecycleHooks(session: ReturnType<typeof createSession>): void {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void session.player.controller.flushCurrentProgress();
    }
  });
  window.addEventListener("pagehide", (event) => {
    void session.player.controller.flushCurrentProgress();
    if (!event.persisted) {
      void session.dispose();
    }
  });
}

async function main(): Promise<void> {
  if (/android/i.test(navigator.userAgent)) {
    const { createWebPlatformAdapter } = await import("@luma/platform/web");
    const platform = {
      ...createWebPlatformAdapter(),
      mobileWindow: {
        syncAppearance(dark: boolean, immersive: boolean) {
          // The host accepts only these four messages from its own main frame.
          // Older WebViews still get the in-page fullscreen layout.
          const host = (window as Window & { lumaBars?: { postMessage(value: string): void } }).lumaBars;
          host?.postMessage(`${dark ? "dark" : "light"}-${immersive ? "player" : "app"}`);
        },
      },
    };
    const session = createSession({
      platform,
      resolveLocalSource: createWebLocalSourceResolver(platform),
    });
    attachLifecycleHooks(session);
    mount(session);
    return;
  }

  const platform = await createDesktopPlatformAdapter();
  const session = createSession({
    platform,
    resolveLocalSource: createLocalSourceResolver(),
  });
  attachLifecycleHooks(session);

  mount(session);
}

void main().catch((error: unknown) => {
  renderStartupFailure(error);
});
