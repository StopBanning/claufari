#!/bin/bash
# Builds the WebKit test rig (test/rig) used by test/e2e.js. Needs only the Command Line Tools.
# A compile that fails stops here with its errors: the old binary is removed first, so the
# harness can never run a stale rig.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/build"
SDK="$(xcrun --show-sdk-path)"

build() { # build <output> <minimum macOS> <swiftc arguments...>
  local out="$1" target="$2" log
  shift 2
  rm -f "$out"
  if ! log=$(swiftc -swift-version 5 -O -sdk "$SDK" -target "$(uname -m)-apple-macos$target" "$@" -o "$out" 2>&1); then
    printf '%s\n' "$log" | grep -E "error" >&2 || printf '%s\n' "$log" >&2
    echo "FAILED to build $out" >&2
    exit 1
  fi
  echo "built: $out"
}

build "$ROOT/build/rig" 15.4 -framework AppKit -framework WebKit "$ROOT/test/rig/main.swift"
# The Accessibility helper on its own, for the harness tests of real clicks.
build "$ROOT/build/ax-helper" 13.0 -framework AppKit "$ROOT/app/Helper/main.swift"
build "$ROOT/build/pdftext" 13.0 "$ROOT/app/PdfText/main.swift"
