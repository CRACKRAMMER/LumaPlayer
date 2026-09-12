import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * `useLayoutEffect` in a browser, `useEffect` where there is no DOM.
 *
 * Both sync refs, and the difference is when: a layout effect runs after React
 * has mutated the DOM and *before* the browser paints, a passive effect after.
 * Refs read by an event handler must be current by the time a user can click
 * anything, and the paint is the earliest that is possible — so the layout
 * effect is the correct one, and the passive fallback exists only because a
 * layout effect on the server warns.
 */
const useSyncedLayoutEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;

export interface ControllableStateOptions<T> {
  /**
   * The controlled value. Omitted means uncontrolled — not "controlled and
   * currently undefined", which is why the caller must decide up front and stay
   * decided. See the warning below.
   *
   * Optional rather than `T | undefined`, because this is the shape a
   * component's own props take: `value?: number` on a `<Slider>` is how a caller
   * says "I am not controlling this", and requiring them to write
   * `value={undefined}` to say it would be a worse API for no gain.
   */
  value?: T;
  /** The value to start from when uncontrolled. */
  defaultValue: T;
  /** Called with the next value, whether or not the component owns its state. */
  onChange?: (next: T) => void;
}

/**
 * State that the component owns until the caller takes it over.
 *
 * The controlled/uncontrolled split is the same in every interactive component
 * in this package — a slider, a switch, a text field, a dialog's open state —
 * and getting it right is four problems, not one:
 *
 *  1. **Deciding who wins.** When `value` is passed, the prop is the truth and
 *     internal state is ignored; the component renders what it was given even if
 *     that means ignoring a click the user just made.
 *  2. **Still reporting.** `onChange` fires in both modes. A controlled caller
 *     that forgets to update the prop gets a component that visibly does not
 *     move — correct, and the reason the warning below exists.
 *  3. **Functional updates.** `setValue((previous) => ...)` needs the *current*
 *     value, which in controlled mode is the prop rather than anything this hook
 *     remembers. Read from a ref so the callback stays stable.
 *  4. **Not lying about identity.** The setter is `useCallback`-stable, so a
 *     component passing it into a `useEffect` dependency array does not
 *     re-subscribe on every render.
 *
 * A shared hook rather than a shared copy: the alternative is four subtly
 * different answers to "what happens if the caller changes `value` mid-drag",
 * and the bugs that follow are the kind that only appear in one component.
 *
 * Everything the stable setter reads is kept in a ref, and every ref is written
 * in a layout effect rather than during render. Writing `ref.current` while
 * rendering is what `react-hooks/refs` objects to, and it is right to: a render
 * can be thrown away or replayed, and a value written to a ref on the way past
 * has no defined relationship to the tree that eventually commits.
 */
export function useControllableState<T>({
  value,
  defaultValue,
  onChange,
}: ControllableStateOptions<T>): [T, (next: T | ((previous: T) => T)) => void] {
  const [internal, setInternal] = useState<T>(defaultValue);
  const isControlled = value !== undefined;
  const current = isControlled ? value : internal;

  // The current value, for the functional form of the setter. A ref rather than
  // a dependency, because the setter is handed to consumers and to effects, and
  // one that changes identity every render is a subscription that never stays
  // put.
  const currentRef = useRef(current);
  const onChangeRef = useRef(onChange);
  const isControlledRef = useRef(isControlled);

  // No dependency array: these must track every render, which is the point.
  useSyncedLayoutEffect(() => {
    currentRef.current = current;
    onChangeRef.current = onChange;
    isControlledRef.current = isControlled;
  });

  useModeChangeWarning(isControlled);

  const setValue = useCallback(
    (next: T | ((previous: T) => T)) => {
      const resolved =
        typeof next === "function" ? (next as (previous: T) => T)(currentRef.current) : next;

      // Uncontrolled, this is the whole of it. Controlled, the caller's
      // `onChange` is the only way the value can change, and calling it is the
      // component's entire obligation.
      if (!isControlledRef.current) setInternal(resolved);
      onChangeRef.current?.(resolved);
    },
    // Deliberately empty: everything it reads comes from a ref, so the setter is
    // created once and never changes identity.
    [],
  );

  return [current, setValue];
}

/**
 * Warn, once per component, when the mode changes.
 *
 * React's warning for a controlled `<input>` covers the same ground, and this is
 * the same bug: a component that was uncontrolled and becomes controlled loses
 * whatever the user had done to it, and one that goes the other way freezes,
 * because its state stopped being read. Neither is a crash, and both are
 * reported as "the slider stopped working".
 *
 * A `console.error` rather than a thrown exception: this is a programming
 * mistake in a caller, and the component still renders. Breaking the page to
 * report it would be worse than the bug.
 */
function useModeChangeWarning(isControlled: boolean): void {
  const previous = useRef(isControlled);
  const warned = useRef(false);

  useSyncedLayoutEffect(() => {
    if (previous.current !== isControlled && !warned.current) {
      warned.current = true;
      console.error(
        "A component changed between controlled and uncontrolled. Decide once: " +
          "pass a value for the whole lifetime, or pass none.",
      );
    }
    previous.current = isControlled;
  }, [isControlled]);
}
