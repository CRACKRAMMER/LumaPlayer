# 本地构建与签名

安装包和校验文件保存在本目录，Git 只跟踪本文和忽略规则。发布附件由维护者在 GitHub Releases 草稿中核对，工作流没有发布权限。

## Android

Linux 构建机需要 JDK 21、Android SDK 36、NDK 29、Rust Android 目标和 pnpm 工作区依赖。在项目根目录执行以下命令。

```sh
rustup target add aarch64-linux-android x86_64-linux-android
pnpm tauri android build --ci --apk --target aarch64 x86_64
bash scripts/sign-android.sh
```

维护者从安全备份恢复本地 `keystore/`，内含 `luma-release.p12`（别名 `luma`）、`store.pass` 和公钥证书 `release.der`。目录权限设为 700，文件设为 600。独立发行版本需使用自己的签名。脚本核对包名、版本、两种架构、对齐和签名后生成 `Luma_<版本>_android_universal.apk`。勿上传密钥、密码或调试包。调试版与发行版签名不同，切换前请备份数据。

## Linux

安装 GStreamer 和播放插件后运行 `pnpm desktop:package:linux --bundles appimage`。将 `src-tauri/target/release/bundle/appimage/` 中的 AppImage 复制到本目录。若 FUSE 不可用，可加 `--appimage-extract-and-run` 启动。

## 校验

将发行附件和 `SHA256SUMS` 放在同一目录，在该目录运行 `sha256sum -c SHA256SUMS`。

## 应用图标

`pnpm icons` 从同一母版生成 Web、桌面和 Android 资源。Wayland 下独立运行 AppImage 时，Luma 会在用户数据目录（默认 `~/.local/share`）写入 `applications/app.luma.player.desktop` 和 `app.luma.player/icon.png`，供窗口管理器识别图标。该条目不显示在应用菜单中，不修改默认播放器。删除便携版时可一并删除这两个文件。
