# Site permissions: Claude reads everywhere, acts only where a person said yes

Design, 27 Nov 2026. Status: approved by Colin and built, 27 Nov 2026. Direction chosen by Claude after
Colin said "you pick"; he can overrule any of it.

## Why

Claufari lets Claude work in Colin's real, signed-in Safari. Today the only limits are which
tabs Claude can see and a Stop button. On any site Safari lets the extension touch, Claude can
click, type and run JavaScript as Colin. Text on a web page can try to instruct the model
(prompt injection), and a model that follows it acts on his accounts.

Colin wants to leave Claude working in Safari without watching it. The aim of this change:
on a site Colin has not approved, Claude cannot click, type, upload or run script, whatever a
page tells it. Opening addresses stays allowed everywhere (see "Known gap").

## What exists elsewhere (measured 27 Nov 2026)

- The two most used Safari projects have no such layer. Epistates/MCPSafari's SECURITY.md lists
  "instructions embedded in page content steering the model" as out of scope.
  achiya-automation/safari-mcp's README and SECURITY.md do not mention it.
- Four small projects (0 stars each) have pieces: a per-host read-only policy file with an
  untrusted-content wrapper (Jakub30cz/safari-browser-mcp), a blocklist of banks
  (rj6zs826fn-web/safari-mcp), a `confirm_action` tool the model is asked to call
  (morphqdd/safari-claude), a local model that judges writes (lionel509/Safari-MCP).
- Claude in Chrome asks per site, in its own pop-up window, with once / always grants.

So the idea is not new. What nobody in the Safari field has is Chrome's model, with the
approval given by a real click that neither a page nor the model can produce.

## Goals

1. **Read-only by default.** On a site with no grant, Claude can open it, read it, search it,
   scroll and take screenshots. Everything that changes the page or acts for Colin is refused:
   click, type, key, drag, `form_input`, `file_upload`, `upload_image`, `javascript_tool`.
2. **Approval is a real click in a window the page cannot reach.** The first refused action on
   a site opens a small Safari window owned by the extension:

   ```
   ┌──────────────── Claufari ────────────────┐
   │  Claude wants to click and type on       │
   │  github.com                              │
   │                                          │
   │  [ Keep read-only ]  [ Once ]  [ Always ]│
   └──────────────────────────────────────────┘
   ```

   The buttons react only to trusted clicks (`event.isTrusted`), the same test the Stop button
   uses, and ignore clicks for the first 500 ms. The window is never in Claude's tab scope.
3. **The model cannot grant itself anything.** No MCP tool reads, adds or removes grants.
4. **Never-list.** A short built-in list of site kinds Claude may not open at all (banks,
   payment providers, password managers, Apple and Google account pages). Colin can add or
   remove entries from the toolbar popup with a real click.
5. **Page text is marked as page text.** Every tool result that carries text from a page wraps
   it in a block that says it is untrusted data, and a page cannot close that block itself.
6. **Colin stays in charge of it.** The toolbar popup lists granted sites with a remove button,
   and has one switch, "Allow everything", for when he wants the old behaviour.

## Known gap (Claude's call)

`navigate` stays open on sites with no grant. An injected instruction can therefore still make
Claude open a link that does something by being opened, or carry text it read into another
site's address. Closing that means asking Colin before every new site is even read, which is the
prompt-on-everything failure below. It is stated in the README instead, and is the first
candidate for a later change.

## Not in this change

- Judging single actions on an approved site ("is this click a purchase?"). The MCP client's
  own permission prompts cover part of that; a per-action judge is a later, separate design.
- Real (trusted) clicks and keys.
- Stopping an agent that also has a shell from editing files on disk. That is the client's job.

## What would make it a failure even if it works

- A prompt on every click, so Colin turns it off.
- A grant the model or a page can produce.
- A README that says it "stops prompt injection". It narrows what an injected instruction can
  do; it does not stop a page from lying to the model about what it says.

## Approaches considered

- **A. Chrome's model: per-site grants, asked for in an extension window (chosen).** One click
  per new site, asked at the moment it matters, nothing to configure. Costs a new window, a
  grant store and a check in front of every tool.
- **B. A policy file only.** Simplest to build. Colin would have to edit JSON before each new
  site and would learn about a block only from Claude's report. Kept as a small extra (below),
  not as the main way.
