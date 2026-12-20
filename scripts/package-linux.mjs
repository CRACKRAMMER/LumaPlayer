// Tauri's GStreamer bundler assumes Debian's directory layout. Discover the
// host paths, and stage playback plugins separately from capture/GUI plugins.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const variable = (name) =>
  execFileSync("pkg-config", ["--variable=" + name, "gstreamer-1.0"], { encoding: "utf8" }).trim();
const source = process.env.GSTREAMER_PLUGINS_DIR || variable("pluginsdir");
const helpers = process.env.GSTREAMER_HELPERS_DIR || variable("pluginscannerdir");
const required = [
  "app",
  "autodetect",
  "debugutilsbad",
  "coreelements",
  "playback",
  "typefindfunctions",
  "audioconvert",
  "audioresample",
  "volume",
  "audioparsers",
  "videoparsersbad",
  "videoconvertscale",
  "isomp4",
  "matroska",
  "libav",
  "vpx",
  "opus",
  "vorbis",
  "ogg",
  "flac",
  "wavparse",
];
const optional = [
  "alsa",
  "pulseaudio",
  "pipewire",
  "audiomixer",
  "audiofx",
  "audiotestsrc",
  "audiorate",
  "opengl",
  "videorate",
  "videofilter",
  "videocrop",
  "deinterlace",
  "compositor",
  "subparse",
  "subenc",
  "assrender",
  "a52dec",
  "dav1d",
  "pango",
  "gio",
  "soup",
  "adaptivedemux2",
  "dash",
  "hls",
  "mpegtsdemux",
  "mpegpsdemux",
  "flv",
  "avi",
  "asf",
  "rawparse",
  "id3demux",
  "apetag",
  "icydemux",
  "mpg123",
  "aom",
  "de265",
  "openh264",
  "faad",
  "opusparse",
  "theora",
  "jpeg",
  "png",
  "wavpack",
  "aiff",
  "taglib",
  "mse",
  "tcp",
  "udp",
  "rtp",
  "rtpmanager",
  "rtsp",
];
if (
  !["alsa", "pulseaudio", "pipewire"].some((name) =>
    existsSync(join(source, "libgst" + name + ".so")),
  )
) {
  throw new Error("Install a GStreamer audio output plugin (PulseAudio, PipeWire or ALSA).");
}
const stage = mkdtempSync(join(tmpdir(), "luma-gst-"));
try {
  for (const subdir of ["plugins", "helpers"]) mkdirSync(join(stage, subdir));
  for (const name of [...required, ...optional]) {
    const file = "libgst" + name + ".so";
    if (required.includes(name) || existsSync(join(source, file))) {
      copyFileSync(join(source, file), join(stage, "plugins", file));
    }
  }
  copyFileSync(join(helpers, "gst-plugin-scanner"), join(stage, "helpers/gst-plugin-scanner"));
  const result = spawnSync("pnpm", ["tauri", ...process.argv.slice(2)], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_STRIP: "true",
      GSTREAMER_PLUGINS_DIR: join(stage, "plugins"),
      GSTREAMER_HELPERS_DIR: join(stage, "helpers"),
    },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(stage, { recursive: true, force: true });
}
