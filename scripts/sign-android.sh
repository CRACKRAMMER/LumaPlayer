#!/usr/bin/env bash
# Sign only a locally built universal release. No secrets are passed as arguments.
set -euo pipefail
cd "$(dirname "$0")/.."
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Android/Sdk"}}
tools=${ANDROID_BUILD_TOOLS:-$(find "$sdk/build-tools" -name apksigner -printf '%h\n' | sort -V | tail -1)}
input=src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
for file in "$input" keystore/{luma-release.p12,store.pass,release.der} "$tools"/{apksigner,aapt,zipalign}; do
  if [[ ! -s "$file" ]]; then echo "Missing $file" >&2; exit 1; fi
done
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"$tools/aapt" dump badging "$input" > "$work/meta"
grep -F "package: name='app.luma.desktop'" "$work/meta" | grep -F "versionName='$version'"
if grep -q '^application-debuggable' "$work/meta"; then exit 1; fi
unzip -Z1 "$input" > "$work/files"
for abi in arm64-v8a x86_64; do
  grep -Fx "lib/$abi/libluma_desktop_lib.so" "$work/files"
done
"$tools/zipalign" -P 16 -f 4 "$input" "$work/aligned.apk"
"$tools/apksigner" sign --ks keystore/luma-release.p12 --ks-key-alias luma \
  --ks-pass file:keystore/store.pass --v4-signing-enabled false \
  --out "$work/signed.apk" "$work/aligned.apk"
"$tools/zipalign" -c -P 16 4 "$work/signed.apk"
"$tools/apksigner" verify --verbose --print-certs "$work/signed.apk" | tee "$work/cert"
grep -Fxq "Signer #1 certificate SHA-256 digest: $(sha256sum keystore/release.der | cut -d' ' -f1)" "$work/cert"
install -Dm644 "$work/signed.apk" "releases/Luma_${version}_android_universal.apk"
