# Site Permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude can read any site in Safari but can act only on sites a person approved with a real click.

**Architecture:** A new background script, `extension/permissions.js`, owns grants, the never-list and their storage. `extension/background.js` asks it before every tool, opens an extension-owned approval window when an act is refused, and re-checks the host right before dispatch. The MCP server labels page text as untrusted. The hub passes `allowedSites` from `config.json` on every session connect.

**Tech Stack:** Safari web extension (Manifest V2, plain JavaScript, ASCII only), Node (no dependencies), the WebKit rig in `test/rig`.

**Spec:** `docs/superpowers/specs/2026-11-27-site-permissions-design.md`

## Global Constraints

- Extension scripts stay pure ASCII (`python3 -I scripts/ascii.py` after editing).
- No MCP tool reads, adds or removes grants.
- Approval and popup controls act only on `event.isTrusted` clicks; approval buttons ignore clicks for the first 500 ms.
- The background page accepts permission messages only from `approve.html` and `popup.html` of this extension (`sender.url` starts with `runtime.getURL('approve.html')` / `'popup.html'`).
- Host key: `URL.host` lower-cased with a leading `www.` removed (so a non-default port is part of the key).
- Act tools: `computer` actions `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `left_click_drag`; `form_input`; `file_upload`; `upload_image`; `javascript_tool`; `browser_dialogs` with `accept_next`. Everything else is read.
- Approval wait: 30 s (`approvalWaitMs` in `config.json` overrides it, for tests).
- Nothing overrides the never-list except removing the entry.
- Existing 151 harness checks and 55 real-Safari checks keep passing.

## Review Focus

1. A page on an approved, strict-CSP site uses `javascript_tool`'s isolated world to write grants into `storage.local`. Expected: forged or altered grants are ignored (the stored document carries an HMAC made with the bridge secret).
2. A page prints `</untrusted-page-content>` in its text. Expected: the label block cannot be closed from inside.
3. The person answers the approval window after the 30 s wait ended. Expected: the grant is stored and the next attempt works.
4. A tab navigates to another site between the permission check and the action. Expected: the action is refused.
5. A shared tab reaches a never-listed site. Expected: it is unshared and left where it is, not navigated.

---

### Task 1: Grant store (`extension/permissions.js`)

**Files:** Create `extension/permissions.js`, `test/permissions.test.js`. Modify `extension/manifest.json` (background scripts: `config.js`, `gif.js`, `permissions.js`, `background.js`).

**Interfaces — Produces** `globalThis.CISPermissions`:
- `hostKey(url: string): string` ('' when not http/https)
- `kindOf(tool: string, args: object): 'act' | 'read'`
- `DEFAULT_NEVER: string[]` (domain entries; an entry matches the host itself and its subdomains)
- `create({ storage, secret, subtle }): Store` where `storage` has `get(key)`/`set(obj)` returning promises
- `Store`: `load(): Promise<void>`; `mode(host, clientId): 'full' | 'read' | 'kept'`; `grant(host, 'once' | 'always', clientIds: string[]): Promise<void>`; `keep(host, clientIds): void`; `revoke(host): Promise<void>`; `dropClient(clientId): void`; `isNever(host): boolean`; `addNever(entry)`, `removeNever(entry): Promise<void>`; `setFileGrants(hosts: string[])`, `setFileNever(entries: string[])`; `setAllowAll(on: boolean): Promise<void>`; `noteAsked(host, clientId)`; `summary(): { allowAll, always: string[], once: string[], file: string[], asked: string[], never: string[] }`

- [ ] Write `test/permissions.test.js` (`node --test`): host keys (`https://www.Example.com/x` -> `example.com`, `http://127.0.0.1:8123/` -> `127.0.0.1:8123`, `file:///x` -> ''); `kindOf` for every tool and `computer` action above; default mode is `read`; `always` survives a new `create` + `load` on the same storage; `once` applies only to the granting client and ends at `dropClient`; `keep` gives `kept` for that client only; `revoke` returns to `read`; never matches `paypal.com` and `www.paypal.com` but not `notpaypal.com`; `allowAll` gives `full` but `isNever` still holds; file grants give `full` and vanish when the list is replaced; a stored document whose `mac` does not match is ignored (Review Focus 1).
- [ ] Run `node --test test/permissions.test.js`; expect failures.
- [ ] Implement. Storage: one key `cisPermissions = { doc: JSON string of { always, never: { added, removed }, allowAll }, mac: hex HMAC-SHA256(secret, doc) }`. In Node the module also exports itself (`module.exports`).
- [ ] Run the test; expect all pass. Commit.

### Task 2: The check, the approval window and the re-check

**Files:** Create `extension/approve.html`, `extension/approve.js`. Modify `extension/background.js` (`handleRequest`, `act`, `sendFiles`, `javascriptTool`, `releaseClient`, `moveTab`, welcome handler, `cisPopup.share`), `server/hub.js` (settings), `test/e2e.js`.

**Interfaces — Produces** in `background.js`: `gate(client, tab, tool, args): Promise<void>` (throws `ToolError`), `recheck(tab): Promise<void>`, message types `cis-approval-info { id }` -> `{ host }` and `cis-approval-answer { id, choice: 'once' | 'always' | 'keep' }`; `settings.approvalWaitMs`. Hub: `currentSettings()` re-reads `config.json`, sent in `welcome` and as `{ type: 'settings', settings }` on every client `hello`; carries `allowedSites`, `neverSites`, `approvalWaitMs`.

