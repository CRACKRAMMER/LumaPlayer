import { useLayoutEffect, useRef, useState } from "react";

import { isMediaError, type MediaSource } from "@luma/media-core";
import type { MediaJobHandle, TranscodePreset } from "@luma/platform";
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
import { toMediaToolSourceInput, type InspectionReport } from "../lib/playback-plan-runner";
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

interface ConversionJob {
  handle?: MediaJobHandle;
}

async function cancelJob(handle: MediaJobHandle): Promise<void> {
  try {
    await handle.cancel();
  } catch {
    // The shell may have already stopped. The caller has detached this job
    // and observes its completion separately, even if cancellation fails.
  }
}

export function MediaInspectorDrawer(props: MediaInspectorDrawerProps) {
  return <SourceInspector key={props.source?.id} {...props} />;
}

function SourceInspector({
  open,
  onOpenChange,
  session,
  source,
  report,
  onConverted,
}: MediaInspectorDrawerProps) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const { toast } = useToast();

  const [jobPercent, setJobPercent] = useState<number | null>(null);
  const activeJob = useRef<ConversionJob | undefined>(undefined);
  const jobRunning = jobPercent !== null;
  const durationSeconds = report?.probe?.info.file.duration;
  const hasDuration =
    durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0;
  const progress = hasDuration || jobPercent === 100 ? jobPercent : null;
  const progressLabel =
    progress === null ? (zh ? "正在转换…" : "Converting…") : t.inspector.jobProgress(progress);
  const tools = session.platform.mediaTools;
  const input = report?.mediaToolInput;
  const canConvert =
    source !== undefined &&
    input?.path !== undefined &&
    input.path === toMediaToolSourceInput(source)?.path &&
    tools.available.includes("ffmpeg") &&
    (tools.startRemux !== undefined || tools.startTranscode !== undefined);

  useLayoutEffect(() => {
    return () => {
      const job = activeJob.current;
      activeJob.current = undefined;
      if (job?.handle) void cancelJob(job.handle);
    };
  }, []);

  const cancelActiveJob = (): void => {
    const job = activeJob.current;
    if (!job) return;
    activeJob.current = undefined;
    setJobPercent(null);
    if (job.handle) void cancelJob(job.handle);
    toast({ title: t.inspector.jobCancelledNotice, variant: "info" });
  };

  const convert = async (mode: "mp4" | TranscodePreset): Promise<void> => {
    if (!canConvert || activeJob.current) return;
    const job: ConversionJob = {};
    activeJob.current = job;
    setJobPercent(0);
    const onProgress = (seconds: number) => {
      if (activeJob.current !== job || !Number.isFinite(seconds)) return;
      if (hasDuration) {
        const pct = Math.round((seconds / durationSeconds) * 100);
        setJobPercent(Math.max(1, Math.min(99, pct)));
      }
    };

    try {
      const handle =
        mode === "mp4"
          ? await tools.startRemux?.(input, "mp4", onProgress)
          : await tools.startTranscode?.(input, { preset: mode }, onProgress);
      if (!handle) return;
      // A cancellation or source change can precede the start IPC response.
      // Observe done even then: the shell can deliver cancellation as a rejection.
      if (activeJob.current !== job) {
        void handle.done.catch(() => {});
        void cancelJob(handle);
        return;
      }
      job.handle = handle;
      const result = await handle.done;
      if (activeJob.current !== job) return;
      job.handle = undefined;
      setJobPercent(100);
      await onConverted(source, result.streamUrl);
      if (activeJob.current === job) {
        toast({ title: t.inspector.jobCompleteNotice, variant: "success" });
      }
    } catch (error: unknown) {
      if (activeJob.current !== job) return;
      if (isMediaError(error) && error.kind === "aborted") {
        toast({ title: t.inspector.jobCancelledNotice, variant: "info" });
      } else {
        const reason = error instanceof Error ? error.message : String(error);
        toast({ title: t.inspector.jobFailedNotice(reason), variant: "danger" });
      }
    } finally {
      if (activeJob.current === job) {
        activeJob.current = undefined;
        setJobPercent(null);
      }
    }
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

  const blocker = report?.plan.blocker;
  const blockerLabel = blocker?.codec ?? report?.containerName;
  const videoTrack = report?.probe?.tracks.video.find((track) => !track.isAttachedPicture);
  const audioTrack = report?.probe?.tracks.audio[0];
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
            <span
              className={`rounded-pill border px-2.5 py-0.5 text-xs font-medium ${strategyClass}`}
            >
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
            <dd className="truncate font-medium text-text">{videoTrack?.codec ?? "—"}</dd>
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
            <p className="font-medium text-text">
              {zh
                ? `当前播放引擎无法直接播放 ${blockerLabel}。`
                : `This player cannot play ${blockerLabel} directly.`}
            </p>
            {!canConvert ? (
              <p className="text-xs text-text-muted">
                {zh
                  ? "转换需要使用本地媒体文件，并在桌面端安装 FFmpeg。"
                  : "Conversion requires a local file and FFmpeg on the desktop."}
              </p>
            ) : null}
          </section>
        ) : null}

        {canConvert ? (
          <section className="space-y-3 rounded-xl border border-border bg-surface p-3.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              {t.inspector.suggestionHeading}
            </h3>

            <div className="flex flex-col gap-2">
              {tools.startRemux !== undefined ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={jobRunning}
                  onClick={() => void convert("mp4")}
                >
                  {t.inspector.remuxToMp4}
                </Button>
              ) : null}
              {tools.startTranscode !== undefined ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={jobRunning}
                    onClick={() => void convert("h264-balanced")}
                  >
                    {t.inspector.transcodeH264}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={jobRunning}
                    onClick={() => void convert("h264-small")}
                  >
                    {t.inspector.transcodeSmall}
                  </Button>
                </>
              ) : null}

              {jobPercent !== null ? (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between text-xs text-text-muted">
                    <span>{progressLabel}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={jobPercent === 100}
                      onClick={cancelActiveJob}
                    >
                      {t.inspector.cancelJob}
                    </Button>
                  </div>
                  <Progress label={progressLabel} value={progress} max={100} />
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
