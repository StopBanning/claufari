# Updating by itself: build plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claufari moves itself to the newest published release at a quiet moment and says so in one line.

**Architecture:** A small module (`server/lib/updates.js`) knows releases, the source folder's state and the state
file. A detached script (`server/updater.js`) does one update. The bridge (`server/hub.js`) checks once a day,
waits for five quiet minutes and starts the updater; it hands "just updated" to the extension, which shows it in the
pill, and to the next tool result.

**Tech Stack:** Node (no new dependencies), git, the existing `scripts/install.sh`, the WebKit rig e2e harness.

**Spec:** `docs/design/auto-update.md` (approved 1 Dec 2026).

## Global Constraints

- Only tags of the form `vX.Y.Z` count as releases; never the tip of `main`.
- Default timings, overridable by environment for tests: check every 24 h (`CIS_UPDATE_EVERY_MS`), quiet for
  5 min (`CIS_UPDATE_QUIET_MS`), build limit 10 min (`CIS_UPDATE_BUILD_MS`), stale lock 30 min.
- Setting `autoUpdate: false` in `config.json` turns it off; absent means on.
- State file `<settings>/update.json`; log `<settings>/update.log` (last 200 lines); lock `<settings>/update.lock`.
- Pill text exactly: `Claufari updated to X.Y.Z`, or `Claufari updated to X.Y.Z. If Safari stops responding,
  quit and reopen it.`
- Tool-result line exactly: `Claufari was updated to X.Y.Z.`
- Extension scripts stay ASCII (install.sh refuses otherwise).
- Every PR on its own branch from `main`, merged with a merge commit; each new check shown to fail before its fix.

## Review Focus

1. A shallow one-line install (`git clone --depth 1`): the first check must deepen it, not skip it as "ahead of
   the release" (Task 1 test).
2. No network: no state change except "not checked", and another try within the hour (Task 1 test).
3. A command arriving while the updater is building: the bridge keeps answering until `install.sh` stops it; the
   next command reaches the new bridge (Task 3 test).
4. Two bridges or a stale lock from a crashed updater: exactly one updater runs; a lock older than 30 min is taken
   over (Task 3 test).
5. The note survives the bridge restart that the install causes, and shows once only (Task 4 test).

---

### Task 1: Releases, folder state and `claufari update` by tag

**Files:**
- Create: `server/lib/updates.js`
- Modify: `server/cli.js` (`update()`, about lines 163-195)
- Test: `test/e2e.js`, section `command line`, the "claufari update" block (about lines 1750-1790)

**Interfaces:**
- Produces:
  - `newestRelease(tags: string[], version: string) -> string | null`: the highest `vX.Y.Z` above `version`.
  - `async releaseTags(src: string) -> string[] | null`: from `git ls-remote --tags origin`; `null` without network.
  - `async folderState(src: string, tag: string) -> { ok: true } | { ok: false, reason: string }`: reasons
    `'not a git download'`, `'on branch X'`, `'changes of its own'`, `'ahead of the release'`. Deepens a shallow
    clone (`git fetch --unshallow --tags`) before the ancestor test.
  - `readState() -> object`, `writeState(patch: object) -> object` (merges into `update.json`).
  - `async moveTo(src: string, tag: string) -> { from: string }`: `git fetch --tags`, `git merge --ff-only <tag>`.

- [ ] **Step 1: Change the stand-in repository tests to tags, and add the new cases**

In the existing block, push a tag with each "newer version" (`git tag v0.0.2 && git push origin v0.0.2`), and set
the stand-in's version through a `VERSION` file the stand-in `cli.js` reads, or run `update()` with
`CIS_VERSION_OVERRIDE=0.0.1` (add that override to `config.js`, tests only). New checks:
- `claufari update moves to the newest release tag, not the tip of main`: a commit after `v0.0.2` on `main`
  stays out of `got/` after the update.
- `... and leaves a folder ahead of the release alone`: a local commit in `got/` → exit 1, "left alone".
- `... and deepens a shallow download first`: `got/` cloned with `--depth 1`; update succeeds.
- `... and without network says so and changes nothing`: `origin` renamed away; exit 1, message contains
  "could not be reached".

- [ ] **Step 2: Run, see the new checks fail**

Run: `ONLY="command line" OUT_DIR=~/work/scratch/au node test/e2e.js`
Expected: the four new checks FAIL (update still pulls `main`).

