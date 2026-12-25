---
name: install-claufari
description: Install, update or repair Claufari, the unofficial driver that lets Claude use the user's real Safari on a Mac. Use it when the user asks to install or set up Claufari or "Safari for Claude", when there are no mcp__claufari__* tools and no claufari command, or when Claufari stops connecting.
---

# Installing and fixing Claufari

There are two versions. This plugin holds skills only; the Safari tools come from one of these.
- **Quick start:** one download, or one line in Terminal, and two boxes to tick in Safari. No Xcode, no certificate, no
  extension. Offer this one first.
- **Full version:** a small Mac app with a Safari extension, built on the user's own Mac, because a ready-made signed
  download needs a paid Apple developer account. It adds frames from other sites, the full network list, real clicks,
  sharing the user's own tabs, Safari profiles and updating itself. Pick it when the user needs one of these.

If it isn't clear which they want, say this in two lines and ask.

## 1. See what's there (read-only)
Run these and read the output:
- `uname -s`. It must say Darwin: Claufari is macOS only.
- `command -v claufari && claufari doctor`. If it's installed, doctor names the first broken link and how to fix it.
  Follow that fix and skip the rest of this skill.
- `claude mcp get claufari`. A path with `.claufari-quick` in it means the quick start is there: call `safari_status`.
- `node -v`, for Claude Code. The quick start needs Node 22 or newer, the full version 18, from https://nodejs.org or
  `brew install node`. The Claude app brings its own.
- `xcode-select -p`, for the full version only. If Apple's command line tools are missing, the user runs
  `xcode-select --install` and waits for it to finish.

## 2a. The quick start
- **In the Claude app:** the user downloads
  https://github.com/StopBanning/claufari/releases/latest/download/Claufari.mcpb, opens it and presses Install.
- **For Claude Code:** `curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash -s -- quick`.
  It asks nothing, so you can run it for them after a yes. Then they start a new Claude session.
- **The first use:** macOS asks whether Safari may be controlled, and a small window names two boxes to tick in Safari's
  settings. After the second one Safari asks whether they are sure, and for their password or Touch ID. All of these
  are the user's to answer; never change them yourself.
- **Pressed Don't Allow?** macOS does not ask again. System Settings > Privacy & Security > Automation: click the small
  arrow beside the app Claude runs in, then turn on Safari.
- **Say this before they tick the second box:** "Allow JavaScript from Apple Events" lets every app they have allowed to
  control Safari run code in their tabs, not only Claufari. The full version doesn't need it.
- **Check:** `safari_status` says "Connected through the quick start". "NOT READY" names what is still missing.
- **Update:** open the newest file, or run the line again. It doesn't update itself.

## 2b. The full version (the user runs one line)
The installer asks a few questions (which sites Claude may touch, whether to use real clicks) and opens Safari's
settings for the user to tick. So it should run where the user can answer. Ask them to paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash -s -- full
```

Tell them what it does:
- It checks that nothing is missing, and installs nothing if something is.
- It downloads the source to `~/.claufari` and builds and installs the app for their user only. No `sudo`.
- Then it runs `claufari setup`. Setup registers Claufari with Claude Code and the other AI tools it finds.

The script is short. Offer to show it first (`curl -fsSL <that URL>`) if they'd like to read it.

For Safari to keep the extension across restarts, they also want a free "Apple Development" certificate, made
on this Mac (each Mac needs its own). In Xcode, open Settings > Apple Accounts, add their Apple ID, press Manage
Certificates, then click the arrow beside the + and choose Apple Development. Setup notices when this is missing and walks
them through it.

## 3. Check the full version
- `claufari doctor` should end with "Everything needed is in place."
- A Claude Code session started after setup has the `mcp__claufari__*` tools. A session that's already open can use
  the `claufari` command in the shell meanwhile.
- Try it: `claufari tabs_context createIfEmpty=true`, then `claufari navigate url=https://example.com`, then
  `claufari done`.

## Later
- The full version's updates install themselves after Claude has been quiet in Safari for 30 minutes. `claufari update` does it now.
- If `claufari` isn't found, `~/.local/bin` isn't on the shell's path. The installer printed the line that adds it.
- Safari profiles, the Claude desktop app, other AI tools and the limits are covered in the README:
  https://github.com/StopBanning/claufari#readme
