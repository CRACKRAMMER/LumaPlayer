import { useCallback, useEffect, useMemo, useState } from "react";

import type { HistoryEntry } from "@luma/library-core";
import type { MediaSource } from "@luma/media-core";
import { Button, EmptyState, SearchField, Switch } from "@luma/ui";

import { PlayCircleIcon, TrashIcon } from "../components/icons";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

export interface HistoryScreenProps {
  readonly session: LumaSession;
  readonly onPlaySource: (source: MediaSource, title: string) => void;
}

export function HistoryScreen({ session, onPlaySource }: HistoryScreenProps) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<readonly HistoryEntry[]>([]);
  const [recordingEnabled, setRecordingEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async (): Promise<void> => {
    const [list, privacy] = await Promise.all([
      session.library.history({ page: { limit: 250 } }),
      session.library.historySettings(),
    ]);
    setEntries(list);
    setRecordingEnabled(privacy.recordNewPlays);
    setLoading(false);
  }, [session.library]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository read
    void reload();
  }, [reload]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (query === "") return entries;
    return entries.filter(
      (entry) =>
        entry.title.toLowerCase().includes(query) ||
        (entry.artist?.toLowerCase().includes(query) ?? false),
    );
  }, [entries, search]);

  const handleToggleRecording = async (enabled: boolean): Promise<void> => {
    setRecordingEnabled(enabled);
    await session.library.setHistoryEnabled(enabled);
  };

  const handleReplay = async (entry: HistoryEntry): Promise<void> => {
    const cached = session.sourceForId(entry.mediaId);
    if (cached !== undefined) {
      onPlaySource(cached, entry.title);
      return;
    }
    const item = await session.library.item(entry.mediaId);
    if (item !== undefined) {
      onPlaySource(item.source, entry.title);
    }
  };

  return (
    <section data-slot="history-screen" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-xl font-semibold tracking-tight text-text">{t.history.title}</h2>
          <p className="text-sm text-text-muted">{t.history.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-text">
            <Switch
              checked={recordingEnabled}
              onCheckedChange={(checked) => void handleToggleRecording(checked)}
            />
            <span>{t.history.recordingEnabled}</span>
          </label>
          {entries.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                void session.library.clearHistory().then(() => reload());
              }}
              className="gap-1.5 text-danger"
            >
              <TrashIcon className="size-4" />
              <span>{t.history.clearAll}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {!recordingEnabled ? (
        <div className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-2.5 text-sm text-warning">
          {t.history.recordingDisabledHint}
        </div>
      ) : null}

      {entries.length > 0 ? (
        <div className="max-w-md">
          <SearchField
            value={search}
            onValueChange={setSearch}
            placeholder={t.history.searchPlaceholder}
            aria-label={t.history.searchPlaceholder}
          />
        </div>
      ) : null}

      {loading ? null : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface/60 px-6 py-14">
          <EmptyState title={t.history.emptyTitle} description={t.history.emptyBody} />
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
          {filtered.map((entry) => {
            const canReplay = session.sourceForId(entry.mediaId) !== undefined;
            return (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-elevated"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-text">{entry.title}</span>
                    {entry.completed ? (
                      <span className="rounded-pill bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">
                        {t.history.completedBadge}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                    <span>{new Date(entry.playedAt).toLocaleString()}</span>
                    {entry.origin === undefined ? null : (
                      <span className="rounded border border-border px-1.5 py-0.5 text-[11px]">
                        {entry.origin === "url" ? t.history.sourceUrl : t.history.sourceFile}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleReplay(entry)}
                    disabled={!canReplay && entry.origin !== "library"}
                    className="gap-1.5"
                  >
                    <PlayCircleIcon className="size-4" />
                    <span>{t.library.play}</span>
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t.history.clearEntry}
                    onClick={() => {
                      void session.library.clearHistoryEntry(entry.id).then(() => reload());
                    }}
                    className="text-danger"
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
