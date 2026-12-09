#!/usr/bin/env bash
# Builds llama.cpp's llama-server for the phone (arm64, Android 9+) as libllamaserver.so: DanDroid's on-phone model
# runner (Phase 6). Pinned to one release tag and its exact commit; MIT licence (see NOTICE).
# Needs the Android NDK (ANDROID_NDK_HOME) and CMake 3.22+ with Ninja (both come with the Android SDK).
set -euo pipefail
cd "$(dirname "$0")/.."
TAG=b12800
COMMIT=47d6192fce301f627c4d3e1c6910588c364dce0e
OUT=android/app/src/main/jniLibs/arm64-v8a/libllamaserver.so
NDK=${ANDROID_NDK_HOME:?set ANDROID_NDK_HOME}
SDK=${ANDROID_HOME:-$(cd "$NDK/../.." && pwd)}
CMAKE_DIR=$(ls -d "$SDK"/cmake/* | sort -V | tail -1)/bin
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
git clone -q --depth 1 --branch "$TAG" https://github.com/ggml-org/llama.cpp "$src/llama" 2>/dev/null
got=$(git -C "$src/llama" rev-parse HEAD)
[ "$got" = "$COMMIT" ] || { echo "llama.cpp $TAG is $got, expected $COMMIT" >&2; exit 1; }
python3 scripts/patch-llama-android-saf.py "$src/llama"
"$CMAKE_DIR/cmake" -S "$src/llama" -B "$src/build" -G Ninja -DCMAKE_MAKE_PROGRAM="$CMAKE_DIR/ninja" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-28 \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF -DGGML_OPENMP=OFF \
  -DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=ON -DLLAMA_BUILD_TOOLS=ON > /dev/null
"$CMAKE_DIR/cmake" --build "$src/build" --target llama-server -j"$(nproc)" > /dev/null
mkdir -p "$(dirname "$OUT")"
"$NDK"/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip -o "$OUT" "$src/build/bin/llama-server"
echo "built $OUT ($(du -h "$OUT" | cut -f1))"
