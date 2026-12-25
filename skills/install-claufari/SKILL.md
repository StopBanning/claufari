---
name: install-claufari
description: Install, update or repair Claufari, the unofficial driver that lets Claude use the user's real Safari on a Mac. Use it when the user asks to install or set up Claufari or "Safari for Claude", when there are no mcp__claufari__* tools and no claufari command, or when Claufari stops connecting.
---

# Installing and fixing Claufari

Claufari is a small Mac app with a Safari extension. It's built on the user's own Mac from the public source, because
a ready-made signed download needs a paid Apple developer account. This plugin holds skills only. The Safari tools
come from the app, so the app has to be installed once.

## 1. See what's there (read-only)
Run these and read the output:
- `uname -s`. It must say Darwin: Claufari is macOS only.
- `command -v claufari && claufari doctor`. If it's installed, doctor names the first broken link and how to fix it.
  Follow that fix and skip the rest of this skill.
- `xcode-select -p`. Apple's command line tools. If they're missing, the user runs `xcode-select --install` and
  waits for it to finish.
- `node -v`. Node 18 or newer is needed, from https://nodejs.org or `brew install node`.

## 2. Install (the user runs one line)
The installer asks a few questions (which sites Claude may touch, whether to use real clicks) and opens Safari's
settings for the user to tick. So it should run where the user can answer. Ask them to paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash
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

## 3. Check it
- `claufari doctor` should end with "Everything needed is in place."
- A Claude Code session started after setup has the `mcp__claufari__*` tools. A session that's already open can use
  the `claufari` command in the shell meanwhile.
- Try it: `claufari tabs_context createIfEmpty=true`, then `claufari navigate url=https://example.com`, then
  `claufari done`.

## Later
- Updates install themselves after Claude has been quiet in Safari for 30 minutes. `claufari update` does it now.
- If `claufari` isn't found, `~/.local/bin` isn't on the shell's path. The installer printed the line that adds it.
- Safari profiles, the Claude desktop app, other AI tools and the limits are covered in the README:
  https://github.com/StopBanning/claufari#readme
