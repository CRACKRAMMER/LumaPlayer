import { describe, expect, it } from "vitest";

import { cn } from "./cn";

/**
 * `cn` is used by every component in the package, so its behaviour is the
 * behaviour of every `className` prop. The assertions here are about the two
 * halves doing their jobs: `clsx` deciding what is present, `twMerge` deciding
 * what wins.
 */
describe("cn", () => {
  it("joins what is present and drops what is not", () => {
    expect(cn("a", "b")).toBe("a b");
    expect(cn("a", false, undefined, null, "", "b")).toBe("a b");
  });

  it("accepts the conditional forms clsx accepts", () => {
    expect(cn(["a", "b"], { c: true, d: false })).toBe("a b c");

    // Through a variable rather than written literally: `undefined && "never"`
    // is a constant expression, so both the linter and the compiler reject it —
    // correctly, since it is dead code. The pattern being tested is the one that
    // appears in components, where the left-hand side is a real condition.
    const absent: string | undefined = undefined;
    expect(cn("base", absent && "never")).toBe("base");
  });

  it("lets a later Tailwind utility beat an earlier one of the same kind", () => {
    // The whole point: the caller's `className` is appended, so it wins — and it
    // wins because `twMerge` removed the loser, not because of rule order.
    expect(cn("px-4", "px-6")).toBe("px-6");
    expect(cn("text-text-muted", "text-text-subtle")).toBe("text-text-subtle");
  });

  it("keeps utilities that only look like conflicts", () => {
    // Different axes, so both belong. A merge that dropped `mt-2` here would be
    // silently deleting layout.
    expect(cn("px-4 py-2 mt-2")).toBe("px-4 py-2 mt-2");
    expect(cn("bg-surface", "text-text")).toBe("bg-surface text-text");
  });

  it("merges on the property, so Luma's own tokens merge too", () => {
    // `--control-height-*` is not a Tailwind token and `twMerge` has never heard
    // of it. It still resolves the conflict, because the two classes are both
    // heights — which is the property that decides, not the value.
    expect(cn("h-(--control-height-sm)", "h-(--control-height-lg)")).toBe(
      "h-(--control-height-lg)",
    );
  });

  it("returns an empty string rather than undefined when given nothing", () => {
    // Components interpolate this into template literals; `undefined` there
    // becomes the literal text "undefined" in the class attribute.
    expect(cn()).toBe("");
  });
});
