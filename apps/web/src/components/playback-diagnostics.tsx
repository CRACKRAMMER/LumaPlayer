import { describeCapabilities } from "@luma/media-core";
import type { PlatformDiagnostics } from "@luma/platform";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  FileVideoIcon,
  FilmIcon,
  InfoIcon,
  MusicIcon,
} from "./icons";
import type { DesktopEnginePreference } from "../lib/desktop-preferences";
import { useI18n } from "../lib/i18n";
import type { LumaSession } from "../lib/session";

const integrations = [
  ["directoryScanning", "文件夹扫描", "Folder scanning"],
  ["persistentStorage", "本地存储", "Local storage"],
  ["nativeDialogs", "系统文件选择器", "System dialogs"],
  ["revealInFolder", "在文件夹中显示", "Show in folder"],
  ["mediaControls", "系统媒体键", "Media keys"],
  ["alwaysOnTop", "窗口置顶", "Always on top"],
  ["launchArguments", "启动时打开文件", "Open on launch"],
  ["notifications", "系统通知", "Notifications"],
  ["singleInstance", "单实例运行", "Single instance"],
] as const;

const apiNames: Record<string, string> = {
  "Media Source Extensions": "媒体源扩展",
  "Native HLS": "原生 HLS",
  "Web Audio": "网页音频",
  "Picture in Picture": "画中画",
  Fullscreen: "全屏",
  "Media Session": "媒体会话",
};

const groups = [
  ["Video", "视频编码", FilmIcon],
  ["Audio", "音频编码", MusicIcon],
  ["Container", "封装格式", FileVideoIcon],
] as const;

