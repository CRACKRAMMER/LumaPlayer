import type { LucideIcon } from "lucide-react";

import { Button, type ButtonProps, type ButtonVariant } from "./button";

export type IconButtonSize = "sm" | "md" | "lg";

const BUTTON_SIZE: Record<IconButtonSize, "icon-sm" | "icon-md" | "icon-lg"> = {
  sm: "icon-sm",
  md: "icon-md",
  lg: "icon-lg",
};

export interface IconButtonProps extends Omit<
  ButtonProps,
  "size" | "children" | "aria-label" | "fullWidth"
> {
  /** The icon to render. Sized by the button, so it needs no size prop. */
  icon: LucideIcon;
  /**
   * The button's accessible name. **Required**, and not merely by convention.
   *
   * An icon-only control has no text, so this attribute is the only thing a
   * screen reader has to announce — and there is no way for the component to
   * derive one: the icon is a drawing, and its name ("play", "chevron-left")
   * is the shape, not the action. `Button` allows the mistake because a labelled
   * button is the common case and `aria-label` is not the only way to name one;
   * here every instance is the same case, so the prop is not optional.
   */
  "aria-label": string;
  size?: IconButtonSize;
  variant?: ButtonVariant;
}

/**
 * A button that is only an icon.
 *
 * Nothing more than `Button` with an icon size, an icon, and a name that cannot
 * be forgotten — but that is three things every caller would otherwise have to
 * remember, and the third is the one that gets forgotten.
 *
 * The icon is sized by the button's own font size rather than by a `size` prop
 * on the icon, so a toolbar that changes its button size has one thing to
 * change. `lucide-react` icons take `size` as a number, which cannot come from a
 * token; leaving it to `currentColor` and `em` keeps the icon on the token scale.
 */
export function IconButton({
  icon: Icon,
  size = "md",
  variant = "ghost",
  className,
  ...props
}: IconButtonProps) {
  return (
    <Button
      variant={variant}
      size={BUTTON_SIZE[size]}
      className={className}
      data-slot="icon-button"
      {...props}
    >
      <Icon aria-hidden="true" className="size-[1.125em]" />
    </Button>
  );
}
