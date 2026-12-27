import { useEffect, useState } from "react";

import { useI18n } from "../lib/i18n";
import { UploadIcon } from "./icons";

/**
 * Full-viewport non-blocking drag overlay showing clear visual feedback when
 * files are dragged over the Luma window.
 */
export function DropOverlay({ activeMedia }: { readonly activeMedia: boolean }) {
  const { t } = useI18n();
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let depth = 0;

    const hasFiles = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      if (!types) return false;
      // Ignore plain text selection drags within the app (`text/plain`).
      return Array.from(types).some((type) => type === "Files" || type === "text/uri-list");
    };

    const onDragEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(true);
    };

    const onDragLeave = (): void => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };

    const onDragOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
    };

    const onReset = (): void => {
      depth = 0;
      setDragging(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onReset);
    window.addEventListener("dragend", onReset);
    window.addEventListener("blur", onReset);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onReset);
      window.removeEventListener("dragend", onReset);
      window.removeEventListener("blur", onReset);
    };
  }, []);

  if (!dragging) return null;

  return (
    <div
      data-slot="drop-overlay"
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-overlay/80 p-6 backdrop-blur-xs"
    >
      <div className="flex max-w-md flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-surface-elevated/95 px-8 py-7 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-accent/15 text-accent">
          <UploadIcon className="size-6" />
        </span>
        <p className="text-base font-semibold text-text">
          {activeMedia ? t.drop.overlayTitlePlaying : t.drop.overlayTitle}
        </p>
        <p className="text-sm text-text-muted">{t.drop.overlaySubtitle}</p>
      </div>
    </div>
  );
}
