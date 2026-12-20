import { Button } from "@luma/ui";
import { useI18n } from "../lib/i18n";

export const LIBRARY_PAGE_SIZE = 100;

export function LibraryPagination({
  offset,
  total,
  onChange,
}: {
  offset: number;
  total: number;
  onChange: (offset: number) => void;
}) {
  const zh = useI18n().locale === "zh-CN";
  if (offset === 0 && total <= LIBRARY_PAGE_SIZE) return null;
  return (
    <nav
      aria-label={zh ? "分页" : "Pagination"}
      className="flex items-center justify-center gap-3 text-sm text-text-muted"
    >
      <Button
        size="sm"
        variant="secondary"
        disabled={offset === 0}
        onClick={() => onChange(Math.max(0, offset - LIBRARY_PAGE_SIZE))}
      >
        {zh ? "上一页" : "Previous page"}
      </Button>
      <span aria-live="polite" className="tabular-nums">
        {Math.min(total, offset + 1)}–{Math.min(total, offset + LIBRARY_PAGE_SIZE)} / {total}
      </span>
      <Button
        size="sm"
        variant="secondary"
        disabled={offset + LIBRARY_PAGE_SIZE >= total}
        onClick={() => onChange(offset + LIBRARY_PAGE_SIZE)}
      >
        {zh ? "下一页" : "Next page"}
      </Button>
    </nav>
  );
}
