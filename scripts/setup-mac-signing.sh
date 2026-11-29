#!/bin/sh
# Creates a self-signed code-signing identity for local Recast builds, in its own keychain
# (~/.recast-signing). Signing every build with the same identity keeps macOS permissions
# (Screen Recording, Accessibility, Camera, Microphone) across updates. Ad-hoc signatures change
# on every build, so macOS treats each build as a new app.
# This is for development machines only. Public releases need an Apple Developer ID.
set -e
NAME="Recast Local Signing"
DIR="$HOME/.recast-signing"
KC="$DIR/signing.keychain-db"
mkdir -p "$DIR"
chmod 700 "$DIR"
if [ -f "$KC" ] && security find-identity -p codesigning "$KC" | grep -q "$NAME"; then
  echo "identity already exists in $KC"
  exit 0
fi
# random password protecting this dedicated keychain only (not your login password)
[ -f "$DIR/keychain-pass" ] || (openssl rand -hex 24 > "$DIR/keychain-pass" && chmod 600 "$DIR/keychain-pass")
PASS="$(cat "$DIR/keychain-pass")"
TMP="$(mktemp -d)"
cat > "$TMP/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
O = Recast
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -config "$TMP/cert.cnf" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" -out "$TMP/id.p12" -passout pass:recast 2>/dev/null
[ -f "$KC" ] || security create-keychain -p "$PASS" "$KC"
security set-keychain-settings "$KC" # no auto-lock timeout
security unlock-keychain -p "$PASS" "$KC"
security import "$TMP/id.p12" -k "$KC" -P recast -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PASS" "$KC" >/dev/null
rm -rf "$TMP"
echo "created identity \"$NAME\" in $KC"
