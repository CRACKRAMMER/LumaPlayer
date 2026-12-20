import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_LIBRARY_SETTINGS,
  SETTINGS_LIMITS,
  type LibraryFolder,
  type LibrarySettings,
} from "@luma/library-core";
import { PlaybackDiagnostics } from "../components/playback-diagnostics";
import type { PlatformDiagnostics } from "@luma/platform";
import type { ResolvedTheme, ThemeMode } from "@luma/tokens";
import { Button, Slider, Switch, useToast } from "@luma/ui";

import { CopyIcon, FolderPlusIcon, RefreshIcon, TrashIcon } from "../components/icons";
import { ThemePicker } from "../components/theme-picker";
import { scanLibraryFolders } from "../lib/use-library";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

export interface SettingsScreenProps {
  readonly session: LumaSession;
  readonly alwaysOnTop: boolean;
  readonly pinDisabled: boolean;
  readonly onTogglePin: () => void;
  readonly themeMode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly onThemeModeChange: (mode: ThemeMode) => void;
}

export function SettingsScreen({
  session,
  themeMode,
  alwaysOnTop,
  pinDisabled,
  onTogglePin,
  resolvedTheme,
  onThemeModeChange,
}: SettingsScreenProps) {
  const { locale, setLocale, t } = useI18n();

  const { toast } = useToast();
  const [settings, setSettings] = useState<LibrarySettings>(DEFAULT_LIBRARY_SETTINGS);
  const [repaired, setRepaired] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly LibraryFolder[]>([]);
  const [diagnostics, setDiagnostics] = useState<PlatformDiagnostics | undefined>(undefined);

  const [copied, setCopied] = useState(false);
  const [scanning, setScanning] = useState(session.scanStatus.busy);
  const [scanError, setScanError] = useState<string>();
  useEffect(
    () => session.scanStatus.subscribe(() => setScanning(session.scanStatus.busy)),
    [session.scanStatus],
  );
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
  }, [session.library, session.platform]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository & diagnostics reads
    void loadAll();
  }, [loadAll]);

  const folderAction = async (action: () => Promise<void>) => {
    setScanError(undefined);
    try {
      await action();
    } catch (reason) {
      setScanError(reason instanceof Error ? reason.message : t.library.rescanAll);
    } finally {
      await loadAll();
    }
  };

  const patchSettings = async (patch: Record<string, unknown>): Promise<void> => {
    const next = await session.library.updateSettings(patch);
    setSettings(next);
  };

  const handleCopyJson = async (): Promise<void> => {
    if (diagnostics === undefined) return;
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error("clipboard");
      await navigator.clipboard.writeText(
        JSON.stringify({ ...diagnostics, playback: session.capabilities() }, null, 2),
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法访问剪贴板" : "Clipboard unavailable",
        variant: "danger",
      });
    }
  };

  return (
    <section
      data-slot="settings-screen"
      className="mx-auto flex w-full max-w-4xl flex-col gap-4 pb-8"
    >
      <div className="space-y-0.5">
        <h2 className="text-2xl font-semibold tracking-tight text-text">{t.settings.title}</h2>
        <p className="text-sm text-text-muted">{t.settings.subtitle}</p>
      </div>

      {repaired.length > 0 ? (
        <div
          role="status"
          className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning"
        >
          {t.settings.repairWarning(repaired.join(", "))}
        </div>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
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

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{t.settings.sectionLibrary}</h3>
          <div className="flex items-center gap-2">
            {folders.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={scanning}
                onClick={() => void folderAction(() => scanLibraryFolders(session))}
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
              disabled={scanning || !session.platform.capabilities.directoryScanning}
              onClick={() =>
                void folderAction(async () => {
                  const picked = await session.platform.dialogs.pickDirectory({
                    title: t.library.addFolder,
                  });
                  if (!picked) return;
                  const created = await session.library.addFolder(picked.root, {
                    name: picked.name,
                    caseInsensitive: picked.caseInsensitive,
                  });
                  if (created) await scanLibraryFolders(session, created.id);
                })
              }
              className="gap-1.5"
            >
              <FolderPlusIcon className="size-4" />
              <span>{t.library.addFolder}</span>
            </Button>
          </div>
        </div>

        {scanning && (
          <p role="status" className="text-sm text-text-muted">
            {t.library.scanning}
          </p>
        )}
        {scanError && (
          <p role="alert" className="text-sm text-danger">
            {scanError}
          </p>
        )}
        {!session.platform.capabilities.directoryScanning ? (
          <p className="text-sm text-text-muted">{t.settings.folderUnavailableWeb}</p>
        ) : folders.length === 0 ? (
          <p className="text-sm text-text-muted">
            {locale === "zh-CN" ? "尚未添加媒体文件夹" : t.library.emptyTitle}
          </p>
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
                  disabled={scanning}
                  onClick={() => void folderAction(() => session.library.detachFolder(folder.id))}
                  className="text-danger"
                >
                  <TrashIcon className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-5 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <h3 className="text-base font-semibold text-text">{t.settings.sectionPlaybackPrivacy}</h3>

        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium text-text">{t.settings.historyEnabledLabel}</span>
          <Switch
            checked={settings.playbackHistoryEnabled}
            onCheckedChange={(checked) => void patchSettings({ playbackHistoryEnabled: checked })}
          />
        </label>

        <label className="flex flex-wrap items-center justify-between gap-2 text-sm text-text">
          <span>{t.settings.historyRetentionLabel}</span>
          <input
            key={settings.historyRetention}
            type="number"
            min={SETTINGS_LIMITS.historyRetention.min}
            max={SETTINGS_LIMITS.historyRetention.max}
            defaultValue={settings.historyRetention}
            className="w-28 rounded-lg border border-border bg-background px-3 py-1.5 tabular-nums"
            onBlur={(event) => {
              const input = event.currentTarget;
              if (!input.value || !input.validity.valid)
                input.value = String(settings.historyRetention);
              else if (input.valueAsNumber !== settings.historyRetention)
                void patchSettings({ historyRetention: input.valueAsNumber });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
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
            aria-label={t.settings.completionThresholdLabel}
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
            aria-label={t.settings.nearStartLabel}
            min={0}
            max={SETTINGS_LIMITS.nearStartSeconds.max}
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
            disabled={scanning}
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
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
              {t.actions.cancel}
            </Button>
          ) : null}
        </div>
      </section>

      {session.platform.capabilities.alwaysOnTop ? (
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
          <h3 className="text-base font-semibold text-text">{t.settings.sectionWindow}</h3>
          <label className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium text-text">{t.settings.alwaysOnTopLabel}</span>
            <Switch
              checked={alwaysOnTop}
              aria-label={t.settings.alwaysOnTopLabel}
              disabled={pinDisabled}
              onCheckedChange={onTogglePin}
            />
          </label>
        </section>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-6">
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

        {diagnostics && <PlaybackDiagnostics session={session} diagnostics={diagnostics} />}
      </section>
    </section>
  );
}
