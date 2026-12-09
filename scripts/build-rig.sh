#!/bin/bash
# Builds the WebKit test rig (test/rig) used by test/e2e.js. Needs only the Command Line Tools.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/build"
swiftc -swift-version 5 -O -sdk "$(xcrun --show-sdk-path)" -target "$(uname -m)-apple-macos15.4" \
  -framework AppKit -framework WebKit "$ROOT/test/rig/main.swift" -o "$ROOT/build/rig" 2>&1 | grep -E "error" || true
echo "built: $ROOT/build/rig"
# The Accessibility helper on its own, for the harness tests of real clicks.
swiftc -swift-version 5 -O -sdk "$(xcrun --show-sdk-path)" -target "$(uname -m)-apple-macos13.0" \
  -framework AppKit "$ROOT/app/Helper/main.swift" -o "$ROOT/build/ax-helper" 2>&1 | grep -E "error" || true
echo "built: $ROOT/build/ax-helper"
swiftc -swift-version 5 -O -sdk "$(xcrun --show-sdk-path)" -target "$(uname -m)-apple-macos13.0" \
  "$ROOT/app/PdfText/main.swift" -o "$ROOT/build/pdftext" 2>&1 | grep -E "error" || true
echo "built: $ROOT/build/pdftext"
