[English](PACKAGING.md) | 简体中文

# 构建和发布 Luma

从 [GitHub Releases](https://github.com/CRACKRAMMER/LumaPlayer/releases/latest) 获取 Android ARM64 与 x86_64 通用签名 APK、Linux x86_64 AppImage、Windows x64 NSIS 安装程序、Apple Silicon DMG 和 `SHA256SUMS`。Windows 和 macOS 暂无发行者签名，macOS 暂未公证。

## 环境与检查

在仓库根目录使用 Node 24、项目指定的 pnpm、`rust-toolchain.toml` 指定的 Rust、FFmpeg 和目标系统的 Tauri 构建依赖。Linux 原生解码测试使用 libmpv。依赖清单见 [CI 工作流](../.github/workflows/pre-release.yml)。可选 PrismDesign 专业组件使用[正式版 GitHub 1.1.0 归档](../vendor/README.md)。

```sh
pnpm install --frozen-lockfile
pnpm fixtures
pnpm verify
pnpm build
pnpm desktop:build
pnpm verify:desktop
pnpm exec playwright install chromium webkit
pnpm exec playwright test --project=chromium --project=webkit
cargo fmt --all --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --workspace --locked
```

网页静态文件位于 `apps/web/dist`，以 HTTPS 或 localhost 提供。原生端嵌入 `apps/desktop/dist`。变更声波图标母版后，在构建前执行 `pnpm icons` 重新生成各端图标。

## 各平台打包

| 平台 | 在对应构建机执行 |
| --- | --- |
| Linux x86_64 | `pnpm desktop:package:linux --ci --bundles appimage -- --locked` |
| Windows x64 | `pnpm tauri build --ci --bundles nsis -- --locked` |
| macOS ARM64 | `pnpm tauri build --ci --bundles dmg -- --locked` |
| Android | `pnpm tauri android build --ci --apk --target aarch64 x86_64` |

Linux 需要 WebKitGTK 4.1、GStreamer 开发文件、播放插件、音频输出和提供 libmpv.so.2 的软件包。脚本准备插件、扫描器、原生库与许可文件，并将新生成的 AppImage 复制到 `releases/`。Ubuntu 24.04 构建包含播放所需的 JACK、PipeWire、ALSA 和 libusb 客户端库。原生播放优先使用系统的 PipeWire、ALSA 和 JACK 客户端，以匹配本机插件和配置，缺少客户端时使用随包库。音频服务和显卡驱动由运行系统提供。随包的库会影响所需的 glibc 版本，请选用符合发布目标的构建环境。执行 `chmod +x Luma_*.AppImage` 后直接运行。若无法使用 FUSE，可加 `--appimage-extract-and-run`。

Android 使用 JDK 21、SDK 36、NDK 29。通过 `rustup target add aarch64-linux-android x86_64-linux-android` 安装 Rust 目标。根据[本地签名说明](../releases/README.md)准备被忽略的 `keystore/`，在通用 APK 构建完成后执行 `bash scripts/sign-android.sh`。脚本核对包名、版本、两种架构、对齐、签名和证书指纹。独立发行需自己的签名身份。请勿提交密钥、密码、未签名包或调试 APK。

## 发布步骤

1. 对齐各工作区、Cargo、Tauri 和锁文件版本。检查暂存区、历史及产物里是否有凭据、个人路径和本地验收日志。
2. 核对目标提交的所有 CI 检查。工作流对仓库只有读取权限，上传桌面产物。Android 在发行机本地签名。
3. 核对图标、架构、原生库、Android 证书和[第三方许可](THIRD_PARTY.md)。仅向草稿上传四个对应版本安装包与 SHA-256 清单，逐项比对远端摘要。
4. 标签和发布版本应指向同一已审核提交。发布后验证公开页面、下载文件和版本说明中的验证范围。

将安装包与清单放在同一目录。Linux 执行 `sha256sum -c SHA256SUMS`，macOS 执行 `shasum -a 256 -c SHA256SUMS`。Windows 可用 `Get-FileHash -Algorithm SHA256 .\\Luma_*_x64-setup.exe` 比对对应条目。
