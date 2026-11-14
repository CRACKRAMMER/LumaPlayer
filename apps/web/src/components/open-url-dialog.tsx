import { useState, type FormEvent } from "react";

import { isAllowedMediaUrl, urlSource, type UrlSource } from "@luma/media-core";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  TextField,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import { LinkIcon } from "./icons";

export interface OpenUrlDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPlay: (source: UrlSource) => void;
  readonly onEnqueue: (source: UrlSource) => void;
}

export function OpenUrlDialog({ open, onOpenChange, onPlay, onEnqueue }: OpenUrlDialogProps) {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);

  const buildSource = (): UrlSource | undefined => {
    const trimmed = url.trim();
    if (trimmed === "" || !isAllowedMediaUrl(trimmed)) {
      setError(t.openUrl.invalidUrl);
      return undefined;
    }
    const label = title.trim();
    return urlSource(trimmed, {
      origin: "url",
      ...(label === "" ? {} : { displayName: label }),
    });
  };

  const resetAndClose = (): void => {
    setUrl("");
    setTitle("");
    setError(undefined);
    onOpenChange(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const source = buildSource();
    if (source === undefined) return;
    resetAndClose();
    onPlay(source);
  };

  const handleEnqueue = (): void => {
    const source = buildSource();
    if (source === undefined) return;
    resetAndClose();
    onEnqueue(source);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(undefined);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <LinkIcon className="shrink-0 text-accent" />
              <span>{t.openUrl.title}</span>
            </DialogTitle>
            <DialogDescription className="text-sm text-text-muted">
              {t.openUrl.subtitle}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm" aria-label={t.actions.close}>
              {t.actions.close}
            </Button>
          </DialogClose>
        </div>

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="luma-open-url-input" className="block text-sm font-medium text-text">
              {t.openUrl.urlLabel}
            </label>
            <TextField
              id="luma-open-url-input"
              type="url"
              autoFocus
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                if (error !== undefined) setError(undefined);
              }}
              placeholder={t.openUrl.urlPlaceholder}
              aria-invalid={error !== undefined}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="luma-open-url-title" className="block text-sm font-medium text-text">
              {t.openUrl.titleLabel}
            </label>
            <TextField
              id="luma-open-url-title"
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t.openUrl.titlePlaceholder}
            />
          </div>

          {error === undefined ? null : (
            <p role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="sm">
                {t.actions.cancel}
              </Button>
            </DialogClose>
            <Button type="button" variant="secondary" size="sm" onClick={handleEnqueue}>
              {t.openUrl.enqueue}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t.openUrl.playNow}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