- **C. A second model that judges every write.** Catches more on approved sites, but it is slow,
  needs a model installed and is a guess every time. Out of scope here.

## How it works

- **Grant store.** `storage.local`, keyed by host (`www.` ignored). Value: `full` with duration
  `always`, or `full` for one Claude session (`once`, dropped when that session's window
  closes). Absent means read-only. A grant for `example.com` does not cover `sub.example.com`
  unless stored as `*.example.com` (the window offers the exact host only).
- **The check.** In `handleRequest`, before a tool runs, the background page resolves the tab's
  current host and the tool's kind (read or act; for `computer`: screenshot, scroll, zoom, hover
  and wait are read, the rest act). An act on a read-only host is refused with a message that
  says a person is being asked. The check runs again just before the action is dispatched, so a
  page that navigates between check and action is caught. Actions routed into a frame from
  another site are checked against the top page's host: the grant is for the page Colin sees.
- **Asking.** A refused act opens the approval window (focused; this is the one time Claufari
  takes focus) unless one is already open for that host. The tool waits up to 30 s for an
  answer. On Once or Always it runs. On Keep read-only it fails with a message telling Claude
  not to retry and to tell the person; that answer is remembered for the session so the window
  does not come back.
- **No answer is not a no.** After 30 s, or if the window is closed without a choice, the tool
  fails with "the person has not answered yet; tell them, and try again when they say so".
  Nothing is remembered, and the window stays open for a late answer if it was not closed.
  The toolbar popup lists every site Claude asked about this session, each with Allow once,
  Always allow and Keep read-only, so a missed prompt or a misclick can be put right at any time.
- **Once.** A "once" grant belongs to the Claude session that asked and ends when that session
  disconnects from the bridge, not when a window closes.
- **Shared tabs.** Sharing a tab is Colin's own click, so Claude may act in that tab on the host
  it showed when shared, until it is unshared. Any other host in that tab follows the normal
  rules. The share button is disabled on a never-listed host.
- **Never-list.** Checked in `navigate`, `tabs_create` and whenever a watched tab commits a
  navigation. One of Claude's own tabs that lands on a listed host is sent back to the start
  page. A shared tab is Colin's: it is left where it is and unshared. Shipped as a list of host
  patterns in the extension; the user's additions and removals live in `storage.local`.
  Nothing overrides it except removing the entry: not "Allow everything", not `allowedSites`.
- **Untrusted wrapper.** Applied in the MCP server (`server/mcp-server.js`) to the text of
  `read_page`, `find`, `get_page_text`, console and network results, titles and URLs in
  `tabs_context`, and the page-derived part of action results. Any `<` that would start the
  wrapper's own tag inside the content is escaped.
- **Scripted setups.** `config.json` may carry `"allowedSites"`, a list of exact hosts, with the
  port when it is not the default (`"127.0.0.1:8123"`). No wildcards. The bridge re-reads the
  file whenever a Claude session connects and sends the list to the extension, which holds it
  apart from `storage.local`: removing a line revokes it, and the popup shows these entries as
  "from the settings file". `scripts/install.sh` adds nothing. `test/live.js` adds its own
  test-site hosts with their ports before it starts and removes them when it ends. Documented
  as "anything that can write this file can grant sites".
- **Allow everything.** A switch in the toolbar popup, stored in `storage.local`, off by
  default; while on, the popup and Claude's start page say so. It lifts the read-only default
  only; the never-list still applies.

## Testing

- Harness (`test/e2e.js`, which can send a real click through the rig): read tools work on an
  ungranted site; each act tool is refused; a scripted click on the approval buttons does
  nothing; a real click on Once, Always and Keep read-only does what it says; grants persist
  across an extension restart; removal takes effect at once; never-listed hosts cannot be
  opened or reached by redirect; a navigation between check and action is caught; wrapper
  escaping holds against a page that prints the closing tag.
- Real Safari (`test/live.js`): runs with `allowedSites` for the local test site and proves the
  55 existing checks still pass; one added check that an ungranted host is read-only. The real
  approval click in Safari is Colin's to try once, like the Stop button.

## Left to the builder

Names, file layout, wording of messages, the look of the approval window and popup list, and
the exact starting never-list (keep it short and editable).
