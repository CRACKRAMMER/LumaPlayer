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
 * A dialog that comes up from the bottom edge.
 *
 * The same object as `Dialog` and `Drawer` — one presentation of one surface,
 * so the focus trap, the Escape handling, the scrim and the inert page behind it
 * are literally the same code rather than three implementations that agree
 * today. What is different is only where the panel sits: pinned to the bottom,
 * full width, rounded at the top and cut off at the bottom, which is the shape
 * that stays inside reach of a thumb on a phone.
 *
 * That is the reason to choose it: a sheet's actions are at the bottom of the
 * screen where a hand already is, and a centred dialog's are in the middle where
 * it is not. On a pointer device that advantage disappears, and a drawer or a
 * plain `Dialog` will usually read better.
 */
export const BottomSheet = DialogRoot;

export { DialogClose as BottomSheetClose };
export { DialogDescription as BottomSheetDescription };
export { DialogTitle as BottomSheetTitle };
export { DialogTrigger as BottomSheetTrigger };

export type BottomSheetContentProps = Omit<DialogSurfaceProps, "presentation" | "slot">;

export function BottomSheetContent({ className, ...props }: BottomSheetContentProps) {
  return (
    <DialogSurface
      presentation="bottom"
      slot="bottom-sheet-content"
      className={className}
      {...props}
    />
  );
}