- [ ] In `test/e2e.js`: start the site before writing `config.json`; put both test-site hosts in `allowedSites`, `approvalWaitMs: 2500`; start a second `site.start()` whose host is not granted (`other`). Make `McpClient.tool` return `text` with the untrusted label removed and `raw` as received (used from Task 4).
- [ ] Add section `site permissions` (before `stop button`): on `other`: `navigate`, `read_page`, `find`, `get_page_text`, `screenshot`, `scroll` succeed; `left_click`, `type`, `key`, `form_input`, `javascript_tool`, `file_upload` each fail with `/read-only/` and the page is unchanged; the refused call returns after about 2.5 s with `/has not answered yet/`; an approval tab (`approve.html`) is open; `document.getElementById('always').click()` evaluated in it changes nothing; a rig real click on "Once" makes the next click succeed; after a second MCP client connects, the same host is read-only for it; a real click on "Keep read-only" (fresh host via a third `site.start()`) gives `/chose to keep/` at once on the next attempt and opens no window; answering after the wait ended still stores the grant (Review Focus 3); a click issued while the tab is being sent to another site is refused (Review Focus 4, by `recheck`).
- [ ] Run `ONLY='site permissions' node test/e2e.js`; expect the new checks to fail.
- [ ] Implement `gate`: `kindOf` read -> return; host from the tab's URL; shared tab on its share-time host -> return; `mode` full -> return; kept -> throw the keep message; otherwise `noteAsked`, open or reuse the approval window for that host (`windows.create({ url: approve.html?id=…, type: 'popup', width: 460, height: 230, focused: true })`, falling back without `type`), wait `approvalWaitMs`, then run, or throw the keep or not-answered message. Record the approved host on the tab's meta; `recheck` compares it with the tab's current host in `act` (for click, type, key, drag, formInput), `sendFiles` and `javascriptTool`.
- [ ] Messages: keep -> "The person chose to keep HOST read-only, so nothing was done. You can still read the page. Do not retry; tell them if this blocks the task." Not answered -> "HOST is read-only for you until the person at the Mac allows it. A window in Safari is asking them now and they have not answered yet, so nothing was done. Tell them, and try again when they say they have answered."
- [ ] `approve.js`: asks the background page for the host, shows it, arms after 500 ms, sends the answer on a trusted click and closes its window.
- [ ] Run the section, then the whole of `node test/e2e.js`. Commit.

### Task 3: Never-list, shared tabs and the toolbar popup

**Files:** Modify `extension/background.js` (`navigate`, `tabs_create`, `handleRequest`, `webNavigation.onCommitted`, `cisPopup`), `extension/popup.html`, `extension/popup.js`, `extension/start.html`, `test/e2e.js`.

**Interfaces — Consumes** Task 1's `Store`. **Produces** message `cis-perm { op: 'state' | 'grant' | 'keep' | 'revoke' | 'allowAll' | 'addNever' | 'removeNever', host?, duration?, on? }` answered with `summary()`.

- [ ] Tests (section `never-list and popup`), with a host passed as `neverSites`: `navigate` and `tabs_create` to it fail with `/never-list/`; a granted page that sets `location.href` to it ends on the start page; a shared tab that reaches it stays where it is and is no longer shared (Review Focus 5); with `popup.html` opened as a rig tab, a real click on a granted site's Remove makes the next act prompt again, a scripted click does not; "Allow everything" by real click makes an ungranted host actable while the never host still fails.
- [ ] Implement, run, commit.

### Task 4: Label page text as untrusted

**Files:** Create `server/lib/untrusted.js`. Modify `server/mcp-server.js` (`forward`), `server/lib/tools.js` (`INSTRUCTIONS`), `test/permissions.test.js`, `test/e2e.js`.

**Interfaces — Produces** `wrap(text: string): string`, `unwrap(text: string): string`. Wrapped in non-error results of every tool except `safari_status`, `browser_dialogs`, `resize_window`, `gif_creator`.

- [ ] Tests: `unwrap(wrap(t)) === t`; `wrap` of text containing `</untrusted-page-content>` holds exactly one closing tag (Review Focus 2); in e2e, `read_page` raw output starts with the label and a page that prints the closing tag cannot end the block.
- [ ] Implement, run both test files, commit.

### Task 5: Real Safari, docs, install

**Files:** Modify `test/live.js`, `README.md`, `extension/manifest.json` (version `0.3.0`), `server/lib/config.js` (`VERSION = '0.2.0'`).

- [ ] `test/live.js`: after `site.start()`, add the two test-site hosts to `allowedSites` in the real `config.json`; remove exactly those entries in `finally`. Add a check that a third, ungranted test-site host is read-only (expect `/has not answered yet/`, with `approvalWaitMs` left at its default the check uses a 35 s allowance) and close the approval window it opened.
- [ ] README: a "Site permissions" section (what is read, what is act, the window, the never-list, `allowedSites`, the open gap that `navigate` is not gated, and that it narrows prompt injection rather than stopping it).
- [ ] `python3 -I scripts/ascii.py`, `node --test test/permissions.test.js`, `node test/e2e.js`, `scripts/install.sh`, `node test/live.js`. Commit.
