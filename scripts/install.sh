#!/bin/bash
# Build Claufari and install it for this user.
#
#   scripts/install.sh            build, install to ~/Applications, register with Safari
#
#   SKIP_REGISTER=1 (for tests) installs the files but does not tell Safari about this copy and
#   does not stop a bridge or helper that is running.
#
# After this, the only step left is the one Safari reserves for the person at the Mac:
# Safari > Settings > Extensions > tick "Claufari" and choose which
# websites it may use.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="${BUILD_DIR:-$ROOT/build}"
DEST="${DEST:-$HOME/Applications}"
APP_NAME="Claufari.app"

# WebKit reads extension scripts as Latin-1 unless told otherwise, so they must be ASCII.
if LC_ALL=C grep -n '[^[:print:][:space:]]' "$ROOT"/extension/*.js >/dev/null 2>&1; then
  echo "error: non-ASCII characters in extension scripts (use \\uXXXX escapes):" >&2
  LC_ALL=C grep -n '[^[:print:][:space:]]' "$ROOT"/extension/*.js | cut -c1-120 >&2
  exit 1
fi

node "$ROOT/scripts/setup.js"
# Signing asks for the keychain once; updates later sign with no one at the Mac.
if [ -t 1 ] && security find-identity -v -p codesigning 2>/dev/null | grep -q "Apple Development"; then echo "If macOS asks to use your keychain, choose Always Allow, so updates can sign by themselves later."; fi
"$ROOT/scripts/build-app.sh" "$BUILD_DIR"

mkdir -p "$DEST"
# Copy and check the new app beside the old one, then swap it in at the same path (so Safari
# keeps seeing the same app). If the copy or the check fails, the installed app stays as it was.
NEW="$DEST/.$APP_NAME.new"
OLD="$DEST/.$APP_NAME.old"
rm -rf "$NEW" "$OLD"
if ! /usr/bin/ditto "$BUILD_DIR/$APP_NAME" "$NEW" || ! codesign --verify --strict --deep "$NEW"; then
  rm -rf "$NEW"
  echo "error: the new copy did not pass its check; the installed app was left as it was." >&2
  exit 1
fi
if [ -e "$DEST/$APP_NAME" ]; then mv "$DEST/$APP_NAME" "$OLD"; fi
if ! mv "$NEW" "$DEST/$APP_NAME"; then
  if [ -e "$OLD" ]; then mv "$OLD" "$DEST/$APP_NAME"; fi
  echo "error: the new copy could not be put in place; the installed app was left as it was." >&2
  exit 1
fi
rm -rf "$OLD"

if [ -z "${SKIP_REGISTER:-}" ]; then
  LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  "$LSREGISTER" -f -R "$DEST/$APP_NAME" >/dev/null 2>&1 || true
  pluginkit -a "$DEST/$APP_NAME/Contents/PlugIns/Claufari Extension.appex" >/dev/null 2>&1 || true
fi

# The `claufari` command: setup, doctor, update, and the same tools from a shell.
BIN="${BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$BIN"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$DEST/$APP_NAME/Contents/Resources/server/cli.js" > "$BIN/claufari"
chmod 755 "$BIN/claufari"
echo "command:   $BIN/claufari"
ON_PATH=yes
case ":$PATH:" in *":$BIN:"*) ;; *) ON_PATH=no ;; esac

# A bridge or helper that is still running is the previous version. Stop them now that the
# new files are in place: sessions that are open reconnect by themselves and start the new
# bridge, and the helper starts again when it is next needed. (Stopping the bridge before
# copying would let those sessions restart the old one.)
SETTINGS="${CIS_HOME:-$HOME/Library/Application Support/Claufari}"
if [ -z "${SKIP_REGISTER:-}" ]; then
  if [ -f "$SETTINGS/hub.pid" ]; then kill "$(cat "$SETTINGS/hub.pid")" 2>/dev/null || true; fi
  pkill -f "Claufari Helper.app/Contents/MacOS/ClaufariHelper" 2>/dev/null || true
fi

# Where this copy was built from, so that `claufari update` knows what to update.
printf '%s\n' "$ROOT" > "$SETTINGS/source"

STATE="$("$DEST/$APP_NAME/Contents/MacOS/Claufari" --state 2>/dev/null || echo unknown)"
echo "installed: $DEST/$APP_NAME"
echo "Safari reports the extension as: $STATE"
echo "MCP server: node \"$DEST/$APP_NAME/Contents/Resources/server/mcp-server.js\""
if [ "$ON_PATH" = yes ]; then
  [ -n "${CLAUFARI_FROM_GET:-}" ] || { echo; echo "Next: claufari setup"; }
else
  [ -n "${CLAUFARI_FROM_GET:-}" ] || { echo; echo "Next: \"$BIN/claufari\" setup"; }
  echo
  echo "note: $BIN is not on your PATH, so the short name \"claufari\" is not found yet. To add it:"
  echo "        echo 'export PATH=\"$BIN:\$PATH\"' >> ~/.zshrc      (then open a new Terminal window)"
fi
