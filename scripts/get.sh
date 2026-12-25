#!/bin/bash
# Claufari in one line:
#
#   curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash
#
# It asks which of the two to install:
#   quick   needs Node only: one download, no app and no Safari extension
#   full    checks that this Mac has what the build needs, downloads the source, builds and
#           installs the app for this user, and starts the setup questions
# To answer beforehand:  ... | bash -s -- quick   (or full). Without a keyboard it is full.
# Nothing here uses sudo, and nothing is installed if something is missing. Running the same
# line again later updates.
#
#   CLAUFARI_SRC    where the source is kept (default: ~/.claufari)
#   CLAUFARI_REPO   where it is downloaded from (default: the public repository)
#   CLAUFARI_BUNDLE where the quick start is downloaded from (default: the newest release)
set -euo pipefail

# Everything is inside a function that is called on the last line, so that a download cut
# off halfway runs nothing at all.
# The highest release tag vX.Y.Z in a download, or nothing.
newest_release() {
  git -C "$1" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1
}

# The quick start: the same file the Claude app installs, unpacked for Claude Code.
quick() {
  local url="${CLAUFARI_BUNDLE:-https://github.com/StopBanning/claufari/releases/latest/download/Claufari.mcpb}"
  local dest="$HOME/.claufari-quick"
  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'Number(process.versions.node.split(".")[0]) >= 22 ? 1 : 0')" != "1" ]; then
    echo "missing: Node 22 or newer"
    echo "         Get it from https://nodejs.org   (with Homebrew: brew install node)."
    echo
    echo "Nothing was installed. Get that, then paste the same line again."
    return 1
  fi
  local work
  work="$(mktemp -d)"
  echo "Downloading Claufari"
  if ! curl -fsSL "$url" -o "$work/Claufari.zip" || ! /usr/bin/unzip -q "$work/Claufari.zip" -d "$work/new"; then
    rm -rf "$work"
    echo "Claufari could not be downloaded. Nothing was installed."
    return 1
  fi
  if [ ! -f "$work/new/claufari/server/mcp-server.js" ]; then
    rm -rf "$work"
    echo "That release does not have the quick start. Nothing was installed."
    return 1
  fi
  rm -rf "$dest"
  mv "$work/new" "$dest"
  rm -rf "$work"
  echo "Installed in $dest"
  local add="claude mcp add claufari -s user -- node $dest/server/index.js"
  local known=""
  if ! command -v claude >/dev/null 2>&1; then
    echo "To give Claude Code the Safari tools, run:  $add"
  elif known="$(claude mcp get claufari 2>/dev/null)" && [ "${known#*"$dest"}" = "$known" ]; then
    echo "Claude Code already has another Claufari, and that was left as it is. To use this one instead:"
    echo "  claude mcp remove claufari -s user"
    echo "  $add"
    return 0
  elif [ -z "$known" ]; then
    claude mcp add claufari -s user -- node "$dest/server/index.js"
  fi
  echo
  echo "Start a new Claude session and ask it to do something in Safari. The first time, macOS asks"
  echo "whether Safari may be controlled, and a small window names two boxes to tick in Safari."
}

main() {
  local kind="${1:-}"
  local repo="${CLAUFARI_REPO:-https://github.com/StopBanning/claufari.git}"
  local src="${CLAUFARI_SRC:-$HOME/.claufari}"
  local missing=0

  say() { printf '%s\n' "$*"; }
  need() { say "missing: $1"; say "         $2"; missing=1; }

  if [ "$(uname -s)" != "Darwin" ]; then
    say "Claufari is for macOS: it drives Safari."
    exit 1
  fi

  # A Mac that has the full version keeps it: the line updates it, as before.
  if [ -z "$kind" ] && [ ! -e "$src" ] && [ ! -e "${DEST:-$HOME/Applications}/Claufari.app" ] && (exec </dev/tty) 2>/dev/null; then
    say "1  Quick start    needs Node only, ready in a minute, no Safari extension"
    say "2  Full version   does more, but needs Apple's tools and a (free) certificate from Xcode"
    printf 'Which one? [1/2] '
    read -r kind </dev/tty || kind=""
    case "$kind" in 1) kind=quick;; 2) kind=full;; *) say "Nothing was installed."; exit 1;; esac
  fi
  case "$kind" in
    quick) quick; return;;
    full | "") ;;
    *) say "Not understood: $kind. Say quick or full."; exit 1;;
  esac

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
