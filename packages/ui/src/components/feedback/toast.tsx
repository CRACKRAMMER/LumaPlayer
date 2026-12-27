import { CircleAlert, CircleCheck, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";

export type ToastVariant = "info" | "success" | "warning" | "danger";

const VARIANT_GLYPH: Record<ToastVariant, LucideIcon> = {
  info: Info,
  success: CircleCheck,
  warning: CircleAlert,
  danger: TriangleAlert,
};

/**
 * The variant's colour goes on the glyph and nowhere else.
 *
 * "Warning" printed in amber is a sentence that has to pass a text-contrast
 * budget the amber was not chosen for, and it makes the colour the only signal
 * for a reader who cannot see it. The glyph's outline carries the urgency; the
 * words carry everything else.
 */
const VARIANT_TONE: Record<ToastVariant, string> = {
  info: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

/** How long a toast waits before dismissing itself. */
export const DEFAULT_TOAST_DURATION = 5_000;

/**
 * How many toasts are shown at once.
 *
 * Four is a judgement, not a measurement: it is the most that fits above a
 * player's control bar on a laptop without covering the thing being described,
 * and the fifth simultaneous notification is a signal that the app is talking
 * over itself.
 */
export const DEFAULT_TOAST_LIMIT = 4;

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastOptions {
  /**
   * A stable identity for this message.
   *
   * Supplied, a second push with the same id *replaces* the first in place, for
   * a job that reports progress or a message that gets more specific; omitted,
   * every push is a new toast.
   */
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  variant?: ToastVariant;
  /** Optional inline action button (e.g. Undo). Clicking it also dismisses the toast. */
  action?: ToastAction;
  /**
   * Milliseconds before it dismisses itself. A non-finite or non-positive value
   * means **never** — a toast for an error the user has to acknowledge, or one
   * whose work is still running.
   */
  duration?: number;
}

export interface ToastProps extends Omit<ComponentProps<"div">, "title">, ToastOptions {
  /**
   * The queue's control over this toast. Omitted, the toast dismisses itself
   * and the caller finds out through `onOpenChange`.
   */
  open?: boolean;
  /** Whether it starts visible. Defaults to true — a mounted toast is shown. */
  defaultOpen?: boolean;
  /** Called with `false` whenever the toast is dismissed, by any route. */
  onOpenChange?: (open: boolean) => void;
  /** The close button's accessible name. */
  dismissLabel?: string;
}

/**
 * One notification.
 *
 * **It owns its own countdown.** Hovering or focusing it pauses the timer and
 * leaving or blurring resumes it with the time that was left, so a toast cannot
 * expire while the user is reading it — and the pointer resting on a toast
 * cannot be read as "dismissed it and it came back". Focus counts as much as
 * hover: the close button is the keyboard's way out, and a timer that keeps
 * running while a user tabs towards it takes the target away mid-reach.
 *
 * **It does not animate its exit, and nothing here waits on a transition.**
 * `--motion-*` collapses to 1ms under `prefers-reduced-motion` and a 1ms
 * transition still fires `transitionend` — but a 0s one never does, and so does
 * a transition suppressed by a `display: none` ancestor, a user stylesheet, or
 * an element whose styles never got applied at all. A toast that waits for
 * `transitionend` before unmounting is a toast that is still on screen an hour
 * later in one of those cases, and this is not a component where "usually
 * works" is good enough. Removal is timed by the same clock that decided to
 * remove it.
 */
export function Toast({
  title,
  description,
  variant = "info",
  action,
  duration = DEFAULT_TOAST_DURATION,
  open: openProp,
  defaultOpen = true,
  onOpenChange,
  dismissLabel = "Dismiss notification",
  className,
  ...props
}: ToastProps) {
  const [open, setOpen] = useControllableState({
    value: openProp,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  const titleId = useId();
  const remaining = useRef(duration);

  // A new duration restarts the countdown at the new length rather than
  // leaving whichever of the two was shorter in charge.
  useEffect(() => {
    remaining.current = duration;
  }, [duration]);

  useEffect(() => {
    if (!open || paused) return;
    if (!Number.isFinite(duration) || duration <= 0) return;

    const startedAt = Date.now();
    const timer = setTimeout(() => setOpen(false), remaining.current);

    // The cleanup is where the pause happens: React runs it when `paused`
    // flips, which is exactly when the clock should stop — and again on
    // unmount, which is the only thing that stops a timer for a toast that was
    // pushed off the end of the queue while it was still counting.
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - startedAt;
    };
  }, [open, paused, duration, setOpen]);

  if (!open) return null;

  const Glyph = VARIANT_GLYPH[variant];

  return (
    <div
      data-slot="toast"
      data-variant={variant}
      // A named container, so a reader that lands in the queue hears which
      // notification they are in rather than an anonymous group.
      role="group"
      aria-labelledby={titleId}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        // Moving focus between two things *inside* the toast is not the user
        // leaving it; blur fires on the way past.
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Escape means "get rid of the thing I am in", and the toast is the
        // innermost thing — a dialog or a command palette behind it should not
        // also close because the user dismissed a notification.
        event.stopPropagation();
        setOpen(false);
      }}
      className={cn(
        "pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-panel border border-border bg-surface-elevated p-3 text-sm text-text",
        className,
      )}
      {...props}
    >
      <Glyph aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", VARIANT_TONE[variant])} />

      <div className="min-w-0 flex-1">
        <p id={titleId} className="font-medium">
          {title}
        </p>
        {description ? <p className="mt-0.5 text-text-muted">{description}</p> : null}
        {action ? (
          <button
            type="button"
            onClick={() => {
              action.onClick();
              setOpen(false);
            }}
            className={cn(
              "mt-1.5 inline-flex min-h-8 items-center rounded-control border border-border bg-surface px-2.5 py-1 text-xs font-medium text-accent",
              "transition-colors duration-(--motion-fast) hover:bg-surface-hover",
              "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            )}
          >
            {action.label}
          </button>
        ) : null}
      </div>

      <button
        type="button"
        aria-label={dismissLabel}
        onClick={() => setOpen(false)}
        className={cn(
          "-my-1 -mr-1 inline-flex shrink-0 items-center justify-center rounded-control p-1 text-text-subtle",
          "[@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11",
          "transition-colors duration-(--motion-fast)",
          "hover:bg-surface-hover hover:text-text",
          "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        )}
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

export type ToastViewportProps = ComponentProps<"div">;

/**
 * The live region the queue announces through.
 *
 * Three details are load-bearing, and each of them is a way this goes wrong
 * that no visual test would catch:
 *
 * **It is mounted from the first render and stays mounted when the queue is
 * empty.** A screen reader only announces changes to a region it is already
 * watching. A region that arrives in the same commit as its first message is,
 * to several readers, a region that has always said that — and the first toast
 * after a quiet period is the one nobody hears. This is also why the provider
 * renders it unconditionally rather than only when there is something to show.
 *
 * **One region, `aria-atomic="false"`, and no `role="status"` on the toasts.**
 * Atomicity — which `role="status"` implies — makes every mutation re-read the
 * *entire* region, so a second toast makes the reader recite the first one
 * again, and any text that changes inside a toast (a job reporting progress)
 * re-announces it. Adding a toast is the relevant change, and additions are
 * what an atomicity-free region announces.
 *
 * **`polite`.** An assertive region interrupts whatever the reader was in the
 * middle of, and in a media player that is often the timeline the user is
 * scrubbing. A one-sentence delay is the better failure.
 *
 * `pointer-events-none` because the region is a fixed rectangle in the corner
 * of the screen: without it, an empty queue would silently swallow clicks on
 * whatever is underneath.
 */
export function ToastViewport({ className, ...props }: ToastViewportProps) {
  return (
    <div
      data-slot="toast-viewport"
      aria-live="polite"
      aria-atomic="false"
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4",
        "sm:items-end",
        className,
      )}
      {...props}
    />
  );
}

interface ToastQueueEntry extends ToastOptions {
  id: string;
}

export interface ToastQueue {
  /**
   * Raise a toast. Returns its id, which `dismiss` takes.
   *
   * A string is shorthand for `{ title }`, because most toasts are one line and
   * the common call should not need an object literal around it.
   */
  toast: (options: ToastOptions | string) => string;
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

const ToastQueueContext = createContext<ToastQueue | null>(null);

export interface ToastProviderProps {
  children?: ReactNode;
  /** The default countdown, for toasts that do not set their own. */
  duration?: number;
  /** How many toasts stay on screen. Extra ones push the oldest out. */
  limit?: number;
  /** The close button's accessible name, for every toast in this queue. */
  dismissLabel?: string;
  /**
   * Classes for the viewport element — the escape hatch for an app whose
   * layout cannot take a `fixed` corner.
   */
  viewportClassName?: string;
}

/**
 * The queue, and the place a caller mounts it.
 *
 * ## How to mount it
 *
 * Once, near the root, wrapping the tree:
 *
 * ```tsx
 * <ToastProvider>
 *   <App />
 * </ToastProvider>
 * ```
 *
 * Then `const { toast } = useToast()` anywhere below it, and
 * `toast({ title: "Import finished", variant: "success" })`.
 *
 * ## Why a provider and not a module-level queue
 *
 * The `toast("…")` call from anywhere, including from a non-React module, is
 * the ergonomic shape — it is what the popular toast libraries offer, and this
 * is not it. A module-level queue is global mutable state inside a design
 * system, and this package is required to be liftable into an unrelated React
 * app: importing it must not create a singleton, two providers must not share a
 * queue, and a test that mounts one must not be able to leak a toast into
 * another. So the queue lives in the provider, and the viewport is rendered by
 * the provider rather than portalled by it — one element to mount, no
 * assumption about `document.body`, and no portal to tear down.
 *
 * The cost is real and worth stating: a toast can only be raised from inside the
 * React tree. An app that needs to raise one from a fetch interceptor or an
 * event listener keeps its own module-level reference to the `toast` function —
 * the same escape hatch, moved out of the design system and into the app that
 * actually knows whether it needs one.
 *
 * ## The queue is bounded
 *
 * Past `limit`, the *oldest* toast is dropped. Refusing the newest would
 * discard the feedback for the thing the user just did, and holding them all
 * would grow without bound on a screen that is erroring in a loop — the oldest
 * is both the one that has had the longest to be read and the one furthest from
 * the action that caused it.
 */
export function ToastProvider({
  children,
  duration = DEFAULT_TOAST_DURATION,
  limit = DEFAULT_TOAST_LIMIT,
  dismissLabel,
  viewportClassName,
}: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastQueueEntry[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const dismissAll = useCallback(() => setToasts([]), []);

  const toast = useCallback(
    (options: ToastOptions | string) => {
      const next = typeof options === "string" ? { title: options } : options;
      const id = next.id ?? `luma-toast-${++nextId.current}`;

      setToasts((current) => {
        // A repeated id replaces its toast in place: a job that reports its
        // progress must not leave four stale copies of itself in the queue.
        const rest = current.filter((entry) => entry.id !== id);
        const appended = [...rest, { ...next, id }];
        // `slice(-0)` is `slice(0)`, which returns everything — a limit of zero
        // has to be a case of its own rather than a number the arithmetic
        // absorbs.
        return limit > 0 ? appended.slice(-limit) : [];
      });

      return id;
    },
    [limit],
  );

  const queue = useMemo<ToastQueue>(
    () => ({ toast, dismiss, dismissAll }),
    [toast, dismiss, dismissAll],
  );

  return (
    <ToastQueueContext.Provider value={queue}>
      {children}
      <ToastViewport className={viewportClassName}>
        {toasts.map(({ id, duration: ownDuration, ...options }) => (
          <Toast
            key={id}
            {...options}
            duration={ownDuration ?? duration}
            dismissLabel={dismissLabel}
            onOpenChange={(open) => {
              if (!open) dismiss(id);
            }}
          />
        ))}
      </ToastViewport>
    </ToastQueueContext.Provider>
  );
}

/**
 * The queue, for a component under a `ToastProvider`.
 *
 * Throws rather than returning a no-op: a `toast()` that quietly does nothing
 * when the provider is missing is a notification that never arrives, in
 * production, with no error anywhere — which is the bug this message exists to
 * turn into a stack trace.
 */
export function useToast(): ToastQueue {
  const queue = useContext(ToastQueueContext);
  if (!queue) {
    throw new Error("useToast must be called from a component inside a <ToastProvider>.");
  }
  return queue;
}
