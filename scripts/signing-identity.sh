#!/bin/bash
# Prints the identity to sign the app with: the first "Apple Development" certificate macOS
# accepts, or "-" (ad hoc) when there is none. Why there is none goes to stderr, because each
# reason has its own way out. The certificate's name holds the person's name or email, so it
# is never printed.
set -euo pipefail

# Not `security ... | awk '...exit'`: that breaks the pipe, and pipefail turns it into a failure.
VALID="$(security find-identity -v -p codesigning || true)"
ID="$(awk '/Apple Development/ && !n++ {print $2}' <<<"$VALID")"
if [ -n "$ID" ]; then echo "$ID"; exit 0; fi

echo "-"
ALL="$(security find-identity -p codesigning || true)"
FOUND="$(grep 'Apple Development' <<<"$ALL" || true)"
{
  if [ -z "$FOUND" ]; then
    echo "note: no Apple Development certificate on this Mac (each Mac needs its own); signing ad-hoc."
  elif ! grep -qv 'EXPIRED' <<<"$FOUND"; then
    echo "note: the Apple Development certificate on this Mac has expired; signing ad-hoc."
    echo "      Make a new one in Xcode: Settings > Apple Accounts > Manage Certificates."
  else
    echo "note: an Apple Development certificate is on this Mac, but macOS does not trust it, so it cannot"
    echo "      be used; signing ad-hoc. The usual cause is that Apple's own intermediate certificate,"
    echo "      which vouches for yours, is missing from the keychain or out of date. To add the current"
    CER="$(xcode-select -p 2>/dev/null || true)"
    CER="${CER%/Developer}/SharedFrameworks/DVTFoundation.framework/Versions/A/Resources/AppleWWDRCA-2030.cer"
    [ -f "$CER" ] || CER="/Applications/Xcode.app/Contents/SharedFrameworks/DVTFoundation.framework/Versions/A/Resources/AppleWWDRCA-2030.cer"
    if [ -f "$CER" ]; then
      echo "      one, which comes with Xcode, run this line and then build again:"
      echo "        security import \"$CER\" -k ~/Library/Keychains/login.keychain-db"
    else
      echo "      one, download \"Worldwide Developer Relations - G3\" from"
      echo "      https://www.apple.com/certificateauthority/ , open it, and then build again."
    fi
  fi
  echo "      Until then Safari only loads the extension with Developer > Allow unsigned extensions on."
} >&2