- [ ] **Step 3: Write `server/lib/updates.js` and switch `update()` to it**

`update()` keeps its messages ("Already the newest version.", "left alone", "Updated.") and now: tags →
`newestRelease` → `folderState` → `moveTo` → installer. Version comparison is numeric per part.

- [ ] **Step 4: Run, see all pass**

Same command. Expected: all `command line` checks PASS.

- [ ] **Step 5: Commit and PR** — "claufari update moves to the newest release, not the tip of main".

---

### Task 2: The updater

**Files:**
- Create: `server/updater.js`
- Modify: `scripts/get.sh` (clone without `--depth 1`), `scripts/install.sh` (one line before building:
  `If macOS asks to use your keychain, choose Always Allow, so updates can sign by themselves later.`, printed
  only when a terminal is attached)
- Test: `test/e2e.js`, same block

**Interfaces:**
- Consumes: Task 1's `releaseTags`, `newestRelease`, `folderState`, `moveTo`, `readState`, `writeState`.
- Produces: `node server/updater.js` (no arguments). Exit 0 always. Writes to `update.json`:
  `{ checkedAt, target, skipped: string | null, lastError: { at, message } | null, justUpdated: { from, to, at, safariOk: boolean } | null }`.

- [ ] **Step 1: Tests**, with the stand-in repository and `CIS_HOME` pointing at a lab folder:
- `the updater installs the newest release and records it`: `justUpdated.to === '0.0.2'`, the stand-in's
  "install ran" marker file exists, `got/` is on `main` at `v0.0.2`.
- `... and when the build fails, main goes back and the failure is recorded`: stand-in `install.sh` exits 1 at
  `v0.0.3`; afterwards `git -C got rev-parse HEAD` equals the `v0.0.2` commit, `lastError.message` holds the
  installer's last line, `justUpdated` unchanged.
- `... and a build that hangs is stopped at the limit`: stand-in sleeps 30 s, `CIS_UPDATE_BUILD_MS=1500`;
  the updater exits within 5 s with `lastError.message` containing "took too long".
- `the one-line installer no longer downloads a shallow copy`: `git -C got rev-parse --is-shallow-repository`
  is `false`.

- [ ] **Step 2: Run, see them fail** (`ONLY="command line"`). Expected: FAIL, `server/updater.js` missing.

- [ ] **Step 3: Write `server/updater.js`**

Order: lock check (Task 3 writes the lock; the updater removes it on exit) → tags → `folderState` → remember
`HEAD` → `moveTo` → run `install.sh` with no stdin, `CLAUFARI_FROM_GET=1`, killed after `CIS_UPDATE_BUILD_MS` →
on failure `git reset --keep <old>` and `lastError` → on success `justUpdated` with `safariOk` from Step 4.
Skip the Safari check when `CIS_UPDATE_NO_VERIFY=1` (tests).

- [ ] **Step 4: The check after installing**: for up to 2 minutes, run the installed
`claufari doctor --json` (add a `--json` flag to `server/doctor.js` returning `{ bridge: bool, tabsAnswer: string }`)
every 10 s; `safariOk` is true once `tabsAnswer === 'ok'`.

- [ ] **Step 5: Run, all pass; commit and PR** — "An updater that installs the newest release and keeps the old
one if anything fails".

---

### Task 3: The bridge checks and picks a quiet moment

**Files:**
- Modify: `server/hub.js` (timer next to `armIdleExit`, about line 590; `onClientMessage` call path, about line 652)
- Test: `test/e2e.js`, new section `updating by itself`, placed before `nothing is left behind`

**Interfaces:**
- Consumes: Task 1's `readState`, `writeState`, `releaseTags`, `newestRelease`, `folderState`; Task 2's
  `server/updater.js`.
- Produces: in `hub.js`, `lastCommandAt` (ms, updated on every `call` and while `pending.size > 0`) and
  `maybeUpdate()`, run at start and every `min(60 s, CIS_UPDATE_QUIET_MS)`.

- [ ] **Step 1: Tests**, with a lab source folder recorded in `<CIS_HOME>/source`, a stand-in installer that writes
a marker file, `CIS_UPDATE_EVERY_MS=0`, `CIS_UPDATE_QUIET_MS=1500`, `CIS_UPDATE_NO_VERIFY=1`:
- `the bridge starts the updater once commands have stopped for the quiet time`: marker exists within 6 s
  after the last call.
