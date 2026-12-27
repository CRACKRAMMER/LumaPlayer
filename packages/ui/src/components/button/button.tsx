import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn";

/**
 * The variant recipe, kept outside the component so it is usable without React.
 *
 * That matters for `IconButton` and for the media controls, which need the same
 * recipe on a button that also carries a slider or a menu trigger, and it
 * matters for tests: a variant can be asserted against the classes it produces
 * without rendering anything.
 *
 * `focus-visible`, never `focus`. A ring on every click tells a mouse user
 * nothing and adds noise to a control they are already looking at; on a keyboard
 * it is the only thing saying where they are. `focus-visible` is the browser's
 * own answer to which is which, and it is more accurate than any `:focus` plus
 * a mousedown listener.
 */
export const buttonVariants = cva(
  [
    "inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap",
    "rounded-control font-medium",
    "transition-colors duration-(--motion-fast)",
    "outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
    "focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    // An icon inside a button is decoration and must not intercept the click
    // that is meant for the button, nor shrink when the label wraps.
    "[&_svg]:pointer-events-none [&_svg]:shrink-0",
  ],
  {
    variants: {
      variant: {
        /** One per screen. The action the user came here to take. */
        primary:
          "bg-accent-solid text-accent-solid-foreground hover:bg-accent-solid/90 active:bg-accent-solid/80",
        /** The default: a bordered surface that reads as raised, not shouting. */
        secondary:
          "border border-border bg-surface-elevated text-text hover:bg-surface hover:text-text",
        /** No chrome until hovered. Toolbars and row actions. */
        ghost: "text-text-muted hover:bg-surface-hover hover:text-text",
        /** Destructive. Never the default focus in a dialog. */
        danger: "bg-danger text-danger-foreground hover:bg-danger/90 active:bg-danger/80",
        link: "h-auto p-0 text-accent underline-offset-4 hover:underline",
      },
      size: {
        sm: "h-(--control-height-sm) px-2.5 text-sm",
        md: "h-(--control-height-md) px-3.5 text-sm",
        lg: "h-(--control-height-lg) px-5 text-base",
        "icon-sm": "size-(--control-height-sm) p-0",
        "icon-md": "size-(--control-height-md) p-0",
        "icon-lg": "size-(--control-height-lg) p-0",
      },
      fullWidth: { true: "w-full", false: "" },
    },
    // `secondary` and `md` rather than `primary`: a screen full of primary
    // buttons has no primary button, and a default that is safe in a list is
    // worth more than a default that is loud on a landing page.
    defaultVariants: { variant: "secondary", size: "md", fullWidth: false },
  },
);

/** Sizes that render a square with no padding, for a lone icon. */
const ICON_SIZES = new Set(["icon-sm", "icon-md", "icon-lg"]);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

export interface ButtonProps
  extends
    Omit<ComponentProps<"button">, "color">,
    Omit<VariantProps<typeof buttonVariants>, "size"> {
  /**
   * The button's size, including the three icon-only ones.
   *
   * Widened from the variant prop's type only to document `ICON_SIZES`; the
   * values are the same, and passing something else is still a type error.
   */
  size?: ButtonSize;
  /**
   * Render the child element instead of a `<button>`, merging these classes and
   * props onto it.
   *
   * For a link that looks like a button — which is not the same thing as a
   * button that navigates, and the difference is whether middle-click, "open in
   * new tab" and the status bar work.
   */
  asChild?: boolean;
}

/**
 * A button.
 *
 * A thin wrapper over `<button>` rather than a reimplementation: every DOM prop
 * passes through, so `type`, `form`, `aria-*` and the rest behave exactly as
 * they do natively. The component's job is the appearance and the disabled
 * behaviour, and it deliberately has no opinion about anything else.
 *
 * `ref` is a plain prop — React 19 passes it to the DOM node without
 * `forwardRef`, which is one less wrapper and one less thing for a consumer to
 * get wrong.
 */
export function Button({
  className,
  variant,
  size,
  fullWidth,
  asChild = false,
  type,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";
  const iconOnly = size !== undefined && ICON_SIZES.has(size);

  return (
    <Component
      // `type="button"` unless the caller says otherwise. The HTML default is
      // `submit`, so a component that passes `type` through untouched turns
      // every incidental button in a form into a submit button — which is how
      // "cancel" ends up saving.
      type={asChild ? undefined : (type ?? "button")}
      data-slot="button"
      data-variant={variant ?? "secondary"}
      data-size={size ?? "md"}
      // Lets a caller style "the icon button in this toolbar" without knowing
      // which size names are icon sizes.
      data-icon-only={iconOnly ? "" : undefined}
      className={cn(buttonVariants({ variant, size, fullWidth }), className)}
      {...props}
    />
  );
}
