/**
 * Every token, as itself.
 *
 * The design system's whole claim is that a colour is a *name* and not a hex
 * value, and the only way to check that claim is to look at all of them at once
 * in both themes. So this section is exhaustive by design: every entry in
 * `TOKENS`, grouped the way the schema groups them, with the group's own summary
 * beside it.
 *
 * ## Why the swatch reads the custom property rather than the schema
 *
 * `background: var(--color-surface)` is what the stylesheet resolves; the hex
 * printed underneath comes from the schema. If those two ever disagree — a
 * `tokens.css` that was not regenerated after a schema edit — the swatch and its
 * own label disagree *visibly*, in the one place a person is looking. A swatch
 * painted from the schema's string would show the intended colour and hide
 * exactly that bug.
 *
 * ## Why the light and dark halves are forced subtrees
 *
 * The dark selector matches any element, not only `:root`, so `data-theme="dark"`
 * on a wrapper themes everything inside it. That is what makes a side-by-side
 * comparison possible on one screen — and it is also a demonstration of the
 * scoping rule, which is easy to state and hard to believe until you see it.
 */

import { TOKENS, TOKEN_GROUPS, TOKEN_GROUP_META, TOKEN_NAMES, tokenValue } from "@luma/tokens";
import type { TokenName } from "@luma/tokens";

import { Section } from "../components/specimen";

/** The two themes, in the order a page reads them. */
const THEMES = ["light", "dark"] as const;

export function TokensSection() {
  return (
    <Section
      title="Design tokens"
      summary="Colour, radius, control height and motion — every value the rest of the interface is allowed to name. Nothing downstream hardcodes a colour; the tokens are the vocabulary, and a component that reaches past them for a raw value is a value nothing measures."
    >
      {TOKEN_GROUPS.map((group) => {
        const meta = TOKEN_GROUP_META[group];
        const names = TOKEN_NAMES.filter((name) => TOKENS[name].group === group);
        if (names.length === 0) return null;

        return (
          // A group is a subheading rather than a nested `Section`: the page
          // already has one `h2`, and eight more at the same level would say
          // these are eight independent pages.
          <div key={group} className="flex flex-col gap-4">
            <header className="flex flex-col gap-1">
              <h3 className="text-base font-semibold">{meta.title}</h3>
              <p className="max-w-3xl text-sm text-text-muted">{meta.summary}</p>
            </header>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {names.map((name) => (
                <TokenCard key={name} name={name} />
              ))}
            </div>
          </div>
        );
      })}
    </Section>
  );
}

function TokenCard({ name }: { readonly name: TokenName }) {
  const token = TOKENS[name];

  return (
    <article className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
      <code className="font-mono text-xs break-all">{name}</code>

      {token.kind === "themed" ? (
        <div className="flex gap-2">
          {THEMES.map((theme) => (
            // The wrapper is what forces the theme; the swatch inside resolves
            // `var()` against it, exactly as a real subtree would.
            <div
              key={theme}
              data-theme={theme}
              className="flex flex-1 flex-col gap-1 rounded-md border border-border bg-background p-2"
            >
              <div
                className="h-10 w-full rounded border border-border/60"
                style={{ background: `var(${name})` }}
              />
              <span className="text-[10px] tracking-wide text-text-muted uppercase">{theme}</span>
              <code className="font-mono text-[10px] text-text-muted">{tokenValue(token, theme)}</code>
            </div>
          ))}
        </div>
      ) : (
        <StaticPreview name={name} value={token.value} />
      )}

      <p className="text-xs text-text-muted">{token.description}</p>
      <details className="text-xs text-text-muted">
        <summary className="cursor-pointer select-none">Why this value</summary>
        <p className="mt-1">{token.rationale}</p>
      </details>
    </article>
  );
}

/**
 * A static token, shown doing its job.
 *
 * A radius, a height and a duration are all invisible as text — `0.5rem` beside
 * a paragraph says nothing about what a half-rem corner looks like on a panel
 * this size. Each gets the smallest drawing that makes it legible.
 */
function StaticPreview({ name, value }: { readonly name: TokenName; readonly value: string }) {

  if (name.startsWith("--radius")) {
    return (
      <div className="flex items-center gap-3">
        <div
          className="size-12 border-2 border-accent bg-accent/15"
          style={{ borderRadius: `var(${name})` }}
        />
        <code className="font-mono text-xs">{value}</code>
      </div>
    );
  }

  if (name.startsWith("--control")) {
    return (
      <div className="flex items-center gap-3">
        <div className="w-20 rounded-md bg-accent/15 ring-1 ring-accent" style={{ height: value }} />
        <code className="font-mono text-xs">{value}</code>
      </div>
    );
  }

  if (name.startsWith("--motion")) {
    return <MotionPreview name={name} value={value} />;
  }

  return <code className="font-mono text-xs">{value}</code>;
}

/**
 * A hover-driven transition, at the token's own duration.
 *
 * The only way to see a duration is to watch something move, and the only honest
 * way to show *this* duration is to let the stylesheet's own value drive it —
 * so the transition reads `var(--motion-*)` rather than the string beside it.
 * Hovering the box also respects `prefers-reduced-motion`, because the token is
 * what the reduced-motion block overrides.
 */
function MotionPreview({ name, value }: { readonly name: TokenName; readonly value: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="group w-32 rounded-md border border-border bg-background p-2">
        <div
          className="h-4 w-8 rounded bg-accent transition-[width] ease-out group-hover:w-full"
          style={{ transitionDuration: `var(${name})` }}
        />
      </div>
      <code className="font-mono text-xs">{value}</code>
    </div>
  );
}
