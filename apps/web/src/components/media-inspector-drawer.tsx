import { useEffect, useRef, useState } from "react";

import { isMediaError, type MediaSource } from "@luma/media-core";
import type { MediaJobHandle, RemuxContainer, TranscodePreset } from "@luma/platform";
import {
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  Progress,
  useToast,
} from "@luma/ui";

import { useI18n } from "../lib/i18n";
import type { InspectionReport } from "../lib/playback-plan-runner";
import type { LumaSession } from "../lib/session";
import { InfoIcon } from "./icons";

export interface MediaInspectorDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly session: LumaSession;
  readonly source: MediaSource | undefined;
  readonly report: InspectionReport | undefined;
  readonly onConverted: (source: MediaSource, streamUrl: string) => Promise<void>;
}

function formatDuration(seconds: number | undefined, fallback: string): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return fallback;
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function MediaInspectorDrawer({
  open,
  onOpenChange,
  session,
  source,
  report,
  onConverted,
}: MediaInspectorDrawerProps) {
  const { t } = useI18n();
  const { toast } = useToast();

  const [jobPercent, setJobPercent] = useState<number | null>(null);
  const [jobRunning, setJobRunning] = useState(false);
  const handleRef = useRef<MediaJobHandle | undefined>(undefined);
  const activeRunIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeRunIdRef.current += 1;
      handleRef.current = undefined;
    };
  }, []);

  const durationSeconds = report?.probe?.info.file.duration;

  const updateJobProgress = (seconds: number): void => {
    if (!mountedRef.current) return;
    if (durationSeconds !== undefined && durationSeconds > 0) {
      const pct = Math.round((seconds / durationSeconds) * 100);
      setJobPercent(Math.max(1, Math.min(99, pct)));
      return;
    }
    setJobPercent((prev) => Math.max(prev ?? 1, Math.min(95, Math.round(seconds))));
  };

  const trackJob = (
    runId: number,
    handle: MediaJobHandle,
    targetSource: MediaSource,
  ): void => {
    if (!mountedRef.current || activeRunIdRef.current !== runId) return;
    handleRef.current = handle;

    void handle.done
      .then((result) => {
        if (!mountedRef.current || activeRunIdRef.current !== runId) return;
        setJobRunning(false);
        setJobPercent(100);
        handleRef.current = undefined;
        toast({ title: t.inspector.jobCompleteNotice, variant: "success" });
        void onConverted(targetSource, result.streamUrl);
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || activeRunIdRef.current !== runId) return;
        setJobRunning(false);
        setJobPercent(null);
        handleRef.current = undefined;
        if (isMediaError(error) && error.kind === "aborted") {
          toast({ title: t.inspector.jobCancelledNotice, variant: "info" });
          return;
        }
        const reason = error instanceof Error ? error.message : String(error);
        toast({ title: t.inspector.jobFailedNotice(reason), variant: "danger" });
      });
  };

  const handleRemux = async (container: RemuxContainer): Promise<void> => {
    const startRemux = session.platform.mediaTools.startRemux;
    if (startRemux === undefined || source === undefined || report?.mediaToolInput === undefined) {
      return;
    }
    const runId = activeRunIdRef.current + 1;
    activeRunIdRef.current = runId;
    setJobRunning(true);
    setJobPercent(0);
    try {
      const handle = await startRemux(report.mediaToolInput, container, (seconds) => {
        if (activeRunIdRef.current === runId) updateJobProgress(seconds);
      });
      trackJob(runId, handle, source);
    } catch (error: unknown) {
      if (!mountedRef.current || activeRunIdRef.current !== runId) return;
      setJobRunning(false);
      setJobPercent(null);
      const reason = error instanceof Error ? error.message : String(error);
      toast({ title: t.inspector.jobFailedNotice(reason), variant: "danger" });
    }
  };

  const handleTranscode = async (preset: TranscodePreset): Promise<void> => {
    const startTranscode = session.platform.mediaTools.startTranscode;
    if (
      startTranscode === undefined ||
      source === undefined ||
      report?.mediaToolInput === undefined
    ) {
      return;
    }
    const runId = activeRunIdRef.current + 1;
    activeRunIdRef.current = runId;
    setJobRunning(true);
    setJobPercent(0);
    try {
      const handle = await startTranscode(
        report.mediaToolInput,
        { preset },
        (seconds) => {
          if (activeRunIdRef.current === runId) updateJobProgress(seconds);
        },
      );
      trackJob(runId, handle, source);
    } catch (error: unknown) {
      if (!mountedRef.current || activeRunIdRef.current !== runId) return;
      setJobRunning(false);
      setJobPercent(null);
      const reason = error instanceof Error ? error.message : String(error);
      toast({ title: t.inspector.jobFailedNotice(reason), variant: "danger" });
    }
  };

  const cancelActiveJob = async (): Promise<void> => {
    const handle = handleRef.current;
    if (handle === undefined) return;
    await handle.cancel();
  };

  const strategy = report?.plan.strategy ?? "direct";
  const strategyLabel =
    strategy === "direct"
      ? t.inspector.statusDirect
      : strategy === "remux"
        ? t.inspector.statusRemux
        : strategy === "transcode"
          ? t.inspector.statusTranscode
          : t.inspector.statusUnsupported;

  const strategyClass =
    strategy === "direct"
      ? "border-success/30 bg-success/10 text-success"
      : strategy === "unsupported"
        ? "border-danger/30 bg-danger/10 text-danger"
        : "border-warning/30 bg-warning/10 text-warning";

  const videoTrack = report?.probe?.tracks.video[0];
  const audioTrack = report?.probe?.tracks.audio[0];
  const canConvert =
    report?.mediaToolInput !== undefined &&
    (session.platform.mediaTools.startRemux !== undefined ||
      session.platform.mediaTools.startTranscode !== undefined);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent side="right" className="flex w-full max-w-md flex-col gap-4 overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <DrawerTitle className="flex items-center gap-2 text-base font-semibold">
              <InfoIcon className="shrink-0 text-accent" />
              <span>{t.inspector.title}</span>
            </DrawerTitle>
            <DrawerDescription className="text-xs text-text-muted">
              {t.inspector.subtitle}
            </DrawerDescription>
          </div>
          <DrawerClose asChild>
            <Button type="button" variant="ghost" size="sm">
              {t.actions.close}
            </Button>
          </DrawerClose>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3">
          <span className="text-xs font-medium text-text-muted">{t.inspector.engineLabel}</span>
          <div className="flex items-center gap-2">
            <span className="rounded-pill border border-border bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-text">
              {session.player.engineKind()}
            </span>
            <span className={`rounded-pill border px-2.5 py-0.5 text-xs font-medium ${strategyClass}`}>
              {strategyLabel}
            </span>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-surface p-3.5 text-sm">
          <div className="min-w-0">
            <dt className="text-xs text-text-muted">{t.inspector.containerLabel}</dt>
            <dd className="truncate font-medium text-text">
              {report?.containerName ?? t.common.unknownDuration}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-text-muted">{t.inspector.durationLabel}</dt>
            <dd className="font-medium text-text">
              {formatDuration(durationSeconds, t.common.unknownDuration)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-text-muted">{t.inspector.videoCodecLabel}</dt>
            <dd className="truncate font-medium text-text">
              {videoTrack?.codec ?? "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-text-muted">{t.inspector.resolutionLabel}</dt>
            <dd className="font-medium text-text">
              {videoTrack?.width !== undefined && videoTrack.height !== undefined
                ? `${videoTrack.width}x${videoTrack.height}`
                : "—"}
            </dd>
          </div>
          <div className="col-span-2 min-w-0">
            <dt className="text-xs text-text-muted">{t.inspector.audioCodecLabel}</dt>
            <dd className="truncate font-medium text-text">
              {audioTrack
                ? [
                    audioTrack.codec,
                    audioTrack.channelLayout ??
                      (audioTrack.channels !== undefined ? `${audioTrack.channels}ch` : undefined),
                    audioTrack.sampleRate !== undefined ? `${audioTrack.sampleRate} Hz` : undefined,
                  ]
                    .filter((part): part is string => part !== undefined)
                    .join(" · ")
                : "—"}
            </dd>
          </div>
        </dl>

        {report !== undefined && strategy !== "direct" ? (
          <section className="space-y-2 rounded-xl border border-warning/30 bg-warning/10 p-3.5 text-sm">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-warning">
              {t.inspector.blockersHeading}
            </h3>
            <p className="font-medium text-text">{report.explanation.headline}</p>
            {report.explanation.codecLine === undefined ? null : (
              <p className="text-xs text-text-muted">{report.explanation.codecLine}</p>
            )}
            <p className="text-xs text-text-muted">{report.explanation.explanation}</p>
          </section>
        ) : null}

        <section className="space-y-3 rounded-xl border border-border bg-surface p-3.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            {t.inspector.suggestionHeading}
          </h3>

          {canConvert ? (
            <div className="flex flex-col gap-2">
              {session.platform.mediaTools.startRemux !== undefined ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={jobRunning}
                  onClick={() => void handleRemux("mp4")}
                >
                  {t.inspector.remuxToMp4}
                </Button>
              ) : null}
              {session.platform.mediaTools.startTranscode !== undefined ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={jobRunning}
                    onClick={() => void handleTranscode("h264-balanced")}
                  >
                    {t.inspector.transcodeH264}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={jobRunning}
                    onClick={() => void handleTranscode("h264-small")}
                  >
                    {t.inspector.transcodeSmall}
                  </Button>
                </>
              ) : null}

              {jobRunning && jobPercent !== null ? (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between text-xs text-text-muted">
                    <span>{t.inspector.jobProgress(jobPercent)}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void cancelActiveJob()}
                    >
                      {t.inspector.cancelJob}
                    </Button>
                  </div>
                  <Progress value={jobPercent} max={100} />
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-text-muted">{t.inspector.desktopRequiredNote}</p>
          )}
        </section>
      </DrawerContent>
    </Drawer>
  );
}
