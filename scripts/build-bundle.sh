#!/bin/bash
# Build the extension bundle for the Claude desktop app: build/Claufari.mcpb
#
#   scripts/build-bundle.sh [output folder]
#
# The bundle is a zip with a manifest, an icon and a small launcher (bundle/server/index.js)
# that starts the installed Claufari app's MCP server. Double-clicking it opens Claude's own
# install dialog. The version and the list of tools come from the source tree.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/build}"
STAGE="$OUT/mcpb-stage"
rm -rf "$STAGE"; mkdir -p "$STAGE/server"

cp "$ROOT/bundle/server/index.js" "$STAGE/server/index.js"
cp "$ROOT/extension/icons/icon-256.png" "$STAGE/icon.png"
node - "$ROOT" "$STAGE/manifest.json" <<'NODE'
const fs = require('fs');
const path = require('path');
const [root, out] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'bundle', 'manifest.json'), 'utf8'));
manifest.version = JSON.parse(fs.readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8')).version;
// Shown in Claude's extension page; the server itself reports the live list.
const { TOOLS } = require(path.join(root, 'server', 'lib', 'tools.js'));
manifest.tools = TOOLS.map((t) => ({ name: t.name, description: String(t.description).split(/(?<=\.)\s/)[0].slice(0, 200) }));
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
NODE

rm -f "$OUT/Claufari.mcpb"
(cd "$STAGE" && /usr/bin/zip -q -r -X "$OUT/Claufari.mcpb" manifest.json icon.png server)
rm -rf "$STAGE"
echo "bundle: $OUT/Claufari.mcpb"
