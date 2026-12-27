// Tauri's GStreamer bundler assumes Debian's directory layout. Discover the
// host paths, and stage playback plugins separately from capture/GUI plugins.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

function findHostLibmpv() {
  const candidates = [];
  try {
    const libdir = execFileSync("pkg-config", ["--variable=libdir", "mpv"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (libdir) candidates.push(join(libdir, "libmpv.so.2"));
  } catch {
    // pkg-config mpv unavailable; fall back to standard system library directories.
  }
  candidates.push(
    "/usr/lib/libmpv.so.2",
    "/usr/lib64/libmpv.so.2",
    "/usr/lib/x86_64-linux-gnu/libmpv.so.2",
    "/usr/lib/aarch64-linux-gnu/libmpv.so.2",
  );
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return realpathSync(candidate);
    }
  }
  return undefined;
}

// linuxdeploy normally leaves these libraries on the host. They can be hard
// dependencies of libmpv or libavdevice even when using another audio output.
// Only stage libraries the distribution's mpv actually uses.
function stagePlaybackLibraries(mpv, stage, files) {
  const dependencies = execFileSync("ldd", [mpv], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  const needed = new Set(
    dependencies
      .trim()
      .split(/\n/)
      .map((line) => line.trim().split(/\s+/)[0]),
  );
  const libraries = [
    ["libmpv.so.2", "libmpv2"],
    ["libjack.so.0", "libjack-jackd2-0"],
    ["libpipewire-0.3.so.0", "libpipewire-0.3-0t64"],
    ["libasound.so.2", "libasound2t64"],
    ["libusb-1.0.so.0", "libusb-1.0-0"],
  ];
  for (const [name, pkg] of libraries) {
    if (name !== "libmpv.so.2" && !needed.has(name)) continue;
    const source = name === "libmpv.so.2" ? mpv : join(dirname(mpv), name);
    const target = join(stage, "lib", name);
    copyFileSync(source, target);
    files[`usr/lib/${name}`] = target;
    const notice = `usr/share/doc/${pkg}/copyright`;
    if (existsSync("/" + notice)) files[notice] = realpathSync("/" + notice);
  }
}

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
const started = Date.now();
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

  // Bundle host libmpv.so.2 into Luma.AppDir/usr/lib/ so the AppImage runs the
  // native libmpv engine out-of-the-box without requiring system mpv installed.
  const tauriArgs = ["tauri", ...process.argv.slice(2)];
  const hostLibmpv = findHostLibmpv();
  if (hostLibmpv && process.argv[2] === "build") {
    mkdirSync(join(stage, "lib"), { recursive: true });
    const files = {
      "usr/share/doc/luma/THIRD_PARTY.md": realpathSync("docs/THIRD_PARTY.md"),
      "usr/share/doc/luma/LICENSE": realpathSync("LICENSE"),
    };
    stagePlaybackLibraries(hostLibmpv, stage, files);
    for (const [id, debian] of [
      ["GPL-2.0-or-later", "GPL-2"],
      ["LGPL-2.1-or-later", "LGPL-2.1"],
      ["GPL-3.0-or-later", "GPL-3"],
      ["LGPL-3.0-or-later", "LGPL-3"],
    ]) {
      const license = [
        `/usr/share/licenses/spdx/${id}.txt`,
        `/usr/share/common-licenses/${debian}`,
      ].find(existsSync);
      if (license) files[`usr/share/doc/luma/${id}.txt`] = license;
    }
    const extraConfig = JSON.stringify({
      bundle: {
        linux: {
          appimage: {
            files,
          },
        },
      },
    });
    const separator = tauriArgs.indexOf("--");
    tauriArgs.splice(separator < 0 ? tauriArgs.length : separator, 0, "--config", extraConfig);
    console.log(`Bundling native libmpv -> usr/lib/libmpv.so.2 (from ${hostLibmpv})`);
  } else if (process.argv[2] === "build") {
    console.warn(
      "Warning: libmpv.so.2 not found on host; AppImage will fall back to WebView engine.",
    );
  }

  const result = spawnSync("pnpm", tauriArgs, {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_STRIP: "true",
      GSTREAMER_PLUGINS_DIR: join(stage, "plugins"),
      GSTREAMER_HELPERS_DIR: join(stage, "helpers"),
    },
  });
  if (result.error) throw result.error;
  const exitStatus = result.status ?? 1;
  process.exitCode = exitStatus;

  // Never copy a stale AppImage when only a binary or another bundle was built.
  if (exitStatus === 0 && process.argv[2] === "build") {
    const tauriConf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    const arch = { x64: "amd64", arm64: "aarch64" }[process.arch] ?? process.arch;
    const appImageName = `Luma_${tauriConf.version}_${arch}.AppImage`;
    const builtAppImage = join("src-tauri/target/release/bundle/appimage", appImageName);
    if (existsSync(builtAppImage) && statSync(builtAppImage).mtimeMs >= started) {
      mkdirSync("releases", { recursive: true });
      const target = join("releases", appImageName);
      copyFileSync(builtAppImage, target);
      console.log(`Synced latest AppImage -> ${target}`);
    }
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
