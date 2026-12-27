import { useCallback, useEffect, useRef, useState } from "react";

import {
  DEFAULT_LIBRARY_SETTINGS,
  SETTINGS_LIMITS,
  type LibraryFolder,
  type LibrarySettings,
} from "@luma/library-core";
import type { FolderAccessState, PlatformDiagnostics } from "@luma/platform";
import type { ResolvedTheme, ThemeMode } from "@luma/tokens";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Slider,
  Switch,
  useToast,
} from "@luma/ui";

import { ConfirmDialog } from "../components/confirm-dialog";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CopyIcon,
  FolderPlusIcon,
  RefreshIcon,
  TrashIcon,
} from "../components/icons";
import { PlaybackDiagnostics } from "../components/playback-diagnostics";
import { ThemePicker } from "../components/theme-picker";
import {
  readAutoConvertPreference,
  readDesktopEnginePreference,
  readHwdecPreference,
  writeAutoConvertPreference,
  writeDesktopEnginePreference,
  writeHwdecPreference,
  type DesktopEnginePreference,
} from "../lib/desktop-preferences";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";
import { scanLibraryFolders } from "../lib/use-library";

export interface SettingsScreenProps {
  readonly session: LumaSession;
  readonly alwaysOnTop: boolean;
  readonly pinDisabled: boolean;
  readonly onTogglePin: () => void;
  readonly themeMode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly onThemeModeChange: (mode: ThemeMode) => void;
  readonly onFoldersChanged?: () => void;
  readonly onShowShortcuts?: () => void;
  readonly onBackToLibrary?: () => void;
}

