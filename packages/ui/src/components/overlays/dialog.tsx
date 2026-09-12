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
 * A modal dialog, centred.
 *
 * ```tsx
 * <Dialog>
 *   <DialogTrigger asChild><Button>Rename</Button></DialogTrigger>
 *   <DialogContent>
 *     <DialogTitle>Rename playlist</DialogTitle>
 *     <DialogDescription>...</DialogDescription>
 *     <Button>Save</Button>
 *   </DialogContent>
 * </Dialog>
 * ```
 *
 * The parts are Radix's names for Radix's jobs, so nothing here is surprising to
 * someone who has used a Radix dialog — and everything hard is Radix's too. It
 * traps focus while open, returns focus to the trigger on close, closes on
 * Escape, hides the rest of the page from assistive technology, and locks the
 * page behind the scrim. This file's share of the work is the panel's shape and
 * the tokens it is painted with; `overlay-surface.tsx` holds the rest, which
 * `Drawer` and `BottomSheet` use unchanged.
 *
 * `open`/`defaultOpen`/`onOpenChange` are Radix's and are passed straight
 * through. There is deliberately no wrapper of our own around them: Radix
 * already implements the controlled/uncontrolled split correctly, and a second
 * layer doing the same job would only be a place for the two to disagree.
 */
export const Dialog = DialogRoot;

export { DialogClose, DialogDescription, DialogTitle, DialogTrigger };

export type DialogContentProps = Omit<DialogSurfaceProps, "presentation" | "slot">;

export function DialogContent({ className, ...props }: DialogContentProps) {
  return (
    <DialogSurface presentation="center" slot="dialog-content" className={className} {...props} />
  );
}
