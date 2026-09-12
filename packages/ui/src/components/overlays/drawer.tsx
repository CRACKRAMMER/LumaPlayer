import {
  DialogClose,
  DialogDescription,
  DialogRoot,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  type DialogSurfaceProps,
} from "./overlay-surface";

/**
 * A dialog that comes in from the side.
 *
 * There is no drawer machinery here, and that is the design: a drawer *is* a
 * dialog. Focus is trapped and restored, Escape closes it, the page behind it is
 * inert, and the scrim is the same scrim, because all of that arrives with
 * `DialogSurface` and none of it cares which edge the panel is on. The whole
 * difference is which presentation the surface is asked for, which is why this
 * file is a `side` prop and six re-exports rather than a second dialog.
 *
 * Reach for a drawer over a centred dialog when the content is a continuation
 * of the page — a filter panel, a track's details, a settings section — rather
 * than an interruption of it. Reach for `BottomSheet` instead when the panel is
 * competing with a thumb rather than a mouse.
 */
export const Drawer = DialogRoot;

export { DialogClose as DrawerClose };
export { DialogDescription as DrawerDescription };
export { DialogTitle as DrawerTitle };
export { DialogTrigger as DrawerTrigger };

export type DrawerSide = "left" | "right";

export interface DrawerContentProps extends Omit<DialogSurfaceProps, "presentation" | "slot"> {
  /**
   * Which edge the drawer is anchored to, and slides in from.
   *
   * `right` by default. Left-handed layouts and right-to-left languages move
   * the navigation aside, and the panel should follow the layout rather than
   * the reading direction it was written in.
   */
  side?: DrawerSide;
}

export function DrawerContent({ side = "right", className, ...props }: DrawerContentProps) {
  return (
    <DialogSurface presentation={side} slot="drawer-content" className={className} {...props} />
  );
}