export function SettingsScreen({
  session,
  themeMode,
  alwaysOnTop,
  pinDisabled,
  onTogglePin,
  resolvedTheme,
  onThemeModeChange,
  onFoldersChanged,
  onShowShortcuts,
  onBackToLibrary,
}: SettingsScreenProps) {
  const { locale, setLocale, t } = useI18n();
  const { toast } = useToast();

  const [settings, setSettings] = useState<LibrarySettings>(DEFAULT_LIBRARY_SETTINGS);
  const [completionDraft, setCompletionDraft] = useState<number | null>(null);
  const [nearStartDraft, setNearStartDraft] = useState<number | null>(null);
  const [repaired, setRepaired] = useState<readonly string[]>([]);
  const [folders, setFolders] = useState<readonly LibraryFolder[]>([]);
  const [folderAccess, setFolderAccess] = useState<ReadonlyMap<string, FolderAccessState>>(
    () => new Map(),
  );
  const [persistGrants, setPersistGrants] = useState<boolean>();
  const [savingGrants, setSavingGrants] = useState(false);
  const grantRevision = useRef(0);
  const [diagnostics, setDiagnostics] = useState<PlatformDiagnostics | undefined>(undefined);

  const [copied, setCopied] = useState(false);
  const [scanning, setScanning] = useState(session.scanStatus.busy);
  const [scanError, setScanError] = useState<string>();
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [folderToRemove, setFolderToRemove] = useState<LibraryFolder | undefined>(undefined);
  const [autoConvert, setAutoConvert] = useState<boolean>(readAutoConvertPreference);
  const [desktopEngine, setDesktopEngine] = useState<DesktopEnginePreference>(
    readDesktopEnginePreference,
  );
  const [hwdecEnabled, setHwdecEnabled] = useState<boolean>(readHwdecPreference);
  const [savingHwdec, setSavingHwdec] = useState(false);
  const isDesktop = session.platform.kind === "desktop";
  const mpvAvailability = session.platform.mpv?.availability;
  const hasNativeMpv =
    isDesktop &&
    (diagnostics?.nativeEngine?.available ?? mpvAvailability?.available ?? false);
  const hasDesktopFfmpeg =
    isDesktop && session.platform.mediaTools.available.includes("ffmpeg");
  const supportsPersistGrants = session.platform.localFolders?.setPersistEnabled !== undefined;

  const mounted = useRef(true);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const patchChain = useRef(Promise.resolve());

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copiedTimer.current !== undefined) clearTimeout(copiedTimer.current);
    };
  }, []);

  useEffect(
    () => session.scanStatus.subscribe(() => setScanning(session.scanStatus.busy)),
    [session.scanStatus],
  );

  const loadAll = useCallback(async (): Promise<void> => {
    try {
      const revision = grantRevision.current;
      const [report, nextFolders, diag, persistEnabled] = await Promise.all([
        session.library.settingsWithReport(),
        session.library.folders(),
        session.platform.diagnostics(),
        session.platform.localFolders?.persistEnabled?.().catch(() => undefined) ?? Promise.resolve(true),
      ]);
      if (!mounted.current) return;

      const accessEntries =
        session.platform.localFolders !== undefined && nextFolders.length > 0
          ? await Promise.all(
              nextFolders.map(
                async (folder) =>
                  [folder.id, await session.platform.localFolders!.accessState(folder.path)] as const,
              ),
            )
          : [];
      if (!mounted.current) return;

      setSettings(report.settings);
      setRepaired(report.repaired);
      setFolders(nextFolders);
      setFolderAccess(new Map(accessEntries));
      if (revision === grantRevision.current) setPersistGrants(persistEnabled);
      setDiagnostics(diag);
    } catch {
      if (mounted.current) {
        toast({
          title: locale === "zh-CN" ? "无法读取设置" : "Could not load settings",
          variant: "danger",
        });
      }
    }
  }, [session.library, session.platform, locale, toast]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- awaits repository & diagnostics reads
    void loadAll();
  }, [loadAll]);

  const folderAction = async (action: () => Promise<void>) => {
    setScanError(undefined);
    try {
      await action();
      onFoldersChanged?.();
    } catch (reason) {
      if (mounted.current) {
        setScanError(reason instanceof Error ? reason.message : t.library.rescanAll);
      }
    } finally {
      await loadAll();
    }
  };

  const patchSettings = useCallback(
    (patch: Record<string, unknown>): Promise<void> => {
      const nextWrite = patchChain.current
        .catch(() => {})
        .then(async () => {
          const next = await session.library.updateSettings(patch);
          if (mounted.current) setSettings(next);
        })
        .catch(() => {
          if (mounted.current) {
            toast({
              title: locale === "zh-CN" ? "设置保存失败" : "Could not save settings",
              variant: "danger",
            });
          }
        });
      patchChain.current = nextWrite;
      return nextWrite;
    },
    [session.library, locale, toast],
  );

  const handleTogglePersistGrants = async (enabled: boolean): Promise<void> => {
    const setter = session.platform.localFolders?.setPersistEnabled;
    if (setter === undefined || savingGrants) return;
    setSavingGrants(true);
    grantRevision.current += 1;
    try {
      const saved = await setter(enabled);
      if (saved !== enabled) throw new Error("Grant setting was not saved.");
      setPersistGrants(saved);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法更新权限持久化设置" : "Could not update grant persistence",
        variant: "danger",
      });
    } finally {
      grantRevision.current += 1;
      setSavingGrants(false);
    }
  };

  const handleCopyJson = async (): Promise<void> => {
    if (diagnostics === undefined) return;
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error("clipboard");
      await navigator.clipboard.writeText(
        JSON.stringify({ ...diagnostics, playback: session.capabilities() }, null, 2),
      );
      if (!mounted.current) return;
      setCopied(true);
      if (copiedTimer.current !== undefined) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => {
        copiedTimer.current = undefined;
        if (mounted.current) setCopied(false);
      }, 2000);
    } catch {
      toast({
        title: locale === "zh-CN" ? "无法访问剪贴板" : "Clipboard unavailable",
        variant: "danger",
      });
    }
  };

  const shownCompletion = completionDraft ?? Math.round(settings.completionThreshold * 100);
  const shownNearStart = nearStartDraft ?? settings.nearStartSeconds;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section
          data-slot="settings-screen"
          className="mx-auto flex min-h-full w-full max-w-4xl flex-col gap-4 pb-8"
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
              className="h-8 px-3 text-xs"
            >
              English
            </Button>
            <Button
              type="button"
              size="sm"
              variant={locale === "zh-CN" ? "secondary" : "ghost"}
              aria-pressed={locale === "zh-CN"}
              onClick={() => setLocale("zh-CN")}
              className="h-8 px-3 text-xs"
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
            {folders.map((folder) => {
              const access = folderAccess.get(folder.id) ?? "granted";
              return (
                <li
                  key={folder.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-text">{folder.name}</span>
                      {access === "granted" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-pill bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">
                          <CheckCircleIcon className="size-3" />
                          <span>{t.settings.folderReady}</span>
                        </span>
                      ) : access === "prompt" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-pill bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning">
                          <AlertTriangleIcon className="size-3" />
                          <span>{t.settings.folderNeedsGrant}</span>
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-pill bg-danger/15 px-2 py-0.5 text-[11px] font-medium text-danger">
                          <AlertTriangleIcon className="size-3" />
                          <span>{t.settings.folderMissing}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {access === "prompt" && session.platform.localFolders !== undefined ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={scanning}
                        onClick={() =>
                          void folderAction(async () => {
                            const ok = await session.platform.localFolders!.requestAccess(
                              folder.path,
                            );
                            if (ok) await scanLibraryFolders(session, folder.id);
                            else toast({ title: t.player.folderAccessDenied, variant: "warning" });
                          })
                        }
                        className="h-7 px-2.5 text-xs"
                      >
                        {t.library.grantAccess}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`${t.library.removeFolder}: ${folder.name}`}
                      disabled={scanning}
                      onClick={() => setFolderToRemove(folder)}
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

      <section className="space-y-5 rounded-2xl border border-border bg-surface p-4 sm:p-6">
        <h3 className="text-base font-semibold text-text">{t.settings.sectionPlaybackPrivacy}</h3>

        <label className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium text-text">{t.settings.historyEnabledLabel}</span>
          <Switch
            checked={settings.playbackHistoryEnabled}
            onCheckedChange={(checked) => void patchSettings({ playbackHistoryEnabled: checked })}
          />
        </label>

        {supportsPersistGrants ? (
          <label className="flex items-start justify-between gap-4 border-t border-border pt-4">
            <span className="space-y-0.5">
              <span className="block text-sm font-medium text-text">
                {t.settings.persistGrantsLabel}
              </span>
              <span className="block text-xs text-text-muted">
                {persistGrants === undefined && diagnostics !== undefined
                  ? locale === "zh-CN" ? "无法读取文件访问设置" : "Could not read file access settings"
                  : t.settings.persistGrantsDescription}
              </span>
            </span>
            <Switch
              checked={persistGrants ?? false}
              disabled={savingGrants || persistGrants === undefined}
              aria-busy={savingGrants}
              aria-label={t.settings.persistGrantsLabel}
              onCheckedChange={(checked) => void handleTogglePersistGrants(checked)}
            />
          </label>
        ) : null}

        {isDesktop ? (
          <div className="space-y-4 border-t border-border pt-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-medium text-text">
                  {t.settings.desktopEngineLabel}
                </span>
                <span className="block text-xs text-text-muted">
                  {hasNativeMpv
                    ? t.settings.desktopEngineDescription
                    : t.settings.desktopEngineUnavailable}
                </span>
              </div>
              <div className="inline-flex shrink-0 items-center rounded-lg border border-border bg-background p-0.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={!hasNativeMpv}
                  variant={desktopEngine === "mpv" && hasNativeMpv ? "secondary" : "ghost"}
                  aria-pressed={desktopEngine === "mpv" && hasNativeMpv}
                  onClick={() => {
                    setDesktopEngine("mpv");
                    writeDesktopEnginePreference("mpv");
                  }}
                  className="h-8 px-3 text-xs"
                >
                  {t.settings.desktopEngineMpv}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={desktopEngine === "webview" || !hasNativeMpv ? "secondary" : "ghost"}
                  aria-pressed={desktopEngine === "webview" || !hasNativeMpv}
                  onClick={() => {
                    setDesktopEngine("webview");
                    writeDesktopEnginePreference("webview");
                  }}
                  className="h-8 px-3 text-xs"
                >
                  {t.settings.desktopEngineWebView}
                </Button>
              </div>
            </div>

            {hasNativeMpv && diagnostics?.nativeEngine?.renderReady && desktopEngine === "mpv" ? (
              <label className="flex items-start justify-between gap-4 border-t border-border/70 pt-3">
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-text">
                    {t.settings.hwdecLabel}
                  </span>
                  <span className="block text-xs text-text-muted">
                    {t.settings.hwdecDescription}
                  </span>
                </span>
                <Switch
                  checked={hwdecEnabled}
                  aria-label={t.settings.hwdecLabel}
                  disabled={savingHwdec}
                  onCheckedChange={(checked) => {
                    const mpv = session.platform.mpv;
                    if (!mpv || savingHwdec) return;
                    setSavingHwdec(true);
                    void mpv.setOptions({ hwdec: checked }).then(() => {
                      setHwdecEnabled(checked);
                      writeHwdecPreference(checked);
                    }).catch(() => {
                      toast({
                        title: locale === "zh-CN" ? "无法切换硬件解码" : "Could not change hardware decoding",
                        variant: "danger",
                      });
                    }).finally(() => setSavingHwdec(false));
                  }}
                />
              </label>
            ) : null}
          </div>
        ) : null}

        {hasDesktopFfmpeg ? (
          <label className="flex items-start justify-between gap-4 border-t border-border pt-4">
            <span className="space-y-0.5">
              <span className="block text-sm font-medium text-text">
                {t.settings.autoConvertLabel}
              </span>
              <span className="block text-xs text-text-muted">
                {t.settings.autoConvertDescription}
              </span>
            </span>
            <Switch
              checked={autoConvert}
              aria-label={t.settings.autoConvertLabel}
              onCheckedChange={(checked) => {
                setAutoConvert(checked);
                writeAutoConvertPreference(checked);
              }}
            />
          </label>
        ) : null}

        <label className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-sm text-text">
          <span>{t.settings.historyRetentionLabel}</span>
          <input
            key={settings.historyRetention}
            type="number"
            min={SETTINGS_LIMITS.historyRetention.min}
            max={SETTINGS_LIMITS.historyRetention.max}
            defaultValue={settings.historyRetention}
            className="h-(--control-height-md) w-28 rounded-control border border-border-strong bg-surface-elevated px-3 text-sm tabular-nums text-text outline-none transition-colors duration-(--motion-fast) focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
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
            <span className="font-mono text-xs text-text-muted">{shownCompletion}%</span>
          </div>
          <Slider
            aria-label={t.settings.completionThresholdLabel}
            min={50}
            max={99}
            step={1}
            value={shownCompletion}
            onValueChange={(pct) => setCompletionDraft(pct)}
            onValueCommit={(pct) => {
              setCompletionDraft(null);
              void patchSettings({ completionThreshold: pct / 100 });
            }}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium text-text">{t.settings.nearStartLabel}</span>
            <span className="font-mono text-xs text-text-muted">{shownNearStart}s</span>
          </div>
          <Slider
            aria-label={t.settings.nearStartLabel}
            min={0}
            max={SETTINGS_LIMITS.nearStartSeconds.max}
            step={5}
            value={shownNearStart}
            onValueChange={(secs) => setNearStartDraft(secs)}
            onValueCommit={(secs) => {
              setNearStartDraft(null);
              void patchSettings({ nearStartSeconds: secs });
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <Button
            type="button"
            size="sm"
            disabled={scanning}
            variant="ghost"
            onClick={() => setConfirmClearOpen(true)}
            className="text-danger"
          >
            {t.settings.clearAllData}
          </Button>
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

        {diagnostics && <PlaybackDiagnostics session={session} diagnostics={diagnostics} preference={desktopEngine} />}
      </section>

      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title={t.settings.clearAllData}
        description={t.settings.clearAllDescription}
        confirmLabel={t.settings.clearAllConfirm}
        destructive
        onConfirm={async () => {
          try {
            await session.clearAllData();
            onFoldersChanged?.();
            await loadAll();
          } catch {
            toast({
              title: locale === "zh-CN" ? "清空数据失败" : "Could not clear library data",
              variant: "danger",
            });
          }
        }}
      />

      {folderToRemove !== undefined ? (
        <ConfirmDialog
          open={folderToRemove !== undefined}
          onOpenChange={(open) => {
            if (!open) setFolderToRemove(undefined);
          }}
          title={t.library.removeFolder}
          description={t.library.removeFolderConfirm(folderToRemove.name)}
          confirmLabel={t.actions.remove}
          destructive
          onConfirm={async () => {
            const target = folderToRemove;
            setFolderToRemove(undefined);
            await folderAction(async () => {
              await session.platform.localFolders?.forget(target.path);
              await session.library.detachFolder(target.id);
            });
          }}
        />
      ) : null}
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuSub>
          <ContextMenuSubTrigger>{t.contextMenu.toggleTheme}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-40">
            <ContextMenuRadioGroup
              value={themeMode}
              onValueChange={(value) => onThemeModeChange(value as ThemeMode)}
            >
              <ContextMenuRadioItem value="dark">{t.theme.dark}</ContextMenuRadioItem>
              <ContextMenuRadioItem value="light">{t.theme.light}</ContextMenuRadioItem>
              <ContextMenuRadioItem value="system">{t.theme.system}</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem onSelect={() => setLocale(locale === "en" ? "zh-CN" : "en")}>
          {t.commandPalette.switchLanguage}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={diagnostics === undefined}
          onSelect={() => {
            void handleCopyJson();
          }}
        >
          {t.actions.copyJson}
        </ContextMenuItem>
        {onShowShortcuts !== undefined ? (
          <ContextMenuItem onSelect={onShowShortcuts}>{t.actions.shortcuts}</ContextMenuItem>
        ) : null}
        {onBackToLibrary !== undefined ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onBackToLibrary}>{t.player.backToLibrary}</ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
