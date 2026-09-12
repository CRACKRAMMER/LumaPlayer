import { Search, X } from "lucide-react";
import { useRef, type ComponentProps, type KeyboardEvent } from "react";

import { useControllableState } from "../../hooks/use-controllable-state";
import { cn } from "../../lib/cn";
import { IconButton } from "../button/icon-button";
import { inputControlClasses } from "./text-field";

export interface SearchFieldProps extends Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onChange" | "type"
> {
  /** The query. Omit it to let the field own its own. */
  value?: string;
  defaultValue?: string;
  /**
   * Called with the whole next query, for every keystroke and for a clear.
   *
   * The string rather than the event, unlike `TextField`: the value is what a
   * search field is *for*, it is what the clear button has to set, and every
   * caller would otherwise reach into `event.target.value` to get back to it.
   */
  onValueChange?: (value: string) => void;
  /**
   * The accessible name of the clear button.
   *
   * A default rather than a requirement, unlike `IconButton`'s, because the
   * words here do not depend on anything the caller knows: the button is always
   * in a search field and always clears it. It is a prop for the same reason
   * any string is — so an app that says "Reset the filter" can say that.
   */
  clearLabel?: string;
}

/**
 * A search input, with a glyph that says so and a button that empties it.
 *
 * The clear button is rendered only when there is something to clear, and only
 * on a field that is not disabled — a permanently visible button that usually
 * does nothing is a control a user has to check before trusting, and one that
 * works while the field it belongs to is inert is worse. Clicking it returns
 * focus to the input, because the alternative is that the button unmounts from
 * under the pointer and focus falls to `<body>`, leaving a keyboard user to find
 * their way back.
 *
 * Escape clears too, which is the gesture the browser's own search fields
 * accept; a caller that wants Escape for something else calls
 * `preventDefault()` in its own `onKeyDown`, and this component stands down.
 *
 * `className` styles the wrapper — the field as it is placed on the page, icon
 * and button included. The input inside it is full width, so sizing the wrapper
 * is how the input is sized.
 */
export function SearchField({
  className,
  value,
  defaultValue = "",
  onValueChange,
  clearLabel = "Clear search",
  disabled,
  onKeyDown,
  ref,
  ...props
}: SearchFieldProps) {
  const [current, setCurrent] = useControllableState({
    value,
    defaultValue,
    onChange: onValueChange,
  });
  const inputRef = useRef<HTMLInputElement>(null);

  // `ref` is a plain prop in React 19, so the caller's and this component's own
  // are merged by hand. A `useComposedRefs` helper would live in `lib/` and be
  // used exactly once, which is the point at which a shared abstraction starts
  // costing more than it saves.
  const setInputRef = (node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const clear = () => {
    setCurrent("");
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && current !== "") clear();
  };

  return (
    <div data-slot="search-field" className={cn("relative flex items-center", className)}>
      <Search
        aria-hidden="true"
        // `pointer-events-none` because the glyph sits over the input: without it
        // a click on the left end of the field hits the icon and never reaches
        // the text box the user is aiming at.
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-subtle"
      />
      <input
        type="search"
        data-slot="search-field-input"
        ref={setInputRef}
        disabled={disabled}
        value={current}
        onChange={(event) => setCurrent(event.target.value)}
        onKeyDown={handleKeyDown}
        className={cn(
          inputControlClasses,
          // Room for the icon on one side and the button on the other, each with
          // an 8px gap to the text.
          "pr-9 pl-9",
          // WebKit's own clear button would sit next to ours and do the same
          // thing twice, one of them unstyleable.
          "[&::-webkit-search-cancel-button]:appearance-none",
        )}
        {...props}
      />
      {/* Not while disabled: the button is a sibling of the input, not inside
          it, so `disabled` on the input does not reach it — a live clear button
          over an inert field is a control that looks like it does nothing and
          then changes the query. */}
      {current !== "" && !disabled && (
        <IconButton
          icon={X}
          size="sm"
          aria-label={clearLabel}
          onClick={clear}
          className="absolute top-1/2 right-1 -translate-y-1/2"
        />
      )}
    </div>
  );
}
