# Safari profiles

Written 28 Nov 2026, for 0.6. Choosing the profile was added the same day.

## What Safari does

Apple's WWDC23 session "What's new in Safari extensions"
([10119](https://developer.apple.com/videos/play/wwdc2023/10119/)) says that every profile
where an extension is turned on gets an entirely new instance of it, with its own background
page and its own storage, and that the instance sees only that profile's windows and tabs.
Extensions are off in a new profile until the person turns them on.

So with Claufari on in two profiles there are two copies of the extension, each holding the
same bridge secret, each numbering its own tabs, each connecting to the bridge.

## What went wrong

The bridge kept one extension connection and let a newer one replace it, which is right for
an extension that Safari reloaded. With two copies it meant a fight: measured in the test
rig, the two replaced each other 13 times in 10 seconds. Every replacement failed the
actions in flight, hid the page markers, and sent the next action to whichever copy had just
won, so a session's tab numbers pointed into the other profile.

Two smaller faults came with it. The bridge's record of "which session has which windows"
(used to carry on after a reload) was one record, handed to whichever copy connected. A copy
only adopts a window that matches the record in position, size and every tab address, so it
did not take another profile's windows in practice, but nothing stopped it in principle.
And Stop was kept by each copy for itself: pressing Stop in one profile left Claude working
in the other.

## What the bridge does now

- **A name per copy.** Each copy makes a random name once and keeps it in its own storage,
  which Safari keeps per profile. It sends the name when it connects. The bridge keeps one
  connection per name: the same name coming back (a reload) replaces its old connection;
  a different name is another profile and stays beside it. A copy from 0.5 sends no name
  and is treated as one old-style copy; a session working in it follows the same profile,
  without a word, once that profile's copy comes back with a name after the update.
- **A session stays in one copy.** The first time a session needs Safari it is given the
  copy whose record lists it (a bridge restart under a running session), or else the start
  profile below. Requests, pending answers and records are kept per copy, so a copy that
  drops fails only its own requests and gets back only its own record. Tab ids stay plain
  numbers, as in Claude in Chrome; within one copy they cannot clash.
- **When a session's copy goes away** the bridge waits for it (a reload takes a few
  seconds), up to 10 seconds when another profile is connected. If it does not come back,
  the session is moved to another profile and the call that noticed says so: another profile
  means other sign-ins, so a copy going away never moves a session silently.
- **Stop and Close everything apply to every profile.** A press in any profile is passed on
  to the others. The newest press wins, so a copy that was away and comes back learns the
  current state instead of overriding it. As a side effect, Stop now survives an extension
  reload.
- **Status** says how many profiles are connected (`safari_status`, `claufari doctor`, the
  toolbar popup).

## Choosing the profile (added the same day)

- **Names are the person's.** As far as we found, Safari gives an extension only an
  identifier for its profile (to the native side), never its name. So each profile's toolbar
  button lets the person name it, and until then it is "Profile 1", "Profile 2"... in the
  order the bridge first met the copies. Names, numbers and the choice below are kept in
  `profiles.json` in the settings folder, written only by the bridge, so it never races the
  settings file.
- **"Claude starts here"**, ticked in one profile's toolbar button, is where new sessions
  start. Without it, the lowest-numbered profile ("Profile 1"), by the numbers kept in
  `profiles.json`. (It used to be the copy connected longest, which changed with the order
  the copies reconnected after each bridge restart.) A fixed choice rather than "the profile
  the person used last": it is predictable, and another profile is another set of accounts.
  A session whose profile goes away moves by the same rule.
- **Claude's tools follow Claude in Chrome's:** `list_connected_browsers` (deviceId, the
  person's name, `inUse`, `claudeStartsHere`), `select_browser` (by deviceId or name), and
  `switch_browser`, which shows "Use this profile" in every profile's toolbar button (the
  badge shows "?") and waits up to 2 minutes for the person to click it in the one they
  want. Claude can move a session between profiles where Claufari is on, but only the person
  names profiles or chooses where sessions start, and only by a real click or key press.
- **A session's own server remembers its profile.** The bridge tells it whenever it is placed
  or moved, and the server says so again when it reconnects to a restarted bridge. Before
  this, a bridge restart could place a session in the other profile without telling it. The
  command-line client starts a new server for each command, so for it the bridge's memory
  (kept while the session lingers) is what holds the profile.

## What is not done

- **Sharing a tab from another profile.** A shared tab is visible to sessions working in the
  profile it was shared from.
- **Permissions are per profile.** Sites allowed from the toolbar, "Allow everything" and
  never-list additions live in each copy's storage. That is arguably right (another profile
  is another identity), and it is documented rather than changed.

## How it is tested

Real Safari profiles have not been tried yet. The harness runs a second copy of the
extension in a second rig with storage of its own, which is what the bridge sees from a
second profile. For that the rig now fixes its extension's identifier when given
`--persist`, because WebKit keeps extension storage under that identifier and otherwise
makes a new one on every launch. `test/e2e.js`, section "Safari profiles", checks that the
copies stay side by side, that a session keeps its own tab through it, that Stop, Resume and
Close everything cross over, that a copy going away is noticed and the session told, and
that a copy restarted or reloaded comes back under its own name. The same section then
names a profile by typing in its popup, ticks "Claude starts here" (a script's click must
not count), starts a session there, moves a session with `select_browser`, answers a
`switch_browser` with a real click in the other profile, and restarts the bridge under a
session to check that it stays in the profile it chose.

Writing those checks found that in WebKit a script's click on a checkbox fires a "change"
event marked as trusted, so the popup's switches now answer the click itself.

Building that test found one more fault, not about profiles: when the rig quit without a
closing handshake, the bridge never noticed, because the HTTP server keeps half-closed
sockets open, and requests waited 60 seconds for an answer. The WebSocket code now ends the
connection when the other side does. Real Safari's disconnects in our logs (27 of them) all
closed properly, so this mainly matters when Safari or its network process is killed.
