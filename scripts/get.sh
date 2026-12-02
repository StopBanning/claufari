#!/bin/bash
# Claufari in one line:
#
#   curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash
#
# It checks that this Mac has what the build needs, downloads the source, builds and installs
# the app for this user, and starts the setup questions. Nothing here uses sudo, and nothing
# is installed if something is missing. Running the same line again later updates.
#
#   CLAUFARI_SRC    where the source is kept (default: ~/.claufari)
#   CLAUFARI_REPO   where it is downloaded from (default: the public repository)
set -euo pipefail

# Everything is inside a function that is called on the last line, so that a download cut
# off halfway runs nothing at all.
# The highest release tag vX.Y.Z in a download, or nothing.
newest_release() {
  git -C "$1" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1
}

main() {
  local repo="${CLAUFARI_REPO:-https://github.com/StopBanning/claufari.git}"
  local src="${CLAUFARI_SRC:-$HOME/.claufari}"
  local missing=0

  say() { printf '%s\n' "$*"; }
  need() { say "missing: $1"; say "         $2"; missing=1; }

  if [ "$(uname -s)" != "Darwin" ]; then
    say "Claufari is for macOS: it drives Safari."
    exit 1
  fi

  # Asked in this order on purpose: without the command line tools, calling git or swiftc
  # makes macOS pop up its own installer dialog.
  if ! xcode-select -p >/dev/null 2>&1; then
    need "Apple's command line tools (the compiler and git)" "Run:  xcode-select --install   and wait for it to finish."
  elif ! xcrun -f swiftc >/dev/null 2>&1 || ! command -v git >/dev/null 2>&1; then
    need "a working compiler and git from Apple's command line tools" "Run:  xcode-select --install   (or, if Xcode was just updated, open Xcode once)."
  fi
  if ! command -v node >/dev/null 2>&1; then
    need "Node 18 or newer" "Get it from https://nodejs.org   (with Homebrew: brew install node)."
  elif [ "$(node -p 'Number(process.versions.node.split(".")[0]) >= 18 ? 1 : 0')" != "1" ]; then
    need "Node 18 or newer (this Mac has $(node -v))" "Get a current one from https://nodejs.org   (with Homebrew: brew upgrade node)."
  fi
  if [ "$missing" != "0" ]; then
    say
    say "Nothing was installed. Get what is listed above, then paste the same line again."
    exit 1
  fi

  if [ -d "$src/.git" ]; then
    say "Updating the copy in $src"
    # The newest published release (a tag vX.Y.Z), never work merged since.
    if ! git -C "$src" fetch --quiet --tags --force origin || ! { tag="$(newest_release "$src")"; [ -z "$tag" ] || git -C "$src" merge --ff-only --quiet "$tag"; }; then
      say "That copy could not be updated (it may have changes of its own)."
      say "Move it aside, or keep another copy with CLAUFARI_SRC=/some/other/folder, and paste the line again."
      exit 1
    fi
  elif [ -e "$src" ]; then
    say "$src exists and is not a Claufari download."
    say "Move it aside, or choose another folder with CLAUFARI_SRC=/some/other/folder, and paste the line again."
    exit 1
  else
    say "Downloading Claufari to $src"
    git clone --quiet "$repo" "$src"
    tag="$(newest_release "$src")"
    if [ -n "$tag" ]; then git -C "$src" reset --quiet --hard "$tag"; fi
  fi

  say "Building and installing (under a minute)"
  # The installer leaves out its own "Next:" line: this script carries on by itself.
  CLAUFARI_FROM_GET=1 "$src/scripts/install.sh" </dev/null

  local cli="${DEST:-$HOME/Applications}/Claufari.app/Contents/Resources/server/cli.js"
  if [ ! -f "$cli" ]; then return 0; fi
  # The script itself arrives on standard input, so the questions are asked on the terminal.
  if (exec </dev/tty) 2>/dev/null; then
    say
    node "$cli" setup </dev/tty || true
  else
    say
    say "Not run from a terminal, so the setup questions were skipped. Run:  node \"$cli\" setup"
  fi
}

main "$@"
