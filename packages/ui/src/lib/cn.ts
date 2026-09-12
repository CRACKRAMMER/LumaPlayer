import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Join class names, with later Tailwind utilities beating earlier ones.
 *
 * The reason this exists rather than `clsx` alone is the `className` prop. A
 * component has default classes and a caller has an override, and the two are
 * concatenated — at which point which one wins is decided by their order in the
 * stylesheet, *not* their order in the string. `px-4 px-6` is not "px-6 wins";
 * it is whatever Tailwind happened to emit. `twMerge` resolves the conflict in
 * the string so the caller's intent is the one that survives:
 *
 *     cn("px-4 text-text-muted", props.className)
 *
 * That is a contract worth a dependency, because the alternative is every
 * consumer discovering that overriding a component's padding requires knowing
 * Tailwind's internal rule order.
 *
 * Conditionals go through `clsx` — `false`, `undefined` and `null` are dropped,
 * so `cn("base", isActive && "active")` needs no `&&` guard of its own. Objects
 * and arrays are accepted too, since `clsx` supports them and refusing them here
 * would only push the same call one line up.
 *
 * Note what it merges on: the *property prefix*, not the value. That is what
 * makes it work for Luma's non-Tailwind tokens too — `h-(--control-height-sm)`
 * and `h-(--control-height-lg)` conflict because they are both heights, and the
 * later one wins even though `twMerge` has never heard of either variable. The
 * limit is the other direction: two utilities that set the same property through
 * different Tailwind *namespaces* are merged, and two that set genuinely
 * different properties are not, which is exactly what you want and occasionally
 * not what you meant.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
