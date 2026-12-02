# Updating by itself

Status: built (PRs 95-109), 2 Dec 2026. The plan is `auto-update-build-plan.md`.

## Why

Someone who is not a developer will never type `claufari update`, so their copy falls behind for good: they
miss every fix since the day it was installed. Claufari should keep itself on the newest release with nobody
doing anything, and say so in one line afterwards.

## What it does, as a person sees it

Nothing, most days. On a day a new release is out and Claude uses Safari, Claufari updates itself the next time
Claude has been quiet in Safari for 30 minutes. The next time Claude acts in Safari, the pill at the bottom of the
tab reads, for a few seconds:

    Claufari updated to 0.8.5

Then it goes back to "Claude is using this tab". There is nothing to click and no dialog.

## Goals

- Stay on the newest **published release**, never on unreleased work.
- Update only at a quiet moment: never while Claude is in the middle of something.
- A failed update changes nothing that works: the installed app stays as it was, and it tries again the next day.
- Say what happened: one line in the pill after an update; `claufari doctor` shows the last check and any failure.

## Non-goals

- Ready-made downloads. Builds still happen on the person's Mac (a signed download needs a paid Apple developer
  account, which this project does not have).
- Updating on days Claude does not use Safari (decided: "only when used", so nothing new runs in the background).
- Undoing an update that installed fine.
- Updating Node, Apple's command line tools or Safari.

## Anti-goals (a failure even if it "works")

- A password or keychain dialog appearing out of nowhere.
- An update landing in the middle of a task, or Safari left not answering with nobody told.
- Touching a developer's own checkout (a branch, changes of its own, commits not in a release).
- Installing code that was merged but not released.

## Decisions (the maintainer, 1 Dec 2026)

- Build it next, before more exploring.
- Silent, with a one-line note afterwards (not "ask first").
- Only on days Claude uses Safari.
- Approach A below: the bridge checks and picks a quiet moment.

## Approaches considered

- **A. The bridge checks, and updates at a quiet moment (picked).** The bridge (`server/hub.js`) runs exactly
  when Claude uses Safari. Once a day it looks for a newer release; when there is one, it waits until no command
  has come for 30 minutes, starts the updater and steps aside. Only this one picks its moment.
- **B. Check when a Claude session starts.** Simpler, but the update lands as someone begins a task: a minute's
  wait and a possible Safari restart at the worst time.
- **C. The Safari extension checks.** It can see a new release but cannot build or install, so it would hand off
  to the bridge anyway: A with an extra step.

## How it works

### 1. Is there a newer release? (in the bridge)

- The source folder is the one `install.sh` records in `<settings>/source` (`~/.claufari` for a one-line install).
- At most once every 24 hours (time of the last check in `<settings>/update.json`), and only while the bridge
  runs: at start, then hourly.
- Release tags are read with `git ls-remote --tags origin` (no GitHub API token, no rate limit). The newest tag
  of the form `vX.Y.Z` above the running `VERSION` is the target. Tags are only cut for published releases.
