# Real clicks: pressing page elements through macOS Accessibility

Design, 28 Nov 2026. Status: waiting for Colin's approval.

## Why

Claufari's clicks are made by script inside the page, so the page sees `isTrusted: false`.
Most sites do not care. Some do: bot checks, buttons that only act on a genuine gesture,
pop-ups, clipboard writes. Claude in Chrome produces genuine input through Chrome's debugger;
Safari has no such thing for extensions. This is Claufari's largest gap against both Chrome's
extension and the Safari projects ahead of it.

## What exists elsewhere (read 28 Nov 2026)

Four Safari projects get trusted clicks by asking macOS Accessibility to *press* the element:
SafariPilotMCP, safari-mcp, background-safari-mcp and safari-claude. Safari stays in the
background and the pointer does not move. The alternative used by others, posting mouse
events to the system, takes the user's pointer, needs Safari in front, and silently does
nothing on macOS 26 according to safari-mcp's open issue 29. That route is not considered here.

## Measured before designing (macOS 27.2.1, WebKit in the test harness, not Safari)

A small program found a page element through Accessibility and acted on it, while the
harness window was parked off screen and another app was in front:

| Target | Action | What the page saw |
|---|---|---|
| `<button>` | press | `mousedown`, `mouseup`, `click`, all trusted. A scripted click on the same button: untrusted. |
| `<div>` with only a click listener | press | trusted `click` |
| `<a href>` | press | trusted `click`, and the link was followed |
| `<input type=text>` | focus, then set value | trusted `focus`; the field really had focus; trusted `beforeinput` and `input`; value set |
| button inside a frame from another site | press | found and pressed |

No `pointerdown`/`pointerup` and no key events are produced this way.

Not measured, because it can only be measured in Safari itself: whether this works while
Safari is hidden, and whether asking Safari for its accessibility tree has side effects.

## Goals

1. A left click on a page element is a real click when Claufari is allowed to make one, and a
   simulated one otherwise. The tool result says which.
2. Clicking into a text field gives it real focus, including inside a frame from another
   site (where Safari refuses focus from script). `form_input` on a text field enters the
   text as genuine input.
3. Claufari itself changes nothing about the user's Mac while this happens: no pointer
   movement, no window coming forward, no focus taken. (What a page may do once it has
   received a genuine click is a separate matter: see "What a real click can set off".)
4. The permission is held by a small program that can do only this, not by the Claude app or
   the terminal.
5. Without the permission everything works exactly as it does today.

## Not in this change

- Real key presses, right, double and triple clicks, drags, hover. They stay simulated.
- Clicks at bare coordinates where there is no element to press (a canvas).
- Posting events to the system, in any form.

## What would make it a failure even if it works

- The pointer moves, or Safari comes forward.
- The helper can be made to press something outside a tab Claude is allowed to act in.
- A user who never grants the permission notices any difference.

## Approaches considered

- **A. A helper app inside Claufari.app that holds Accessibility (chosen).** macOS shows
  "Claufari Helper" in System Settings, the grant covers one small program, and the bridge
  starts it on demand.
- **B. A helper run as a child of the server.** Simpler, but macOS then attributes the
  permission to the parent: the Claude app or the terminal. That hands a broad permission to
  a large program, and it is what two of the neighbours do. Rejected.
- **C. System mouse events.** Rejected above.

## How it works

**The helper.** `Claufari.app/Contents/Helpers/Claufari Helper.app`: a background-only app
(no Dock icon, no window), not sandboxed (a sandboxed app may not use Accessibility on other
apps), signed with the same identity as the app, with its own bundle id. The container app
and the extension stay sandboxed as they are.

**What it can do.** One operation, on "the element carrying this marker, in the Safari
window at this position and of this size": press. (First built with three: press, focus,
set value. See "What Safari showed".) It has no operation that
takes screen coordinates, another app, a key, or a script. It only looks inside Safari's
windows (in tests: a process the test names).

**Who may ask.** The helper listens on a socket in Claufari's settings folder, readable only
by the user, and both sides prove they hold the bridge secret, the same handshake the
extension uses. Only the bridge connects.

**One real click, step by step.**
1. The permission check for the site runs first, as for every action. On a read-only site
   nothing below happens.
2. The content script scrolls the element into view, sends the hover and `pointerdown` /
   `pointerup` events it sends today (libraries that open menus on `pointerdown` still work),
   and puts a random marker class on the element.
3. The background page makes sure the tab is the selected one in its window and sends the
   bridge: press the element marked X in the window at these bounds.
4. The helper finds that window by position and size, finds the element whose class list
   contains the marker, and presses it. The page receives real `mousedown`, `mouseup`, `click`.
5. The content script removes the marker. The result reads "Clicked ... (real click)".
6. If any step fails (no helper, no permission, window minimized, element not found, press
   refused), the content script sends the simulated `mousedown`/`mouseup`/`click` it sends
   today and the result reads "(simulated click)", with the reason the first time.

A text field takes the same path with "focus" instead of "press"; `form_input` on a text
field uses "focus" then "set value". `type` keeps using the browser's editing commands, which
already give genuine input events, and now finds real focus waiting for it.

**Starting and stopping.** The bridge starts the helper the first time a click wants it and
the user has switched real clicks on; the helper exits when the bridge does. `claufari
doctor` reports the helper and its permission like every other link.

