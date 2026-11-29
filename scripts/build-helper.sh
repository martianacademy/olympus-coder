#!/bin/bash
# Builds "Olympus Helper.app" (native/olympus-helper) into extensions/olympus-helper/olympus-helper.tgz.
#
# macOS ties the Accessibility permission to the helper's signature, so it is built ONCE, committed, and shipped packed:
# electron-builder re-signs every app bundle it finds inside Olympus, which would cost every user the permission on each
# update. Rebuild only when main.swift changes, and raise CFBundleVersion then.
#
# Signed with the self-signed certificate in ~/.olympus/signing when it is there (the permission then survives a changed
# helper), else ad-hoc (a changed helper needs the permission again).
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=native/olympus-helper
OUT=extensions/olympus-helper
KEYCHAIN="${OLYMPUS_HELPER_KEYCHAIN:-$HOME/.olympus/signing/olympus-helper.keychain-db}"
NAME="Olympus Coder Helper (self-signed)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/Olympus Helper.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$OUT"
cp "$SRC/Info.plist" "$APP/Contents/Info.plist"
for arch in arm64 x86_64; do
  swiftc -swift-version 5 -suppress-warnings -O -target "$arch-apple-macos12.0" -o "$WORK/$arch" "$SRC/main.swift"
done
lipo -create -output "$APP/Contents/MacOS/olympus-helper" "$WORK/arm64" "$WORK/x86_64"
strip -x "$APP/Contents/MacOS/olympus-helper"
mkdir "$WORK/icon.iconset"
for s in 16 32 128 256; do
  sips -z $s $s build/icon.png --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) build/icon.png --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/icon.iconset" -o "$APP/Contents/Resources/icon.icns"
xattr -cr "$APP"
if [ -f "$KEYCHAIN" ]; then
  # codesign only looks in the keychain search list. A HOME of its own keeps the user's list as it is.
  mkdir -p "$WORK/home/Library/Preferences" "$WORK/home/Library/Keychains"
  HOME="$WORK/home" security list-keychains -d user -s "$KEYCHAIN"
  security unlock-keychain -p "$(cat "$(dirname "$KEYCHAIN")/keychain.pass")" "$KEYCHAIN"
  HASH="$(security find-identity -p codesigning "$KEYCHAIN" | awk -v n="$NAME" 'index($0, n) { print $2; exit }')"
  # The requirement names the certificate, not this build: a later build keeps the permission.
  HOME="$WORK/home" codesign --force --sign "$HASH" --keychain "$KEYCHAIN" --timestamp=none --identifier com.olympuscoder.helper \
    --requirements "=designated => identifier \"com.olympuscoder.helper\" and certificate leaf = H\"$HASH\"" "$APP"
else
  echo "No signing keychain: ad-hoc signature (a changed helper will need the permission again)." >&2
  codesign --force --sign - --identifier com.olympuscoder.helper "$APP"
fi
codesign --verify --strict --verbose=1 "$APP"
tar -C "$WORK" --no-mac-metadata -czf "$OUT/olympus-helper.tgz" "Olympus Helper.app"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$SRC/Info.plist")"
CDHASH="$(codesign -dvvv "$APP" 2>&1 | awk -F= '/^CDHash=/ { print $2 }')"
printf '{ "version": %s, "cdhash": "%s" }\n' "$VERSION" "$CDHASH" > "$OUT/helper.json"
ls -la "$OUT"
cat "$OUT/helper.json"
