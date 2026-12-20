import { describeCapabilities } from "@luma/media-core";
import type { PlatformDiagnostics } from "@luma/platform";
import { FilmIcon, MusicIcon, FileVideoIcon } from "./icons";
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
}: {
  session: LumaSession;
  diagnostics: PlatformDiagnostics;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const rows = describeCapabilities(session.capabilities());
  const { capabilities, info } = diagnostics;
  const levels = {
    supported: zh ? "支持直放" : "Direct play",
    unknown: zh ? "需试播" : "Try playback",
    unsupported: zh ? "未检测到支持" : "No support detected",
  };
  const colors = { supported: "bg-success", unknown: "bg-warning", unsupported: "bg-text-muted" };
  const missingPlugins =
    info.os === "linux" &&
    rows
      .filter((row) => row.group === "Video" || row.group === "Audio")
      .every((row) => row.level === "unsupported");
  const ffmpeg = session.platform.mediaTools.available.includes("ffmpeg");
  const runtime = [
    [
      t.settings.runtimeLabel,
      [diagnostics.platform, info.os, info.arch].filter(Boolean).join(" · "),
    ],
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
      <p className="text-sm leading-relaxed text-text-muted">
        {zh
          ? "以下是播放引擎预估的直放能力。实际播放还取决于文件的封装、编码和音轨组合。"
          : "These estimates come from the playback engine. Actual playback depends on the combination of container, codec and audio tracks."}
      </p>
      {missingPlugins && (
        <p role="alert" className="rounded-xl bg-warning/10 p-3 text-sm text-warning">
          {zh
            ? "未检测到音视频解码器。请检查 GStreamer 插件，或使用包含解码插件的新版 AppImage。"
            : "No audio or video decoders detected. Check your GStreamer plugins or use the AppImage with bundled codecs."}
        </p>
      )}
      <div className="flex flex-wrap gap-4 text-xs text-text-muted">
        {(["supported", "unknown", "unsupported"] as const).map((level) => (
          <span key={level} className="inline-flex items-center gap-1.5">
            <span className={`size-2 rounded-full ${colors[level]}`} />
            {levels[level]}
          </span>
        ))}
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
                .map((row) => (
                  <li
                    key={row.label}
                    title={levels[row.level]}
                    className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text"
                  >
                    <span
                      aria-hidden="true"
                      className={`size-2 rounded-full ${colors[row.level]}`}
                    />
                    {row.label === "matroska"
                      ? "MKV"
                      : row.label === "webm"
                        ? "WebM"
                        : row.label.toUpperCase()}
                    <span className="sr-only">{levels[row.level]}</span>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      {ffmpeg && (
        <p className="text-sm text-text-muted">
          {zh
            ? "已检测到 FFmpeg。若本地文件无法直放，可在播放页的「更多 → 媒体诊断」中尝试转封装或转码。"
            : "FFmpeg is available. If a local file fails to play, try remuxing or transcoding it in More → Inspector."}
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
              <dd className="text-end text-text">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