- Skipped, and recorded as skipped with the reason, when:
  - `autoUpdate` is `false` in the bridge settings (`config.json`); it is on by default;
  - the source folder is not a git checkout, is not on `main`, has changes of its own, or has commits that are
    not in the target tag (a developer's checkout: `git merge-base --is-ancestor HEAD <tag>` fails).

### 2. A quiet moment (in the bridge)

- Quiet = no tool command from any Claude session for 30 minutes, and none in flight (five at first; changed
  2 Dec 2026, the maintainer: five minutes can fall inside a task while Claude waits for an answer).
- Checked every minute once a target is known. A command arriving resets the wait.
- When quiet: write a lock (`<settings>/update.lock` with the pid; a lock older than 30 minutes is stale), start
  the updater detached, and keep serving until the installer stops the bridge (as `install.sh` already does).

### 3. The updater (`server/updater.js`, new)

Runs on its own, logs to `<settings>/update.log` (last 200 lines kept).

1. `git fetch --quiet --tags origin`, then `git merge --ff-only <tag>` on `main`, so the folder stays on `main`
   and `claufari update` keeps working.
2. Run `scripts/install.sh` with no terminal. `install.sh` builds in `build/` first and only replaces the app
   after the build succeeds (it runs with `set -e`), so a failed build leaves the installed app untouched.
3. On a failed build: move `main` back to where it was (`git reset --keep <old>`), record the failure (the last
   lines of the build output) in `update.json`, and stop. The next check tries again the next day.
4. On success: record `{ from, to, at }` as `justUpdated` in `update.json`.
5. Check that it works: within two minutes, the new bridge reaches the extension and Safari answers a tab request
   (the same checks as `claufari doctor`). If Safari does not answer, record that too: the note then says to
   reopen Safari (see 4).

### 4. The note (bridge, extension)

- The bridge passes `justUpdated` to the extension with its settings when it connects.
- On the next action in a Claude tab, the pill shows "Claufari updated to X.Y.Z" for about 4 seconds, then its
  usual text. The bridge clears `justUpdated` once the extension says it was shown.
- If the check after installing found Safari not answering, the line is "Claufari updated to X.Y.Z. If Safari
  stops responding, quit and reopen it." (Shown once Safari answers again.)
- The first tool result after an update also carries one line, "Claufari was updated to X.Y.Z", so the agent
  knows why tabs may have reloaded.

### 5. Doctor and settings

- `claufari doctor` gains one line: "Updates by itself: on; last checked <time>; newest release installed" or
  the reason it is skipped or failing ("the last build failed on <date>: <line>").
- `claufari update` keeps working by hand, unchanged, except that it now updates to the newest release tag rather
  than the tip of `main` (same reasoning: never unreleased work).

## Signing and the keychain

Every update builds and signs on the person's Mac. macOS asks about the keychain the first time a signing key is
used; once "Always Allow" was chosen, later signing is silent. The first install runs in Terminal with someone at
the Mac, so that is where the question appears. The installer (and `claufari setup`) should say before signing:
"If macOS asks to use your keychain, choose Always Allow, so updates can sign by themselves later." An ad hoc build
(no certificate) needs no keychain at all.

Not verified on a fresh Mac: whether a build started from the bridge, with no terminal, can show that dialog when
"Always Allow" was never chosen. The updater must not wait on it: the build runs with a 10-minute limit and is
recorded as failed if it hits it.

## Safeguards added after the pre-release review (2 Dec 2026)

- The build runs with the updater's own node first on PATH (a bridge started by the Claude desktop app has a bare PATH).
- A release whose `server/lib/config.js` says another version is left alone (it would be installed again every day).
- `install.sh` copies and checks the new app beside the old one, then swaps it in.
- No dialogs: without Apple's command line tools (git is then a shim that shows Apple's install dialog) nothing
  runs; git runs with `GIT_TERMINAL_PROMPT=0`.
- A copy signed ad hoc is not updated by itself: it runs only while Safari allows unsigned extensions.
- `claufari update` shares `update.lock`; tags are fetched with `--force`; the one-line install uses release tags.

## Tests

- Rig e2e, with a local bare repository standing in for GitHub (tags `v0.0.1`, `v0.0.2`) and `SKIP_REGISTER=1`
  installs into a temporary folder:
  - a newer tag is found; an older or equal one is not;
  - skipped for a folder on another branch, with changes, or ahead of the tag;
  - the update waits for five quiet minutes (clock shortened by an environment variable) and a command resets it;
  - a failing build leaves the installed app and moves `main` back; the failure shows in `update.json`;
  - after a successful update the next action's pill shows the line once, and the next tool result carries its line.
- Live: install 0.8.x from a tag, publish nothing, point the updater at a local repository with a newer tag, and
  watch one real update end to end in Safari.

## Calls made while writing this (not yet confirmed by the maintainer)

- `claufari update` by hand also moves to release tags instead of the tip of `main`.
- The one-line install clones with `--depth 1`, which breaks `merge-base` and the fast-forward to a tag. The
  updater runs `git fetch --unshallow` (or `--deepen`) once before its first check, and `get.sh` stops cloning
  shallow.
- No network: the check is skipped quietly and counts as not done, so it runs again within the hour.
- 30 quiet minutes, a 24-hour check interval and a 10-minute build limit are set in one place each.

## Left to the builder

- Exact file names and the shape of `update.json`.
- How the bridge learns "in flight" (it already tracks requests per session).
- The wording of the doctor line.
