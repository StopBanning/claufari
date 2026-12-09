#!/bin/bash
# Builds "Claufari.app" (container app + Safari web extension) using only the
# Xcode Command Line Tools: no Xcode, no xcodebuild, no project file.
#
#   scripts/build-app.sh [output-dir]
#
# Environment:
#   BUNDLE_ID       reverse-DNS id of the app (default local.claufari)
#   SIGN_IDENTITY   codesign identity (SHA-1 or name). Default: the first "Apple Development"
#                   identity in the keychain; "-" for ad-hoc (then Safari needs
#                   Developer > "Allow unsigned extensions" switched on after each launch).
#   EXT_SRC         web extension folder to embed (default ./extension)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Optional per-Mac overrides (BUNDLE_ID, SIGN_IDENTITY). Not committed.
if [ -f "$ROOT/build.local" ]; then . "$ROOT/build.local"; fi
OUT="${1:-$ROOT/build}"
BUNDLE_ID="${BUNDLE_ID:-local.claufari}"
EXT_SRC="${EXT_SRC:-$ROOT/extension}"
VERSION="$(/usr/bin/python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$EXT_SRC/manifest.json")"
BUILD="$(date +%Y%m%d%H%M)"
SDK="$(xcrun --show-sdk-path)"
ARCH="$(uname -m)"
TARGET="$ARCH-apple-macos13.0"

APP="$OUT/Claufari.app"
APPEX="$APP/Contents/PlugIns/Claufari Extension.appex"

if [ ! -f "$EXT_SRC/config.js" ]; then
  echo "error: $EXT_SRC/config.js is missing. Run: node scripts/setup.js" >&2
  exit 1
fi

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"

echo "compiling app ($TARGET)"
swiftc -O -target "$TARGET" -sdk "$SDK" "$ROOT/app/App/main.swift" \
  -o "$APP/Contents/MacOS/Claufari"

echo "compiling extension"
swiftc -O -target "$TARGET" -sdk "$SDK" -application-extension -parse-as-library \
  -module-name ClaufariExtension "$ROOT/app/Extension/SafariWebExtensionHandler.swift" \
  -Xlinker -e -Xlinker _NSExtensionMain \
  -o "$APPEX/Contents/MacOS/ClaufariExtension"

# The helper that makes real clicks. It is a separate, background-only app inside this one so
# that macOS shows "Claufari Helper" as the program holding the Accessibility permission. It is
# not sandboxed: a sandboxed program may not use Accessibility on other apps.
HELPER="$APP/Contents/Helpers/Claufari Helper.app"
mkdir -p "$HELPER/Contents/MacOS"
echo "compiling helper"
swiftc -swift-version 5 -O -target "$TARGET" -sdk "$SDK" -framework AppKit "$ROOT/app/Helper/main.swift" \
  -o "$HELPER/Contents/MacOS/ClaufariHelper"

# The PDF reader get_page_text uses: a plain command-line tool, PDFKit only.
echo "compiling PDF reader"
swiftc -swift-version 5 -O -target "$TARGET" -sdk "$SDK" "$ROOT/app/PdfText/main.swift" \
  -o "$APP/Contents/Helpers/pdftext"

fill() { sed -e "s/__BUNDLE_ID__/$BUNDLE_ID/g" -e "s/__VERSION__/$VERSION/g" -e "s/__BUILD__/$BUILD/g" "$1" > "$2"; }
fill "$ROOT/app/App/Info.plist" "$APP/Contents/Info.plist"
fill "$ROOT/app/Extension/Info.plist" "$APPEX/Contents/Info.plist"
fill "$ROOT/app/Helper/Info.plist" "$HELPER/Contents/Info.plist"
printf 'APPL????' > "$HELPER/Contents/PkgInfo"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# The web extension itself, and the bridge + MCP server that Claude runs.
/usr/bin/ditto "$EXT_SRC" "$APPEX/Contents/Resources"
/usr/bin/ditto "$ROOT/server" "$APP/Contents/Resources/server"
# The extension bundle for the Claude desktop app, so that setup can offer it.
"$ROOT/scripts/build-bundle.sh" "$OUT" >/dev/null
cp "$OUT/Claufari.mcpb" "$APP/Contents/Resources/Claufari.mcpb"
find "$APP" -name ".DS_Store" -delete

# App icon.
ICONSET="$OUT/AppIcon.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
RENDER="$OUT/render-icon"
[ -x "$RENDER" ] || swiftc -O "$ROOT/scripts/render-icon.swift" -o "$RENDER"
for spec in "16 16x16" "32 16x16@2x" "32 32x32" "64 32x32@2x" "128 128x128" "256 128x128@2x" "256 256x256" "512 256x256@2x" "512 512x512" "1024 512x512@2x"; do
  set -- $spec
  "$RENDER" "$ROOT/app/icon/icon.svg" "$ICONSET/icon_$2.png" "$1"
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

# Sign: the extension first, then the app around it.
IDENTITY="${SIGN_IDENTITY:-}"
if [ -z "$IDENTITY" ]; then
  IDENTITY="$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')"
fi
if [ -z "$IDENTITY" ]; then
  IDENTITY="-"
  echo "note: no Apple Development identity found; signing ad-hoc."
  echo "      Safari will only load it with Developer > Allow unsigned extensions switched on."
fi
codesign --force --sign "$IDENTITY" --timestamp=none --entitlements "$ROOT/app/Extension/Extension.entitlements" "$APPEX"
codesign --force --sign "$IDENTITY" --timestamp=none "$HELPER"
codesign --force --sign "$IDENTITY" --timestamp=none "$APP/Contents/Helpers/pdftext"
codesign --force --sign "$IDENTITY" --timestamp=none --entitlements "$ROOT/app/App/App.entitlements" "$APP"
codesign --verify --strict --deep "$APP"

echo "built: $APP  (version $VERSION, build $BUILD)"
