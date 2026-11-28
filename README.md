# Claufari

Lets Claude drive your real Safari on a Mac, with your sign-ins, through a Safari web
extension and a local MCP server. The tools are named like the ones in Claude in Chrome,
so Claude uses Safari the way it already uses Chrome.

Unofficial. Not made by, or affiliated with, Anthropic or Apple. "Claude" is Anthropic's
trademark.

![Claude reading a Wikipedia page in Safari](docs/real-safari-wikipedia.jpg)

## Status, honestly

- **Experimental.** Written in an evening (27 Nov 2026), almost entirely by Claude under
  one person's direction, and used on one Mac: macOS 27.2.1, Safari 27.2, Apple silicon.
- **Not the first.** Several projects did this earlier and are further along. Look at them
  before choosing this one:
  - [achiya-automation/safari-mcp](https://github.com/achiya-automation/safari-mcp): the
    largest; AppleScript plus an optional extension, real OS-level clicks, one-command install.
  - [Epistates/MCPSafari](https://github.com/Epistates/MCPSafari): extension-based, signed
    releases through Homebrew, Safari profiles.
  - [chriscantu/claude-safari-extension](https://github.com/chriscantu/claude-safari-extension),
    [KLon777/claude-in-safari](https://github.com/KLon777/claude-in-safari),
    [morphqdd/safari-claude](https://github.com/morphqdd/safari-claude) and
    [Yutianworkshop/background-safari-mcp](https://github.com/Yutianworkshop/background-safari-mcp):
    the same idea with different trade-offs.
  - Apple's own `safaridriver --mcp` (Safari 27): a separate automation session without
    your sign-ins.
- **Real clicks are optional and new.** Out of the box, pointer and key events are
  synthesized inside the page (`isTrusted` is false). Real clicks through macOS
  Accessibility can be switched on (see below); key presses are always simulated.

## What it does

An MCP server with these tools: `navigate`, `computer`, `read_page`, `find`, `form_input`,
`get_page_text`, `javascript_tool`, `tabs_context`, `tabs_create`, `tabs_close`,
`read_console_messages`, `read_network_requests`, `resize_window`, `file_upload`,
`upload_image`, `gif_creator`, `browser_batch`, `browser_dialogs`, `wait_for`, `safari_status`.

- Claude works in its own Safari window, in the background. It never takes focus and works
  while Safari is hidden.
- Claude sees only its own tabs, plus tabs you share from the toolbar button. Each Claude
  session gets its own window, which closes when the session ends.
- Claude reads any site but acts only where you allowed it (see Site permissions).
- A tab Claude is using has an orange outline and a Stop button, and an orange pointer shows
  where Claude just clicked or hovered, for anyone watching. Stop reacts only to a real
  click and pauses everything until you resume from the toolbar button.
- `read_page` and `find` reach into shadow DOM and into frames, including frames embedded
  from other sites.
- Pages in a hidden window keep running: Safari freezes timers, animation frames and CSS
  animations there, and a small in-page layer restores them.
- Actions wait for the page: a click returns once the page has stopped changing and the
  requests it started have come back, and its result says if it caused a console error or a
  failed request. `wait_for` waits for text to appear or go away when something takes longer.
- `confirm()` and `prompt()` are answered Cancel unless Claude first asks for OK with
  `browser_dialogs`. Password and card fields never show their values.

## From a session that is already open

A Claude session only gets MCP tools that were registered before it started, so a session
that was already open when you installed Claufari will not see `mcp__claufari__*`. It can
still use Safari through the `claufari` command, which `scripts/install.sh` puts in
`~/.local/bin`:

```
claufari tabs_context createIfEmpty=true
claufari navigate url=https://example.com
claufari read_page
claufari computer action=screenshot        # prints the path of the saved image
claufari help                              # the tools and the rules for using them
```

Tell the session: "use the `claufari` command; run `claufari help` first". The command keeps
its Safari window for ten minutes after the last call, and `--session NAME` gives a separate
window for a separate task. Site permissions apply exactly as they do to the MCP tools.

## Real clicks (optional)

By default Claufari's clicks are made by script inside the page, so the page sees
`isTrusted: false`. Most sites do not care; some do. With real clicks switched on, a small
helper presses the element through macOS Accessibility instead, and the page receives genuine
`mousedown`, `mouseup` and `click`. The pointer does not move and Safari stays where it is.

```
claufari real-clicks on        # then allow "Claufari Helper" in
                               # System Settings > Privacy & Security > Accessibility
claufari real-clicks status
claufari real-clicks off
```

- **What becomes real:** a left click on something pressed as a whole (a link, a button, a
  checkbox or radio, a text field, an element with a button-like role), by reference or by
  screenshot coordinates. Text fields get real focus, also inside frames from other sites, and
  `form_input` enters text as genuine input. The tool result says "(real click)" or
  "(simulated click)".
- **What stays simulated:** right, double and triple clicks, drags, hover, key presses, and
  clicks where the exact spot matters (sliders, canvases). Without the permission everything
  is simulated, exactly as before.
- **The helper is narrow on purpose.** Accessibility lets a program control the whole Mac, so
  the helper has three operations (press, focus, set value), acts only on an element the
  extension itself has just marked with a random class, looks only inside Safari's windows,
  and takes requests only from the bridge after both have proved they hold the secret. It has
  no operation that takes screen coordinates, a key, a script or another app. It runs only
  while a bridge is connected to it.
- **Consequences of a genuine click.** A page that receives one may do what a user gesture
  allows: play sound, ask for a permission, a passkey or a payment sheet. Those wait for you
  as they always do. A file picker opened by script is stopped; use `file_upload`.
- **Accessibility stays switched on in Safari while the helper runs**, for all of its pages,
  as it does for anyone using VoiceOver: a little memory and speed. It is switched off again
  when the helper exits.

Measured in the test harness on macOS 27.2.1 (WebKit, not Safari itself). In Safari it has
been checked only by running `node test/live.js --real-clicks`; see the pull request that
added it for what that run showed.

## Cleaning up after itself

Claude works in background windows you may never look at, so what it opens has to go away
without you:

- **Windows.** A session's Safari window closes a few seconds after the session ends. The
  `claufari` command keeps its window for ten minutes after the last call; `claufari done`
  closes it at once.
- **Sessions that vanish.** If the bridge is restarted under a live session, the session
  reconnects by itself. A session that never comes back is released after 20 seconds and
  its window closed.
- **Questions.** An approval window closes when the session that asked has gone.
- **Processes.** The MCP server exits with its Claude session, each `claufari` command exits
  when it has answered, and the bridge exits ten minutes after the last session leaves.
- **Files.** Screenshots saved by the command are deleted after a day.
- **You.** The toolbar button shows how many tabs Claude has open and has **Close everything
  Claude has open**.

- **Extension reloads.** When Safari restarts the extension (an update, for instance) every
  window and tab gets a new id. The extension keeps a small signed record of which session
  has which window, described by its place on screen, its size and its tabs' addresses, and
  finds the windows again from that. A live session carries on with the tab ids it already
  had; a session that does not come back within 45 seconds is released and its window
  closed. If no window, or more than one, fits a record, nothing is touched.

## Site permissions

Claude can **read** any site Safari lets the extension touch: open it, read it, search it,
scroll, take screenshots. It can **act** (click, type, press keys, drag, `form_input`, upload
files, run `javascript_tool`) only on a site you allowed.

![The window that asks before Claude acts on a new site](docs/approval-window.jpg)

- The first time Claude tries to act on a new site, you are asked. The question comes as a
  small floating panel from the Claufari app, on the display your pointer is on and above
  whatever you are working in, without taking the keyboard from it. If the app cannot show
  it (or with `"approvalPrompt": "safari"` in `config.json`) it is a small Safari window:
  **Keep read-only**, **Once** (until that Claude session ends) or **Always**. The buttons
  answer only to a real click. A web page cannot press them and neither can Claude, and no MCP
  tool can read or change permissions.
- If you do not answer within 30 seconds, Claude is told to wait for you. Nothing is decided;
  you can still answer in that window or from the toolbar button.
- The toolbar button lists the sites you allowed (with Remove), the sites Claude is asking
  about, and a switch, "Allow everything", for when you want no asking at all.
- **Never-list.** Banks, payment providers, password managers and Apple, Google and Microsoft
  account pages cannot be opened by Claude at all. Edit the list from the toolbar button.
  Nothing overrides it, including "Allow everything".
- Sharing a tab is your own click, so Claude may act in that tab on the site it showed when
  you shared it.
- Text that came from a page reaches the model inside an `<untrusted-page-content>` block
  that the page cannot close.
- For scripted setups, `config.json` accepts `"allowedSites": ["127.0.0.1:8123"]` (exact
  hosts, with the port when it is not the default) and `"neverSites": [...]`. Anything that
  can write that file can grant sites.

What this does not do: it narrows what an instruction hidden in a web page can make Claude
do; it does not stop a page from lying to the model. Opening an address is not gated, so
Claude can still be talked into visiting a link, or carrying text it read into another
site's address. And once you allow a site, Claude can do there whatever you could.

## Install

You need macOS with Safari, Node, the Xcode Command Line Tools, and a code-signing
identity of type "Apple Development" in your keychain (a free Apple ID can create one in
Xcode's account settings). Without one the build is signed ad hoc, and Safari then needs
Developer > "Allow unsigned extensions" switched on after every launch.

```
git clone https://github.com/StopBanning/claufari.git
cd claufari
scripts/install.sh
claude mcp add claufari -s user -- node "$HOME/Applications/Claufari.app/Contents/Resources/server/mcp-server.js"
```

Then, in Safari > Settings > Extensions, tick **Claufari** and choose which websites it may
use. Start a new Claude session; the tools appear as `mcp__claufari__*`.

If something does not work, run `claufari doctor`. It checks each link of the chain (the app
and its signature, Safari's switch, the bridge, website access, the Claude Code registration)
and says how to fix the first thing that is wrong. It only looks; it changes nothing.

`scripts/install.sh` creates a random secret for this Mac in
`~/Library/Application Support/Claufari/config.json` and builds it into the extension, so
only your extension and your bridge can talk to each other. Optional settings in that
file: `"keepAlive": false` turns off the hidden-page layer; `"keepWindows": true` leaves
Claude's windows open when sessions end.

## How it fits together

```
Claude session ── stdio ──> server/mcp-server.js ─┐
Claude session ── stdio ──> server/mcp-server.js ─┼─ unix socket ─> server/hub.js
                                                  ┘                     ▲
                              WebSocket on 127.0.0.1, both sides prove  │
                              they hold the secret made on this Mac     │
                                                                        │
                    Safari ── Claufari web extension ───────────────────┘
                                 background page  → tabs, windows, screenshots, network log
                                 content.js       → reading the page, synthesized input
                                 page-hook.js     → console log, dialogs, hidden-page layer
```

- `server/` is plain Node with no dependencies. The hub starts on demand and exits ten
  minutes after the last Claude session leaves.
- `extension/` is a Manifest V2 web extension with a persistent background page.
- `app/` is the small Mac app Safari requires every extension to live in.
  `scripts/build-app.sh` builds and signs it with the Command Line Tools alone.

## Limits

- Pointer and key events are synthesized. Text entry uses the browser's own editing
  commands, so `input` events are genuine. Native pop-ups do not open: use `form_input`
  for `<select>` and `file_upload` for file inputs. Pop-up windows, clipboard writes,
  sound autoplay and passkeys will not fire.
- On sites with a strict content security policy, `javascript_tool` runs in the
  extension's isolated world (same DOM, no page variables) and says so.
- Inside a frame from another site, Safari refuses keyboard focus until a person has
  interacted with the frame. Text is inserted directly there; `javascript_tool` runs in
  the top page only.
- CSS `:hover` does not change for the synthetic pointer; mouse-over handlers do run.
- Console and network logs start when a tab enters Claude's scope.
- Anything Claude does on a site you allowed, it does as you. Text on a web page can try to
  instruct the model. Use a client that asks before sensitive actions.

## Tests

```
scripts/build-rig.sh     # once: builds the WebKit harness
node --test test/permissions.test.js   # the permission store and the page-text label
node test/e2e.js         # the whole chain in the harness; touches nothing in Safari
node test/live.js        # the same tools in your real Safari, in its own background window
node test/call.js <tool> '<json>' ...   # one-off calls
```

`test/rig` is a small WebKit host that loads the extension through the same
`WKWebExtension` layer Safari uses, parked off screen and never activated.
`test/probe` measures what WebKit allows an extension to do.

## Uninstall

```
claude mcp remove claufari -s user
rm -rf ~/Applications/Claufari.app ~/Library/"Application Support"/Claufari
```

## Notes for contributors

- Extension scripts must be pure ASCII: WebKit reads them as Latin-1. `scripts/ascii.py`
  rewrites anything else as `\uXXXX`; `scripts/install.sh` refuses to build otherwise.
- Safari gives a tab a new id when it moves between an extension page and a website. The
  background page follows the swap (`moveTab`, `followTab`).
- A navigation requested before a new window's first page has loaded is silently dropped;
  `ensureWindow` waits and `navigate` retries.
- Frames from other sites each run their own copy of `content.js`. A parent hands a frame
  a random token by `postMessage`; the background page asks every frame for its token to
  learn which frame id sits in which `<iframe>`, and `act()` routes each action there.
- `safari_status {"trace": true}` returns the extension's recent events (ids only).
- `build.local` (not committed) can set `BUNDLE_ID` and `SIGN_IDENTITY` for your Mac.

## License

MIT. See [LICENSE](LICENSE).
