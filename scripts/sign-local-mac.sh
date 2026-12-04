#!/bin/sh
# Signs a built Recast.app with the fixed "Recast Release Signing" certificate.
# Every build (GitHub releases and local installs) uses the same certificate, so macOS keeps
# Screen Recording, Accessibility, Camera and Microphone permissions across updates. An ad-hoc
# signature changes on every build, and macOS would treat each build as a new app.
# Usage: sh scripts/sign-local-mac.sh dist/mac-arm64/Recast.app
# Uses ~/.recast-signing by default; CI passes RECAST_SIGN_KEYCHAIN and RECAST_SIGN_KEYCHAIN_PASS.
set -e
APP="$1"
NAME="${RECAST_SIGN_IDENTITY:-Recast Release Signing}"
DIR="$HOME/.recast-signing"
KC="${RECAST_SIGN_KEYCHAIN:-$DIR/signing.keychain-db}"
PASS="${RECAST_SIGN_KEYCHAIN_PASS:-$(cat "$DIR/keychain-pass")}"
ENT="$(dirname "$0")/../build/entitlements.mac.plist"
security unlock-keychain -p "$PASS" "$KC"
# sign inside-out: helper binaries and frameworks first, then the app
find "$APP/Contents" \( -name "*.dylib" -o -name "*.node" -o -name "recast-capture" -o -name "chrome_crashpad_handler" -o -name "ShipIt" \) -type f | while read -r f; do
  codesign --force --options runtime --timestamp=none --keychain "$KC" --sign "$NAME" "$f"
done
find "$APP/Contents/Frameworks" -maxdepth 1 \( -name "*.framework" -o -name "*.app" \) | while read -r b; do
  codesign --force --options runtime --timestamp=none --entitlements "$ENT" --keychain "$KC" --sign "$NAME" "$b"
done
codesign --force --options runtime --timestamp=none --entitlements "$ENT" --keychain "$KC" --sign "$NAME" "$APP"
codesign --verify --deep --strict "$APP"
codesign -d -r- "$APP" 2>&1 | grep designated
