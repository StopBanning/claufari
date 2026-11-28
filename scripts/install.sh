#!/bin/bash
# Build Claufari and install it for this user.
#
#   scripts/install.sh            build, install to ~/Applications, register with Safari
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
"$ROOT/scripts/build-app.sh" "$BUILD_DIR"

mkdir -p "$DEST"
# Replace in place so Safari keeps seeing the same app at the same path.
rm -rf "$DEST/$APP_NAME"
/usr/bin/ditto "$BUILD_DIR/$APP_NAME" "$DEST/$APP_NAME"
codesign --verify --strict --deep "$DEST/$APP_NAME"

LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREGISTER" -f -R "$DEST/$APP_NAME" >/dev/null 2>&1 || true
pluginkit -a "$DEST/$APP_NAME/Contents/PlugIns/Claufari Extension.appex" >/dev/null 2>&1 || true

# The `claufari` command: the same tools from a shell, for sessions that started before the
# MCP server was registered. Installed only where ~/.local/bin already exists.
BIN="${BIN_DIR:-$HOME/.local/bin}"
if [ -d "$BIN" ]; then
  printf '#!/bin/sh\nexec node "%s" "$@"\n' "$DEST/$APP_NAME/Contents/Resources/server/cli.js" > "$BIN/claufari"
  chmod 755 "$BIN/claufari"
  echo "command:   $BIN/claufari"
fi

# A bridge or helper that is still running is the previous version. Stop them now that the
# new files are in place: sessions that are open reconnect by themselves and start the new
# bridge, and the helper starts again when it is next needed. (Stopping the bridge before
# copying would let those sessions restart the old one.)
SETTINGS="${CIS_HOME:-$HOME/Library/Application Support/Claufari}"
if [ -f "$SETTINGS/hub.pid" ]; then kill "$(cat "$SETTINGS/hub.pid")" 2>/dev/null || true; fi
pkill -f "Claufari Helper.app/Contents/MacOS/ClaufariHelper" 2>/dev/null || true

STATE="$("$DEST/$APP_NAME/Contents/MacOS/Claufari" --state 2>/dev/null || echo unknown)"
echo "installed: $DEST/$APP_NAME"
echo "Safari reports the extension as: $STATE"
echo "MCP server: node \"$DEST/$APP_NAME/Contents/Resources/server/mcp-server.js\""
echo
echo "Next: node \"$DEST/$APP_NAME/Contents/Resources/server/cli.js\" setup"
if [ -x "$BIN/claufari" ]; then echo "  (or simply: claufari setup)"; fi
