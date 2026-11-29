#!/bin/sh
# Re-signs a built Recast.app with the stable local identity (see setup-mac-signing.sh).
# Usage: sh scripts/sign-local-mac.sh dist/mac-arm64/Recast.app
set -e
APP="$1"
NAME="Recast Local Signing"
DIR="$HOME/.recast-signing"
KC="$DIR/signing.keychain-db"
ENT="$(dirname "$0")/../build/entitlements.mac.plist"
security unlock-keychain -p "$(cat "$DIR/keychain-pass")" "$KC"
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