- `... and a command resets the wait`: calls every 500 ms for 4 s → no marker; then within 6 s of stopping, marker.
- `... and does nothing when autoUpdate is false`: `config.json` `autoUpdate: false` → no marker after 6 s,
  `update.json` records `skipped: 'turned off'`.
- `... and only one updater runs`: two hubs on the same home (one loses the port race) → one marker line;
  a lock file 31 minutes old is taken over, a 1-minute-old one is not.
- `... and a call made during the update is answered`: a `tabs_context` while the stand-in installer sleeps 2 s
  returns normally.

- [ ] **Step 2: Run, see them fail** (`ONLY="updating by itself"`).

- [ ] **Step 3: Implement `maybeUpdate()`**: skip if `autoUpdate === false`; skip if `checkedAt` younger than
`CIS_UPDATE_EVERY_MS`; tags (`null` → leave `checkedAt` unset); no newer release → `checkedAt` and stop;
`folderState` not ok → record `skipped` and `checkedAt`; else remember the target and, once
`Date.now() - lastCommandAt >= CIS_UPDATE_QUIET_MS` and `pending.size === 0`, take the lock (pid + time) and
spawn `updater.js` detached with `stdio: 'ignore'`.

- [ ] **Step 4: Run, all pass; commit and PR** — "The bridge updates Claufari at a quiet moment, once a day".

---

### Task 4: The note in the pill and in the next result

**Files:**
- Modify: `server/hub.js` (`currentSettings`, the `response` forwarding at about line 343),
  `extension/background.js` (`applySettings`, the overlay call that passes `label`), `extension/content.js`
  (overlay `label` handling, about line 2767)
- Test: `test/e2e.js`, section `updating by itself`

**Interfaces:**
- Consumes: `update.json` `justUpdated` from Task 2.
- Produces: settings field `updated: { to: string, safariOk: boolean } | null`; extension message
  `{ type: 'updated-shown' }` to the bridge, which then sets `justUpdated` to `null` and `noticeSent` to true;
  the bridge adds `notice: 'Claufari was updated to X.Y.Z.'` to the first `result` it forwards after start when
  `justUpdated` is set; `server/mcp-server.js` prints a `notice` as the first line of the tool's text.

- [ ] **Step 1: Tests** (write `justUpdated: { to: '9.9.9', safariOk: true }` into the test home's `update.json`,
restart the bridge):
- `after an update, the next action's pill says so`: after a click, the pill label read by `javascript_tool`
  on the overlay is `Claufari updated to 9.9.9`; 6 s later it is `Claude is using this tab`.
- `... once only`: after a second action, never the update text; `update.json` `justUpdated` is `null`.
- `... and the next tool result says it once`: first result after restart starts with
  `Claufari was updated to 9.9.9.`; the second does not.
- `... and when Safari did not answer after the update, the pill says to reopen it`: `safariOk: false` → the
  longer text.

- [ ] **Step 2: Run, see them fail.**

- [ ] **Step 3: Implement**: pill shows the update text for 4 s, then the usual label; the extension sends
`updated-shown` after showing it.

- [ ] **Step 4: Run, all pass; commit and PR** — "After updating itself, Claufari says so once".

---

### Task 5: Doctor, docs and one real update

**Files:**
- Modify: `server/doctor.js` (one line), `README.md` (updating section), `CHANGELOG.md`, `ROADMAP.md` (remove the
  item), `docs/design/auto-update.md` (status: built)
- Test: `test/e2e.js` doctor checks

- [ ] **Step 1: Test**: `doctor reports updating by itself`: with `update.json` `{ checkedAt: <now>,
lastError: null }` the doctor prints `ok    Updates by itself: on, last checked`; with `lastError` it prints
`note  Updates by itself: the last update failed on`; with `autoUpdate: false`, `Updates by itself: off`.

- [ ] **Step 2: Fail, implement, pass; full e2e run.**

- [ ] **Step 3: Live, end to end**: install from a checkout at the current release; in a lab copy of the
repository tag a fake newer version; point `<settings>/source` at that copy; set `CIS_UPDATE_EVERY_MS=0`,
`CIS_UPDATE_QUIET_MS=60000` for the bridge; use Safari through Claufari, stop, wait; see the pill line and
`claufari doctor` clean. Put `<settings>/source` back afterwards.

- [ ] **Step 4: Commit and PR** — "Doctor shows updating by itself; docs". Then release through the usual review.
