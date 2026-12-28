# Claufari

**Let Claude use your real Safari.** Claufari gives Claude the same kind of browser tools it
has in Chrome: open pages, read them, click, type, fill forms, take screenshots. Pages open
signed in as you, because it is your Safari. It runs on your Mac, and nothing leaves it except
what Claude itself reads.

Unofficial. Not made by, or affiliated with, Anthropic or Apple. "Claude" is Anthropic's
trademark.

[![Claufari on Glama](https://glama.ai/mcp/servers/StopBanning/claufari/badges/score.svg)](https://glama.ai/mcp/servers/StopBanning/claufari)

![Someone asks Claude Code to open their pull requests on GitHub, click the Claufari one and say whether anyone has replied. Safari opens GitHub, already signed in. A small Claufari window asks whether Claude may click and type on github.com. Claude clicks the pull request, then answers: No one has replied yet](docs/demo.webp)

*You ask Claude, it uses your Safari, and it tells you what it found.
[Watch the video](https://github.com/StopBanning/claufari/releases/download/v0.9.1/claufari-video.mp4)
(29 seconds, MP4, 7 MB, with music). Filmed for real in two takes: the question about the site comes from the
second one. The waits are cut and the small window is enlarged.*

## Why

If you live in Safari, running Chrome next to it just so an AI agent has a browser costs
memory and battery, and the agent is not signed in to anything there. Claufari lets Claude
Code and other MCP clients work in the browser you already use.

There are two ways to have it. The **quick start** is one download and two boxes to tick. The
**[full version](#full-version)** adds a Safari extension that can do more, and is built on your
Mac from Terminal.

## Quick start

You need a Mac with Safari and the Claude app.

1. Download [Claufari.mcpb](https://github.com/StopBanning/claufari/releases/latest/download/Claufari.mcpb),
   open it, and press Install in the dialog Claude shows.
2. Ask Claude to do something in Safari, for example "open example.com in Safari and tell me
   what it says".
3. macOS asks whether Claude may control Safari. Press Allow.
4. A small window names two boxes to tick in Safari's settings (Command-comma):
   **Advanced > Show features for web developers**, then
   **Developer > Allow JavaScript from Apple Events**. After the second one Safari asks whether
   you are sure, and for your password or Touch ID. The small window closes by itself once both
   are ticked. Then ask Claude again.
5. The first time Claude wants to click or type on a site, a small window asks you: Keep
   read-only, Once, or Always.

The first screenshot also brings up the Mac's Screen Recording question. Nothing else needs it.

Pressed Don't Allow or Deny by mistake? macOS does not ask a second time. The switches are in
System Settings > Privacy & Security: **Automation** (click the small arrow beside the app Claude
runs in, then turn on Safari) and **Screen & System Audio Recording**.

**Know what the second box means.** "Allow JavaScript from Apple Events" is Safari's own switch,
and it is not only for Claufari: any app you have allowed to control Safari can then run code in
any tab you are signed in to. Claufari's question about each site covers what goes through
Claufari. It does not cover another such app, or a command Claude runs in Terminal. You can
untick the box any time; the quick start then stops working. The full version does not need it.

Claude Code in a terminal can have the quick start too. (Its chats inside the Claude app already
get it from the file above.) It needs [Node](https://nodejs.org) 22 or newer. Paste this into
Terminal:

```
curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash -s -- quick
```

The quick start does not update itself. Claude mentions it when a newer release is out; download
and open that file (or paste the line again) and it takes the place of the old one. To know, it
asks GitHub for the newest version number once a day; `"autoUpdate": false` in
`~/Library/Application Support/Claufari/config.json` turns that off.

### What each can do

| | Quick start | Full version |
|---|---|---|
| Open, read, click, type, fill forms, upload, screenshots, PDFs | yes | yes |
| Asks before acting on a site, never-list, Stop | yes | yes |
| Works in the background, in a window of its own | yes, one window for each of Claude's tabs | yes |
| Frames from other sites (card fields, some sign-in boxes) | no | yes |
| Network list | what the page's own scripts ask for | everything |
| Hidden from the page | no: a page can notice Claufari and interfere with it | mostly |
| Pages keep running at full speed while out of sight | partly | yes |
| Real clicks, sharing your own tabs, Safari profiles | no | yes |
| Pointer styles, editing sites and the never-list from a button | no | yes |
| Speed, on one Mac and a local page | most steps 0.05 to 0.6 seconds | 0.01 to 0.25 seconds |
| Updates itself | no | yes |
| Setting it up | a download and two boxes | Terminal, Apple's tools, a free certificate |

Installing the full version later is the upgrade: as soon as its extension is on in Safari, it
does the work, and there is nothing to undo. You can untick the second box then.

## Full version

You need a Mac with Safari, [Node](https://nodejs.org) 18 or newer, the Xcode Command Line
Tools (`xcode-select --install`), and Claude Code or another MCP client (Codex, Cursor, Gemini
CLI, Antigravity). For Safari to keep the extension across restarts, you also want a free
"Apple Development" certificate, made on this Mac (each Mac needs its own): in Xcode, open
Settings > Apple Accounts, add your Apple ID, press Manage Certificates, then click the arrow
beside the + and choose Apple Development (see [About signing](#about-signing)). Then paste one
line into Terminal:

```
curl -fsSL https://raw.githubusercontent.com/StopBanning/claufari/main/scripts/get.sh | bash -s -- full
```

It checks that nothing is missing (and installs nothing if something is), downloads the
source to `~/.claufari`, builds and installs the app for your user, and starts
`claufari setup`. No `sudo`. [The script](scripts/get.sh) is short; read it first if you
like, or do the same by hand:

```
git clone https://github.com/StopBanning/claufari.git
cd claufari
scripts/install.sh
claufari setup
```

`claufari setup` asks the few things there are to decide, once, and opens the right settings
page for each: ticking the extension in Safari, which websites it may touch, whether Claude
asks you per site or may act everywhere, whether to use real clicks, registering with
Claude Code and the other AI tools on your Mac, and adding it to the Claude desktop app. Then start a new Claude session and ask it to do something in Safari.

Claufari keeps itself up to date: once a day, while Claude uses Safari, it looks for a newer release and
installs it the next time Claude has been quiet in Safari for 30 minutes; the pill at the bottom of Claude's tab
then says "Claufari updated to x.y.z" for a few seconds. A failed update leaves the installed copy as it was. It
needs a copy signed with your Apple ID's certificate (an unsigned copy is updated by hand) and Apple's command
line tools; without them it does nothing, and `claufari doctor` says why. A folder someone is working in
(another branch, changes or commits of its own) is never touched. To turn it off, set `"autoUpdate": false` in
`~/Library/Application Support/Claufari/config.json`.

`claufari update` does the same by hand: it gets the newest release (never unreleased work) and installs it, and `claufari doctor`
checks every link and says how to fix the first thing that is wrong. If `claufari` is not
found, `~/.local/bin` is not on your shell's path; the installer prints the line that adds
it.

### About signing

Safari only loads an extension that is properly signed. The build signs
with an "Apple Development" certificate if your keychain has one; a free Apple ID can create
it in Xcode (Settings > Apple Accounts > Manage Certificates). Each Mac needs its own. If macOS
does not trust the certificate yet, the build says so and gives the line that fixes it. Without one the build is signed ad
hoc, which Safari calls unsigned: the extension stays out of Safari's list until you tick
**Settings > Developer > Allow unsigned extensions**, and Safari forgets that tick whenever
it quits. `claufari setup` notices this and walks you through it. There is no ready-made
download of the extension: handing out a signed build needs a paid Apple developer account,
which this project does not have.

## What Claude can do with it

This describes the full version; [the table above](#what-each-can-do) says where the quick start
differs. Asked for something it cannot do, the quick start says so.

| | |
|---|---|
| Tabs | `tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `resize_window`, `emulate_media` |
| Reading | `read_page`, `find`, `get_page_text`, `wait_for`, `read_console_messages`, `read_network_requests` |
| Acting | `computer` (click, type, keys, scroll, hover, drag, screenshot of the screen, the whole page or one element, zoom), `form_input`, `file_upload`, `upload_image`, `save_download`, `javascript_tool` |
| Profiles | `list_connected_browsers`, `select_browser`, `switch_browser` |
| Other | `browser_batch`, `browser_dialogs`, `gif_creator`, `safari_status` |

The names and arguments follow Claude in Chrome, so Claude uses Safari the way it already
uses Chrome. A few things go further:

- **Its own window.** Each Claude session works in its own Safari window, in the background.
  It never takes focus, and works while Safari is hidden. It sees only its own tabs, plus
  tabs you share from the toolbar button.
- **You can watch.** A tab Claude is using has an orange outline, a Stop button, and a pointer
  that goes where Claude just clicked or hovered, with a pulse on each click. Pick its look
  from the toolbar button: Orb, Needle, Name tag, Classic, Reticle or Arcade.
- **Fewer round trips.** An action can name its element in words (`target: "Sign in
  button"`) instead of looking it up first. `read_page` can list only what is on screen.
  Actions wait until the page has settled, then say in a few lines what changed: a dialog
  that opened (with references to its controls), what the page announced, where the focus
  went, new controls and text, plus any console error or failed request they caused. Claude
  rarely needs to read the page again just to find out.
- **Reads more.** Shadow DOM and frames, including frames embedded from other sites. PDFs too:
  `get_page_text` fetches a PDF a page shows (with your sign-in) and reads it page by page on
  your Mac.
- **Hidden pages keep running.** Safari freezes timers and animations in windows that are
  not on screen; a small in-page layer restores them.
- **Cleans up.** Windows close when their session ends, abandoned ones are found and closed,
  and the toolbar button has "Close everything Claude has open".
- **Safari profiles.** With Claufari on in several profiles, you name each one and tick
  "Claude starts here" from its toolbar button. Claude can list the profiles and move to
  another, or ask you to pick one with a click. Each session stays in one profile, with that
  profile's sign-ins, and Stop applies to all of them.

![The six pointer styles: Orb, Needle, Name tag, Classic, Reticle and Arcade](docs/pointers.png)

## Why Claude reads pages well with it

Claude sessions using Claufari have remarked that it reads pages well. That was never one
feature; it comes from these choices, each of which saves the model reading or calls:

- **Text before pictures.** `read_page`, `find` and `get_page_text` answer in text the model
  reads exactly, and the instructions tell it to prefer them over screenshots. Links carry
  their address (`href="/wiki/Reykjavik"`), so following one needs no extra look.
- **Only what matters.** `read_page` with `scope: "viewport"` lists only what is on screen;
  `filter: "interactive"` lists only controls. `find` returns a handful of matches, marks the
  ones off screen, and sees plain blocks as well as controls.
- **The whole page, frames included.** Page text covers every frame, also frames from other
  sites, each labelled, and open shadow roots.
- **Short answers to actions.** A scroll answers in one line, not with a screenshot. After a
  click or key press, a few lines say what changed (a dialog that opened, with references to
  its controls; what the page announced; new text), so the model seldom reads the page again.
- **Waiting for the thing itself.** `wait_for` returns the moment the text or element appears,
  instead of a fixed pause followed by another read.
- **From the `claufari` command, output is just text.** A session can cut it down with the
  shell before reading (`claufari get_page_text | head -40`), and a screenshot is saved as a
  file whose path is printed, so the session looks at the picture only if it needs to.

In a 20-task comparison with Claude in Chrome on public sites (same model, both browsers),
Claufari took 31 tool calls to Chrome's 50. Chrome went first, so the Claufari run had already
learned the pages; the numbers are in [docs/benchmark](docs/benchmark/results-2026-11-29.md).
A blind rerun on 30 tasks nobody on the project picked, driven and graded by sessions that did
not know which tool was which, came out even: 30 of 30 each
([results](docs/benchmark/results-2026-11-29-blind.md)). On 30 hands-on tasks (drags, sliders,
timed clicks, canvas games) Chrome passed 29 and Claufari 27
([round two](docs/benchmark/results-2026-11-29-round2.md)). Against the other Safari tools
(Apple's safaridriver, safari-mcp, MCPSafari) on the same tasks, all four came out about even:
26 to 29 on the first try, 28 or 29 after reruns, with no significant difference
([results](docs/benchmark/results-2026-11-29-safari-tools.md)).

## You stay in charge

Claude can **read** any site (in the full version, any site Safari lets the extension touch). It can **act** (click, type,
press keys, drag, fill forms, upload, run script) only on a site you allowed.

![Claude filling in an order form in Safari: an orange outline around the tab, a pointer on the button it is about to press, and a Stop button](docs/hero.png)

*Claude filling in a form on a demo page. The outline, the pointer and the Stop button are
Claufari's: you can always see which tab Claude is in, and stop it.*

![The panel that asks before Claude acts on a new site](docs/approval-panel.png)

- **You are asked once per site.** The first time Claude tries to act somewhere new, a small
  panel appears on the display you are using, above whatever app is in front: **Keep
  read-only**, **Once**, or **Always**. Only a real click answers it. A web page cannot press
  it, Claude cannot press it, and no tool can read or change permissions.
- **A never-list.** Banks, payment providers, password managers and Apple, Google and
  Microsoft account pages cannot be opened by Claude at all. You edit the list from the
  toolbar button (in the quick start: `neverSites` in the settings file); nothing else overrides
  it.
- **No cloud lookups.** Which sites Claude may use is decided on your Mac, by you.
- **Page text is labelled.** Text that came from a page reaches the model inside an
  `<untrusted-page-content>` block the page cannot close.
- **Stop.** The Stop button on the page pauses everything until you resume from the toolbar
  button, or in the quick start from the small window that appears. That window can also make
  Claude ask about every website again. Passwords and card fields never show their values, and `confirm()` dialogs are
  answered Cancel unless Claude asked for OK first.

This narrows what an instruction hidden in a web page can make Claude do. It does not stop a
page from lying to the model, and once you allow a site Claude can do there whatever you
could. See [SECURITY.md](SECURITY.md) for exactly what is and is not covered.

## In the Claude desktop app

The quick start's file is a small extension for the Claude app, and gives the app's own chats the
Safari tools. With the full version installed, the same file starts that instead, so the app,
Claude Code and the `claufari` command run the same version. `claufari setup` offers to add it.

**With the full version, skip it if you only use Claude Code, even inside the desktop app.** The
app hands its extensions to its Code chats as well, so with both installed every Code chat loads the Safari
tools twice: two sets of tools and two copies of their instructions in every session. Add
the extension only if you want Safari in the app's own chats.

## Other AI tools

Claufari is a plain local MCP server, so anything that speaks MCP can use it. `claufari
setup` offers to register it with the ones it finds on your Mac, each only after a yes:

| Tool | What setup runs for you |
|---|---|
| Claude Code | `claude mcp add claufari -s user -- node <server>` |
| Codex | `codex mcp add claufari -- node <server>` |
| Gemini CLI | `gemini mcp add -s user claufari node <server>` |
| Antigravity | `agy mcp add claufari node <server>` |
| Cursor | adds `claufari` to `~/.cursor/mcp.json`, keeping what is there |

For the full version, `<server>` is
`~/Applications/Claufari.app/Contents/Resources/server/mcp-server.js`; for the quick start
installed from Terminal it is `~/.claufari-quick/server/index.js`. For any other tool, point it
at `node <server>` over stdio. The site permissions are the same whoever is asking: every tool
reads freely and acts only where you allowed it.

## Skills for Claude Code

Claufari also comes as a Claude Code plugin with two skills: one teaches Claude how to use
Claufari well (the fast paths, rich editors, PDFs, what to do when a call fails), and one walks
a new Mac through installing and fixing it. Inside Claude Code:

```
/plugin marketplace add StopBanning/claufari
/plugin install claufari@claufari
```

The plugin holds no tools: the Safari tools still come from Claufari, so you install that as above
(or ask Claude to "install Claufari" once the plugin is in).

## From a session that is already open (full version)

A Claude session only gets MCP tools that were registered before it started. Any session
with a shell can use the `claufari` command instead, which `install.sh` puts in
`~/.local/bin`:

```
claufari tabs_context createIfEmpty=true
claufari navigate url=https://example.com
claufari computer action=left_click target="Learn more link"
claufari computer action=screenshot        # prints the path of the saved image
claufari done                              # close this session's window
claufari help
```

Each chat gets its own Safari window, so one never sees or closes another's tabs. A Claude Code
chat is told apart by its session id; anything else by the program that runs its shell (a plain
Terminal or iTerm tab gets its own; panes of tmux or VS Code's terminal share one). `--session NAME`
or `CLAUFARI_SESSION=NAME` pick a window by name instead. `claufari done` closes only the window of
the chat or terminal it runs in.

Tell the session: "use the `claufari` command; run `claufari help` first".

## Real clicks (optional, full version)

Out of the box, clicks are made by script inside the page, so the page sees
`isTrusted: false`. Most sites do not care; some do. With real clicks switched on, a small
helper presses the element through macOS Accessibility, and the page receives genuine
`mousedown`, `mouseup` and `click`. The pointer does not move and Safari stays where it is.

```
claufari real-clicks on        # then allow "Claufari Helper" in
                               # System Settings > Privacy & Security > Accessibility
claufari real-clicks status
claufari real-clicks off
```

To keep real clicks off for one project only, put a `.claufari.json` file containing
`{"realClicks": false}` in its folder (sessions working there, or in any folder below it, then
simulate every click), or set `CIS_NO_REAL_CLICKS=1` for one command.

- **Real:** a left click on a link, button, checkbox, radio or text field. A click on a text
  field gives it real focus, also inside frames from other sites. The result says "(real
  click)" or "(simulated click)".
- **Still simulated:** right, double and triple clicks, drags, hover, key presses, and
  clicks where the exact spot matters (sliders, canvases).
- **Typed text goes in through Safari's own insertion either way.** Text goes in the way a
  keyboard puts it in: the page first gets the `textInput` event a browser sends (made by
  script, so it is not trusted; React editors such as Draft.js, X's post box, act on it), then
  genuine `beforeinput` and `input` events from Safari's own insertion. The key presses around
  them are simulated too. Keys arrive one turn of the page apart, as a
  person's do, Safari's spelling correction is off on the field while Claude types, and typing
  has been checked in Draft.js, CodeMirror, ProseMirror, TipTap, Quill, Lexical, Slate and
  Monaco.
- **The helper is narrow on purpose.** It can do one thing: press one element, the one the
  extension has just marked. It looks only inside Safari, takes requests only from
  Claufari's own bridge, and has no way to click screen coordinates, press keys or touch
  another app. Accessibility stays switched on in Safari while it runs.

## How it compares

Claufari is not the first of its kind, and you should pick what fits you:

- [safari-mcp](https://github.com/achiya-automation/safari-mcp) is the most used: one-command
  install, AppleScript plus an optional extension, many more tools.
- [MCPSafari](https://github.com/Epistates/MCPSafari) ships a signed app through Homebrew and
  supports Safari profiles.
- Apple's own `safaridriver --mcp` (Safari 27) drives a separate automation session without
  your sign-ins.

What Claufari cares about most: per-site permission by a real click, a session that cannot
see your other tabs, leaving nothing behind, and staying out of your way. Where it is
behind: the full version is built and signed on your Mac (one pasted line, but not a download), it is young (written from 27 Nov 2026,
almost entirely by Claude under one person's direction), and it has been used on few Macs.

## Limits

- Key presses, drags, hover and some clicks are simulated (see Real clicks).
- On sites with a strict content security policy, `javascript_tool` runs in the extension's
  isolated world: same DOM, no page variables.
- Hover copies the page's CSS `:hover` rules onto the element, except rules in stylesheets
  served from another site; mouse-over handlers run as well.
- Console and network logs start when a tab enters Claude's scope.
- Native pop-ups do not open: use `form_input` for `<select>` and `file_upload` for files.
- Downloads go through `save_download`, which saves files up to 50 MB itself and marks them as downloaded from
  the web. Safari's own download list and its per-site download setting are not used.
- Safari profiles are tested with two copies of the extension in the test rig, not yet with
  real profiles. Sites you allow from the toolbar stay in the profile where you allowed them.
- The quick start has further limits of its own: [what each can do](#what-each-can-do).
- Tested on macOS 27.2 with Safari 27.2.

## More

- [SECURITY.md](SECURITY.md): what is protected, what is not, how to report a problem.
- [CONTRIBUTING.md](CONTRIBUTING.md): how it is built, how to run the tests, how it fits
  together.
- [CHANGELOG.md](CHANGELOG.md): what changed when.
- [docs/design](docs/design): the design notes behind site permissions and real clicks.

**Uninstall the quick start:** in the Claude app, remove Claufari under Settings > Extensions, and
untick "Allow JavaScript from Apple Events" in Safari if nothing else needs it. If you used the
Terminal line: `claude mcp remove claufari -s user` and `rm -rf ~/.claufari-quick`. Its settings
are in `~/Library/Application Support/Claufari`.

**Uninstall the full version**

```
claude mcp remove claufari -s user
rm -rf ~/Applications/Claufari.app ~/Library/"Application Support"/Claufari ~/.local/bin/claufari
rm -rf ~/.claufari    # the source the one-line install keeps
```

If setup registered Claufari with other tools, remove it there too: `codex mcp remove claufari`,
`gemini mcp remove -s user claufari`, and the `claufari` entry in Antigravity's MCP settings and in
`~/.cursor/mcp.json`. In the Claude desktop app, remove the Claufari extension under Settings >
Extensions.

## License

MIT. See [LICENSE](LICENSE).
