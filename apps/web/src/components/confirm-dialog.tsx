import { useRef } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  useToast,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly destructive?: boolean;
  readonly busy?: boolean;
  readonly onConfirm: () => void | Promise<void>;
}

/**
 * Accessible confirmation modal (`role="alertdialog"`) replacing blocking
 * `window.confirm()` calls and low-contrast inline confirms.
 *
 * Focus lands safely on the Cancel button on open so an accidental Enter press
 * cannot trigger a destructive deletion.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  busy = false,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const { toast } = useToast();
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="alertdialog"
        closeLabel={t.actions.close}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        className="max-w-md space-y-4"
      >
        <div className="space-y-1.5">
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          <DialogDescription className="text-sm text-text-muted">{description}</DialogDescription>
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel ?? t.actions.cancel}
          </Button>
          <Button
            type="button"
            variant={destructive ? "danger" : "primary"}
            size="sm"
            disabled={busy}
            onClick={() => {
              try {
                const result = onConfirm();
                void Promise.resolve(result)
                  .catch((cause: unknown) => {
                    toast({
                      title: cause instanceof Error ? cause.message : t.actions.confirm,
                      variant: "danger",
                    });
                  })
                  .finally(() => {
                    onOpenChange(false);
                  });
              } catch (cause: unknown) {
                toast({
                  title: cause instanceof Error ? cause.message : t.actions.confirm,
                  variant: "danger",
                });
                onOpenChange(false);
              }
            }}
          >
            {confirmLabel ?? t.actions.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
