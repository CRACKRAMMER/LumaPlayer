/**
 * Mounting, shared by both entry points.
 */

import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";
import { detectDefaultLocale } from "./lib/i18n";
import type { LumaSession } from "./lib/session";

/** The element every Luma HTML entry point provides. */
export const ROOT_ELEMENT_ID = "root";

interface ErrorBoundaryState {
  readonly error: Error | undefined;
}

class AppErrorBoundary extends Component<
  { readonly children: ReactNode; readonly onReset?: () => void },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { error: undefined };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details stay local to the fallback UI; never log raw paths or URLs.
  }

  override render(): ReactNode {
    if (this.state.error === undefined) {
      return this.props.children;
    }

    const zh = detectDefaultLocale() === "zh-CN";
    return (
      <div
        role="alert"
        className="flex min-h-dvh items-center justify-center bg-background p-6 text-text"
      >
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-6">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-text">
              {zh ? "界面遇到意外错误" : "Something went wrong"}
            </h1>
            <p className="text-sm text-text-muted">
              {zh
                ? "您可以尝试恢复当前视图或重新加载应用，您的媒体库数据不会丢失。"
                : "You can retry rendering this view or reload the app. Your library data is safe."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: undefined });
                this.props.onReset?.();
              }}
              className="inline-flex h-10 items-center justify-center rounded-control bg-accent px-4 text-sm font-medium text-accent-foreground"
            >
              {zh ? "尝试恢复" : "Try again"}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-10 items-center justify-center rounded-control border border-border bg-surface-elevated px-4 text-sm font-medium text-text"
            >
              {zh ? "重新加载" : "Reload"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export function mount(
  session: LumaSession,
  container: HTMLElement | null = document.getElementById(ROOT_ELEMENT_ID),
): void {
  if (container === null) {
    throw new Error(`Luma needs an element with id "${ROOT_ELEMENT_ID}" to mount into.`);
  }

  createRoot(container).render(
    <StrictMode>
      <AppErrorBoundary>
        <App session={session} />
      </AppErrorBoundary>
    </StrictMode>,
  );
}