**Switching it on.** Off until asked for. `claufari real-clicks on` starts the helper, which
asks macOS to show its permission dialog; Colin flips the switch for "Claufari Helper" in
System Settings > Privacy & Security > Accessibility. `claufari real-clicks off` stops using
it. The choice is stored in the settings file as `"realClicks": true`.

## Which clicks become real (Claude's call)

A press carries no coordinates: the element is pressed as a whole, at its centre.

- A click **by reference** is real: it already means "this element".
- A click **by screenshot coordinates** is resolved to the element under the point, as today.
  It becomes real when that element, or a near ancestor, is something that is pressed as a
  whole: a link, a button, a checkbox or radio, a text field, a `summary`, or an element with
  one of the roles button, link, menuitem, tab, checkbox, radio, switch, option. The marker
  goes on that element, since the innermost one (an icon inside a button) is often not in the
  accessibility tree.
- A click where the exact spot matters stays simulated: sliders, canvases, video, images
  with maps, and anything not in the list above.
- Links that want a new tab keep today's handling (the extension opens the tab), and are not
  pressed.
- File inputs and `<select>` are never pressed: `file_upload` and `form_input` exist for them.

## What a real click can set off (Claude's call)

A genuine click gives the page "user activation", which scripted clicks never did. A page can
then do things it could not do before:

- **Blocked.** A button whose script opens a file picker would put a system dialog on a
  window nobody is looking at. For a moment around each real click, the page-side hook turns
  a scripted `click()` or `showPicker()` on a file input into nothing and the result says
  "the page asked for a file: use file_upload". Pop-up windows keep today's handling.
- **Tolerated and documented.** Sound, fullscreen requests, and permission, passkey or
  payment sheets the page asks for. They appear on Claude's background window, wait for a
  person as they always do, and are listed in the README as a consequence of real clicks.

## Accessibility stays switched on in Safari while Claufari uses it (Claude's call)

To read the tree without VoiceOver running, the helper has to tell Safari that an assistive
program is present (`AXManualAccessibility`). Safari then keeps accessibility information
for its pages, Colin's own tabs included, which costs a little memory and speed, as it does
for anyone using VoiceOver. The helper sets this at the first real click and clears it when
the bridge shuts down. It never sets `AXEnhancedUserInterface`, which is known to disturb
window behaviour. Whether the tree is available without the flag, and that the flag is
cleared afterwards, are two of the things the Safari run reports.

## What Safari showed (28 Nov 2026, the owner's runs)

The helper as first built focused a text field and then pressed it. In Safari 27.2 that made
Safari come to the front, which the design forbids. A diagnostic tried each way on its own,
with another app in front before each try:

| Way | Safari stayed in the background | Real focus | Real click |
|---|---|---|---|
| press a button | yes | - | yes |
| press a text field | yes | yes | yes |
| ask for accessibility focus on a text field | **no** | yes | no |
| focus, then press | **no** | yes | yes |
| focus, then set the value | **no** | yes | - |
| `form_input` by script, no helper | yes | yes | - (input is genuine) |

So the helper now has **one** operation, press. A press on a text field already gives real
focus. `form_input` enters text by script, which pages receive as genuine input; inside a frame
from another site, where script may not focus a field that has never been clicked, the field
is pressed first. The harness could not have shown this: its app can never come to the front.

## Safety notes

- Accessibility lets a program control the whole Mac. The helper is small, has no general
  operations, takes requests only from the bridge, and acts only on an element the extension
  itself marked a moment ago, inside the window the extension named.
- A page can see the marker class appear on its own element. It could copy it to another
  element of the same page; the wrong element of that page would then be pressed. A page can
  already do that to itself, and no other page or window is reachable this way.
- The site permission rules are unchanged: real clicks are still clicks, and need the same yes.

## Testing

- **Harness.** The helper is pointed at the harness instead of Safari. Checks: a click is
  trusted (`mousedown`, `mouseup`, `click`); a `<div>` with a listener; a link is followed;
  a text field gets real focus, also inside a frame from another site; `form_input` gives
  trusted `input`; the marker is gone afterwards; with the helper absent or refused the click
  is simulated and says so; a read-only site gets no click at all; the pointer position and
  the frontmost app are the same before and after.
- **Real Safari.** Claude does not send real clicks into Colin's Safari, neither now nor while
  building this; that stays his. The Safari-specific half (finding the window, a hidden
  Safari, the flag) is therefore written without being run, with detailed step-by-step output,
  and the build stops at a hand-off: nothing is called finished until his run has passed. After he grants the permission he runs one command, `node test/live.js
  --real-clicks`, which runs the same checks against Safari in Claufari's own background
  window on the local test site and prints pass or fail for each, including the two things
  that could not be measured here (Safari hidden; side effects of asking for the tree).
- The existing suites keep passing with real clicks off. With them on, the harness suite
  must pass; the real-Safari suite with them on is part of Colin's run.

## Left to the builder

Names, the socket's message format, how the helper is built and signed by
`scripts/build-app.sh`, wording of messages, and how the harness test obtains Accessibility
(it inherits it from the app that runs the tests; where it is missing, the real-click checks
are skipped with a clear line saying so).
