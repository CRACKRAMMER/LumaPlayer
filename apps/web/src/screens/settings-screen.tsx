import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_LIBRARY_SETTINGS,
  type LibraryFolder,
  type LibrarySettings,
} from "@luma/library-core";
import { describeCapabilities } from "@luma/media-core";
import type { PlatformDiagnostics } from "@luma/platform";
import type { ResolvedTheme, ThemeMode } from "@luma/tokens";
import { Button, Slider, Switch } from "@luma/ui";

import { CopyIcon, FolderPlusIcon, RefreshIcon, TrashIcon } from "../components/icons";
import { ThemePicker } from "../components/theme-picker";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

export interface SettingsScreenProps {
  readonly session: LumaSession;
  readonly themeMode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly onThemeModeChange: (mode: ThemeMode) => void;
}

export function SettingsScreen({
  session,
  themeMode,
  resolvedTheme,
  onThemeModeChange,
}: SettingsScreenProps) {
  const { locale, setLocale, t } = useI18n();

  const [settings, setSettings] = useState<LibrarySettings>(DEFAULT_LIBRARY_SETTINGS);
  const [repaired, setRepaired] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly LibraryFolder[]>([]);
  const [diagnostics, setDiagnostics] = useState<PlatformDiagnostics | undefined>(undefined);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const loadAll = useCallback(async (): Promise<void> => {
    const [report, nextFolders, diag] = await Promise.all([
      session.library.settingsWithReport(),
      session.library.folders(),
      session.platform.diagnostics(),
    ]);
    setSettings(report.settings);
    setRepaired(report.repaired);
    setFolders(nextFolders);
    setDiagnostics(diag);

    if (session.platform.capabilities.alwaysOnTop) {
      const pinned = await session.platform.system.window.isAlwaysOnTop();
      setAlwaysOnTop(pinned);
    }
  }, [session.library, session.platform]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository & diagnostics reads
    void loadAll();
  }, [loadAll]);

  const patchSettings = async (patch: Record<string, unknown>): Promise<void> => {
    const next = await session.library.updateSettings(patch);
    setSettings(next);
  };

  const handleCopyJson = async (): Promise<void> => {
    if (diagnostics === undefined) return;
    try {
      await globalThis.navigator?.clipboard?.writeText(JSON.stringify(diagnostics, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  const capabilityRows = diagnostics ? Object.entries(diagnostics.capabilities) : [];
  const codecRows = describeCapabilities(session.capabilities());

  return (
    <section data-slot="settings-screen" className="mx-auto flex w-full max-w-4xl flex-col gap-6 pb-8">
      <div className="space-y-0.5">
        <h2 className="text-xl font-semibold tracking-tight text-text">{t.settings.title}</h2>
        <p className="text-sm text-text-muted">{t.settings.subtitle}</p>
      </div>

      {repaired.length > 0 ? (
        <div role="status" className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
          {t.settings.repairWarning(repaired.join(", "))}
        </div>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
        <h3 className="text-base font-semibold text-text">{t.settings.sectionAppearance}</h3>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <span className="text-sm font-medium text-text">{t.settings.themeLabel}</span>
          <ThemePicker
            mode={themeMode}
            resolvedTheme={resolvedTheme}
            onModeChange={onThemeModeChange}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
          <span className="text-sm font-medium text-text">{t.settings.languageLabel}</span>
          <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
            <Button
              type="button"
              size="sm"
              variant={locale === "en" ? "secondary" : "ghost"}
              aria-pressed={locale === "en"}
              onClick={() => setLocale("en")}
              className="h-7 px-3 text-xs"
            >
              English
            </Button>
            <Button
              type="button"
              size="sm"
              variant={locale === "zh-CN" ? "secondary" : "ghost"}
              aria-pressed={locale === "zh-CN"}
              onClick={() => setLocale("zh-CN")}
              className="h-7 px-3 text-xs"
            >
              简体中文
            </Button>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{t.settings.sectionLibrary}</h3>
          <div className="flex items-center gap-2">
            {folders.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  for (const folder of folders) {
                    void session.scanner.scan({ folderId: folder.id, mode: "incremental" });
                  }
                }}
                className="gap-1.5"
              >
                <RefreshIcon className="size-4" />
                <span>{t.library.rescanAll}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!session.platform.capabilities.directoryScanning}
              onClick={() => {
                void session.platform.dialogs
                  .pickDirectory({ title: t.library.addFolder })
                  .then(async (picked) => {
                    if (picked === undefined) return;
                    const created = await session.library.addFolder(picked.root, {
                      name: picked.name,
                    });
                    if (created !== undefined) {
                      await session.scanner.scan({ folderId: created.id, mode: "incremental" });
                      await loadAll();
                    }
                  });
              }}
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-4" />
              <span>{t.library.addFolder}</span>
            </Button>
          </div>
        </div>

        {!session.platform.capabilities.directoryScanning ? (
          <p className="text-sm text-text-muted">{t.settings.folderUnavailableWeb}</p>
        ) : folders.length === 0 ? (
          <p className="text-sm text-text-muted">{t.library.emptyTitle}</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background/60">
            {folders.map((folder) => (
              <li key={folder.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0 truncate text-sm text-text">{folder.name}</span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${t.library.removeFolder}: ${folder.name}`}
                  onClick={() => {
                    void session.library.removeFolder(folder.id).then(() => loadAll());
                  }}
                  className="text-danger"
                >
                  <TrashIcon className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-5 rounded-2xl border border-border bg-surface p-5">
        <h3 className="text-base font-semibold text-text">{t.settings.sectionPlaybackPrivacy}</h3>

        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium text-text">{t.settings.historyEnabledLabel}</span>
          <Switch
            checked={settings.playbackHistoryEnabled}
            onCheckedChange={(checked) => void patchSettings({ playbackHistoryEnabled: checked })}
          />
        </label>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium text-text">{t.settings.completionThresholdLabel}</span>
            <span className="font-mono text-xs text-text-muted">
              {Math.round(settings.completionThreshold * 100)}%
            </span>
          </div>
          <Slider
            min={50}
            max={99}
            step={1}
            value={Math.round(settings.completionThreshold * 100)}
            onValueChange={(pct) => {
              void patchSettings({ completionThreshold: pct / 100 });
            }}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium text-text">{t.settings.nearStartLabel}</span>
            <span className="font-mono text-xs text-text-muted">{settings.nearStartSeconds}s</span>
          </div>
          <Slider
            min={0}
            max={120}
            step={5}
            value={settings.nearStartSeconds}
            onValueChange={(secs) => {
              void patchSettings({ nearStartSeconds: secs });
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <Button
            type="button"
            size="sm"
            variant={confirmClear ? "danger" : "ghost"}
            onClick={() => {
              if (!confirmClear) {
                setConfirmClear(true);
                return;
              }
              void session.library.clearAll().then(() => {
                setConfirmClear(false);
                void loadAll();
              });
            }}
            className="text-danger"
          >
            {confirmClear ? t.settings.clearAllConfirm : t.settings.clearAllData}
          </Button>
          {confirmClear ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfirmClear(false)}
            >
              {t.actions.cancel}
            </Button>
          ) : null}
        </div>
      </section>

      {session.platform.capabilities.alwaysOnTop ? (
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
          <h3 className="text-base font-semibold text-text">{t.settings.sectionWindow}</h3>
          <label className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium text-text">{t.settings.alwaysOnTopLabel}</span>
            <Switch
              checked={alwaysOnTop}
              onCheckedChange={(checked) => {
                setAlwaysOnTop(checked);
                void session.platform.system.window.setAlwaysOnTop(checked);
              }}
            />
          </label>
        </section>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{t.settings.sectionDiagnostics}</h3>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={diagnostics === undefined}
            onClick={() => void handleCopyJson()}
            className="gap-1.5"
          >
            <CopyIcon className="size-4" />
            <span>{copied ? t.actions.copied : t.actions.copyJson}</span>
          </Button>
        </div>

        {diagnostics === undefined ? null : (
          <>
            <dl className="grid gap-3 rounded-xl border border-border bg-background/60 p-3.5 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-text-muted">{t.settings.runtimeLabel}</dt>
                <dd className="font-medium text-text">
                  {diagnostics.platform} · {diagnostics.info.os} / {diagnostics.info.arch}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">{t.settings.storageKindLabel}</dt>
                <dd className="font-medium text-text">{diagnostics.storage.kind}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">{t.settings.probeEngineLabel}</dt>
                <dd className="font-medium text-text">{diagnostics.capabilities.probeEngine}</dd>
              </div>
            </dl>

            <div className="overflow-hidden rounded-xl border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-background/60 text-xs uppercase tracking-wide text-text-muted">
                  <tr>
                    <th className="px-3.5 py-2">{t.settings.capabilityColumn}</th>
                    <th className="px-3.5 py-2">{t.settings.statusColumn}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {capabilityRows.map(([name, val]) => (
                    <tr key={name} className="bg-surface">
                      <td className="px-3.5 py-2 font-mono text-xs text-text">{name}</td>
                      <td className="px-3.5 py-2 text-xs">
                        {typeof val === "boolean" ? (
                          <span className={val ? "text-success" : "text-text-muted"}>
                            {val ? t.settings.supported : t.settings.unavailable}
                          </span>
                        ) : (
                          <span className="text-text">{String(val)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {codecRows.map((row) => (
                <span
                  key={`${row.group}:${row.label}`}
                  className={
                    row.level === "supported"
                      ? "rounded-pill border border-success/30 bg-success/10 px-2.5 py-0.5 text-xs text-success"
                      : "rounded-pill border border-border bg-background px-2.5 py-0.5 text-xs text-text-muted"
                  }
                >
                  {row.label}: {row.level}
                </span>
              ))}
            </div>
          </>
        )}
      </section>
    </section>
  );
}
