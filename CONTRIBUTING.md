# Contributing

Thanks for looking. This page says how Claufari is put together, how to build it and how to
run its tests. Bug reports with the output of `claufari doctor` are as welcome as code.

## How it fits together

```
Claude session ── stdio ──> server/mcp-server.js ─┐
Claude session ── stdio ──> server/mcp-server.js ─┼─ unix socket ─> server/hub.js (the bridge)
claufari command ─────────> server/cli.js ────────┘                     ▲      │
                                                                        │      └─ unix socket ─> Claufari Helper (real clicks)
                              WebSocket on 127.0.0.1, both sides prove  │
                              they hold the secret made on this Mac     │
                                                                        │
                    Safari ── Claufari web extension ───────────────────┘
                                 background.js    tabs, windows, permissions, screenshots, network log
                                 permissions.js   which sites Claude may act on
                                 content.js       reading the page, simulated input, the overlay
                                 page-hook.js     console log, dialogs, hidden-page layer
```

- `server/quick/` is the quick start: Claufari without the app and the extension. The bridge
  runs the extension's own `background.js` in a worker, on a stand-in for Safari's extension
  interface that steers Safari through `osascript`. It is on with `CIS_QUICK=1`, which only the
  bundle sets, and steps aside when the real extension connects.
- `server/` is plain Node with no dependencies. The bridge starts on demand and exits ten
  minutes after the last session leaves.
- `extension/` is a Manifest V2 web extension with a persistent background page.
- `app/App` is the container app Safari requires; it also shows the approval panel
  (`--approve <site>`). `app/Helper` is the optional Accessibility helper. `app/Extension`
  is the stub Safari loads the web extension through.
- `scripts/build-app.sh` builds and signs everything with the Command Line Tools alone: no
  Xcode project.

## Build and install

```
scripts/install.sh       # builds, signs, installs to ~/Applications, registers with Safari
claufari doctor          # checks the result
```

`build.local` (not committed) can set `BUNDLE_ID` and `SIGN_IDENTITY` for your Mac.
`install.sh` stops a running bridge and helper after the new files are in place, so open
sessions reconnect to the new version. Installing reloads the extension in Safari: do not
install while a real-Safari test is running.

## Tests

```
scripts/build-rig.sh                   # once: builds the WebKit harness and the helper
node --test test/permissions.test.js   # the permission store, the page-text label, argument parsing
node --test test/clients.test.js       # registering with other AI tools, against stand-ins
node --test test/hub.test.js           # the bridge alone: which Safari profile a session works in
node --test test/secrets.test.js       # what is hidden in request bodies, on shapes real sites send
node --test test/tools.test.js         # the tool descriptions: every setting explained, and still short
node test/e2e.js                       # the whole chain in the harness; touches nothing in Safari
REAL=0 node test/e2e.js                # the same with real clicks switched off
QUICK=1 node test/e2e.js               # the same through the quick start; test/quick-limits.js lists what it cannot do
node test/live.js                      # the tools in your real Safari, in a background window
node test/live.js --real-clicks        # also real clicks (after: claufari real-clicks on)
```

- `test/rig` is a small WebKit host that loads the extension through the same
  `WKWebExtension` layer Safari uses, parked off screen and never activated. It can send
  real clicks to its own pages and reload the extension, which is how the "only a real
  click counts" and "survives a reload" behaviours are tested. Two rigs with different
  `--persist` storage stand in for two Safari profiles; a rig started again with the same
  storage is the same profile coming back.
- `ONLY='part of a section name' node test/e2e.js` runs matching sections.
- Do not run two harness suites from the same checkout at once: they stop each other's
  helper.
- Real clicks in the harness need the program running the tests to have Accessibility
  permission; without it those checks are skipped with a note.
- A change should come with a check that fails without it.

## Things that will bite you

- **Extension scripts must be pure ASCII.** WebKit reads them as Latin-1. Run
  `python3 -I scripts/ascii.py` after editing; `install.sh` refuses to build otherwise.
- **Tab ids change.** Safari gives a tab a new id when it moves between an extension page and
  a website, and gives every tab a new id when the extension is reloaded. The background page
  keeps aliases (`replacedBy`) and finds its windows again from a signed record.
- **A new window drops early navigations.** `ensureWindow` waits for the first page; `navigate`
  retries once.
- **Windows that are not on screen are throttled.** Repeating timers, animation frames and CSS
  animations freeze. Anything that must keep time runs in the background page, not in the page.
- **Safari can hold back the background page too.** A 25 ms timer there was measured firing
  after 125 to 225 ms, and while such a short timer is pending even the answer to a request
  waits for it. Waits between two looks at a page (settling, loading, `wait_for`) use
  `shortWait`, which ends on an answer from the bridge's port. One-off grace periods stay on
  plain `sleep`: making them exact could break what has only ever run with them stretched.
- **Frames from other sites** each run their own copy of `content.js`. A parent hands a frame a
  random token by `postMessage`; the background page maps tokens to frame ids and `act()`
  routes each action to the right frame.
- **Messages from the bridge are handled strictly in order** in the extension. Handling them
  concurrently once lost the first call after a reconnect.
- **One copy of the extension per Safari profile.** Each copy has its own storage, windows
  and tab numbers, and connects to the bridge on its own. Never send a request, a tab id or a
  stored record to a copy other than the one it came from.

## Style

- Comments say why, not what. Messages to the model are plain sentences that say what
  happened and what to do next.
- No dependencies in `server/` or `extension/`.
- Anything that can act for the person is off until they switch it on, and says so.
