#!/usr/bin/env bash
# Gets the on-phone speech library (sherpa-onnx, Apache-2.0) for DanDroid's local voice:
#  - libsherpa-onnx-jni.so and libonnxruntime.so (arm64) from the pinned sherpa-onnx release.
# The Kotlin side of the library is copied into android/app/src/main/java/com/k2fsa/sherpa/onnx/ (same version).
# Voice models are NOT bundled; the app downloads them when the person asks (see LocalVoice.kt).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=v1.12.30
SHA256=b5d161284e8f4d43861f1b7e131bbfe99084bca683659242c0eafd164ac0165d
LIBS=android/app/src/main/jniLibs/arm64-v8a
mkdir -p "$LIBS"
if [ -f "$LIBS/libsherpa-onnx-jni.so" ] && [ -f "$LIBS/libonnxruntime.so" ]; then
  echo "sherpa-onnx already present"; exit 0
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -sSL -o "$tmp/s.tar.bz2" "https://github.com/k2-fsa/sherpa-onnx/releases/download/$VERSION/sherpa-onnx-$VERSION-android.tar.bz2"
echo "$SHA256  $tmp/s.tar.bz2" | sha256sum -c - >/dev/null
tar xjf "$tmp/s.tar.bz2" -C "$tmp" ./jniLibs/arm64-v8a/libsherpa-onnx-jni.so ./jniLibs/arm64-v8a/libonnxruntime.so
cp "$tmp/jniLibs/arm64-v8a/libsherpa-onnx-jni.so" "$tmp/jniLibs/arm64-v8a/libonnxruntime.so" "$LIBS/"
echo "sherpa-onnx $VERSION ready"