export function PlaybackDiagnostics({
  session,
  diagnostics,
  preference,
}: {
  session: LumaSession;
  diagnostics: PlatformDiagnostics;
  preference: DesktopEnginePreference;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const rows = describeCapabilities(session.capabilities());
  const { capabilities, info } = diagnostics;
  const levels = {
    supported: zh ? "支持直放" : "Direct play",
    unknown: zh ? "需试播" : "Try playback",
    containerDepends: zh ? "视编码直放" : "Codec-dependent",
    unsupported: zh ? "未检测到支持" : "No support detected",
  };
  const missingPlugins =
    info.os === "linux" &&
    rows
      .filter((row) => row.group === "Video" || row.group === "Audio")
      .every((row) => row.level === "unsupported");
  const ffmpeg = session.platform.mediaTools.available.includes("ffmpeg");
  const nativeEngine = diagnostics.nativeEngine;
  const mpvPreferred = nativeEngine?.available && preference === "mpv";
  const nativeVideo = mpvPreferred && nativeEngine.renderReady;
  const webView = diagnostics.platform === "desktop";
  const runtime = [
    [
      t.settings.runtimeLabel,
      [diagnostics.platform, info.os, info.arch].filter(Boolean).join(" · "),
    ],
    ...(nativeEngine !== undefined
      ? [
          [
            zh ? "原生解码引擎" : "Native playback engine",
            nativeEngine.available
              ? [nativeEngine.version ?? "libmpv", nativeEngine.apiVersion ? `API ${nativeEngine.apiVersion}` : undefined]
                  .filter(Boolean)
                  .join(" · ")
              : t.settings.unavailable,
          ] as const,
        ]
      : []),
    [t.settings.storageKindLabel, diagnostics.storage.kind],
    [t.settings.probeEngineLabel, capabilities.probeEngine],
    [
      zh ? "网络访问" : "Network",
      capabilities.proxiedNetwork ? (zh ? "应用代理" : "Proxy") : zh ? "直连" : "Direct",
    ],
    ...integrations.map(([key, cn, en]) => [
      zh ? cn : en,
      capabilities[key] ? t.settings.supported : t.settings.unavailable,
    ]),
    ...rows
      .filter((row) => row.group === "API")
      .map((row) => [
        zh ? (apiNames[row.label] ?? row.label) : row.label,
        row.level === "supported"
          ? t.settings.supported
          : row.level === "unknown"
            ? zh
              ? "未知"
              : "Unknown"
            : t.settings.unavailable,
      ]),
  ];

  return (
    <div className="space-y-4" data-slot="playback-diagnostics">
      {mpvPreferred ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-success/30 bg-success/10 p-3.5 text-sm text-text"
        >
          <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success" />
          <div className="space-y-1">
            <p className="font-medium text-text">
              {nativeVideo
                ? zh ? "优先使用 libmpv 播放音视频" : "libmpv preferred for video and audio"
                : zh ? "libmpv 音频可用，视频使用 WebView" : "libmpv audio available, video uses WebView"}
            </p>
            <p className="text-xs leading-relaxed text-text-muted">
              {nativeVideo
                ? zh ? "实际解码方式取决于文件、显卡和驱动。引擎偏好在下次打开媒体时生效。"
                  : "Decoding depends on the file, GPU and driver. Your preference applies the next time you open media."
                : zh ? "原生视频渲染尚未就绪。请参考下方 WebView 的视频格式检测。"
                  : "Native video rendering is unavailable. Check the WebView video estimates below."}
            </p>
          </div>
        </div>
      ) : null}
      <div className="space-y-1">
        <h4 className="font-medium text-text">
          {webView ? zh ? "WebView 直放能力" : "WebView playback support"
            : zh ? "浏览器直放能力" : "Browser playback support"}
        </h4>
        <p className="text-sm leading-relaxed text-text-muted">
          {mpvPreferred
            ? zh ? "下方结果仅来自 WebView，不代表 libmpv 的解码能力。"
              : "These estimates apply only to WebView. libmpv has a separate set of decoders."
            : zh ? "实际播放取决于文件的封装、编码和音轨组合。"
              : "Actual playback depends on the combination of container, codec and audio tracks."}
        </p>
      </div>
      {missingPlugins && !nativeVideo && (
        <p role="alert" className="rounded-xl bg-warning/10 p-3 text-sm text-warning">
          {zh
            ? "WebView 未报告可用的解码器。请检查 GStreamer 插件，或使用随附插件的 AppImage。"
            : "WebView reported no available decoders. Check your GStreamer plugins or use the AppImage with bundled codecs."}
        </p>
      )}
      <div className="flex flex-wrap gap-4 text-xs text-text-muted">
        <span className="inline-flex items-center gap-1.5">
          <CheckCircleIcon className="size-3.5 text-success" />
          {levels.supported}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <InfoIcon className="size-3.5 text-accent" />
          {levels.containerDepends}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <AlertTriangleIcon className="size-3.5 text-warning" />
          {levels.unknown}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-full bg-text-subtle/70" />
          {levels.unsupported}
        </span>
      </div>
      <div className="divide-y divide-border rounded-xl bg-background/70 px-4">
        {groups.map(([group, name, Icon]) => (
          <section key={group} className="grid items-start gap-3 py-4 sm:grid-cols-[7rem_1fr]">
            <h4 className="flex items-center gap-2 text-sm font-medium text-text sm:pt-1">
              <Icon className="size-4 text-accent" />
              {zh ? name : group}
            </h4>
            <ul className="flex flex-wrap gap-2">
              {rows
                .filter((row) => row.group === group)
                .map((row) => {
                  const isContainerMaybe = group === "Container" && row.level === "unknown";
                  const statusLabel = isContainerMaybe ? levels.containerDepends : levels[row.level];
                  const tooltipText = isContainerMaybe
                    ? zh
                      ? "封装容器已识别，能否原生直放取决于内部音视频编码"
                      : "Direct playback depends on the codecs in this container"
                    : row.level === "unsupported" && ffmpeg
                      ? zh
                        ? "未检测到直放支持，桌面端可尝试用 FFmpeg 转封装或转码本地文件"
                        : "Try remuxing or transcoding a local file with FFmpeg on desktop"
                      : statusLabel;
                  return (
                    <li
                      key={row.label}
                      title={tooltipText}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text"
                    >
                      {row.level === "supported" ? (
                        <CheckCircleIcon className="size-3.5 text-success" />
                      ) : isContainerMaybe ? (
                        <InfoIcon className="size-3.5 text-accent" />
                      ) : row.level === "unknown" ? (
                        <AlertTriangleIcon className="size-3.5 text-warning" />
                      ) : (
                        <span aria-hidden="true" className="size-2 rounded-full bg-text-subtle/70" />
                      )}
                      {row.label === "matroska"
                        ? "MKV"
                        : row.label === "webm"
                          ? "WebM"
                          : row.label.toUpperCase()}
                      <span className="sr-only">{statusLabel}</span>
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
      {ffmpeg && (
        <p className="text-sm text-text-muted">
          {zh
            ? "已检测到 FFmpeg。若本地文件无法直放或出现黑屏，可在播放舞台提示卡片或顶栏「媒体诊断」中一键转封装/转码。"
            : "FFmpeg is available. If a local file fails to play or shows a black screen, convert it from the stage recovery card or Inspector in the player toolbar."}
        </p>
      )}
      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer text-sm font-medium text-text">
          {zh ? "系统集成与运行环境" : "System integration and runtime"}
        </summary>
        <dl className="mt-3 grid gap-x-8 text-sm sm:grid-cols-2">
          {runtime.map(([name, value]) => (
            <div key={name} className="flex justify-between gap-3 border-b border-border/60 py-2">
              <dt className="text-text-muted">{name}</dt>
              <dd className="min-w-0 text-end text-text wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
