#!/bin/sh
# Builds the universal (arm64 + x86_64) native capture helper into native/bin/recast-capture.
set -e
cd "$(dirname "$0")"
mkdir -p bin build
for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -target "$arch-apple-macos12.3" \
    -framework ScreenCaptureKit -framework AVFoundation -framework CoreMedia \
    mac/RecastCapture.swift -o "build/recast-capture-$arch"
done
lipo -create build/recast-capture-arm64 build/recast-capture-x86_64 -output bin/recast-capture
codesign --force --sign - bin/recast-capture
echo "built native/bin/recast-capture"
