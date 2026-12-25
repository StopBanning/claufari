# Quick start: Claufari without the extension

24 Dec 2026. Approved the same day, built on 24 and 25 Dec. What came out differently is under
[As built](#as-built).

## Why

Setting up a new Mac meant installing all of Xcode to get a certificate. That was hard even for the
person who builds Claufari, so it is too much to ask of anyone else. The other known way out is a paid
Apple developer account.

**Success:** someone with the Claude app gets from a download to Claude reading a page in their own Safari
without Terminal, Xcode, an Apple ID or a certificate, and without asking anyone for help.

## What a new person does

1. Downloads `Claufari.mcpb` from the release page, opens it, and presses Install in Claude.
2. Asks Claude for something in Safari.
3. macOS asks whether Claude may control Safari. They press Allow.
4. Claufari shows one small window, in the corner so that it does not cover Safari's settings, and closes it by itself when both boxes are ticked:

```
+--------------------------------------------------+
|  Two boxes to tick in Safari                     |
|                                                  |
|  Open Safari, press Command-comma                |
|  [ ] Advanced > Show features for web developers |
|  [ ] Developer > Allow JavaScript from           |
|      Apple Events                                |
|  Safari then asks whether you are sure, and for  |
|  your password or Touch ID.                      |
|                                                  |
|  The second box also lets other apps you have    |
|  allowed to control Safari run code in any tab   |
|  you are signed in to. You can untick it any     |
|  time; Claufari then stops working.              |
|                                        [Not now] |
+--------------------------------------------------+
```

5. The first click or typing on each site asks: Once, Always, or Keep read-only.

The first screenshot also brings up the Mac's Screen Recording question. Nothing else needs it.

## Approaches

1. **AppleScript under today's code (chosen).** Safari's own remote control replaces the extension. Free, no
   certificate. Gives up the things listed under "What it cannot do".
2. **A signed, notarized download.** Everything works and setup is short, but it costs $99 a year. Can
   still come later; nothing here is wasted.
3. **The extension without a certificate.** Safari forgets its box every time it quits.
4. **A separate, smaller tool on AppleScript.** Two sets of behaviour to keep in step. Rejected once the
   proof below showed that today's code runs as it is.

## How it works

- **One new part, the quick engine.** It runs the extension's own `background.js`, unmodified, in Node, on a
  stand-in for the browser functions that file uses. The stand-in talks to Safari through one `osascript`
  process that stays open. The page code (`content.js`, `page-hook.js`) is also used as it is.
- **To the bridge it is one more connected copy**, like a Safari profile, with the same secret and messages.
  Server, bridge, tools and command line stay the same.
- **The extension wins.** If the extension is connected, the quick engine does not start. Installing the
  extension later is the upgrade, with nothing to undo.
- **Only its own windows.** The engine keeps a list of windows it opened and refuses any other. The address
  used for the site check comes from Safari, never from the page.
- **Asking about a site** uses the existing rules and saved answers. The question is a Mac window, which a
  page cannot press. No answer means no.
- **Stop:** the pill on Claude's page gets its Stop button through the engine. Resuming needs the person:
  a Mac window, not a command, because Claude could run a command. A page can fake a Stop, never a Resume.
- **The download holds everything:** server, bridge, engine and page code, no compiled parts. The Claude app
  brings its own Node. In Claude Code in a terminal, `get.sh` offers the quick start and needs Node only.

## What it cannot do (the extension can)

- See inside frames from other sites: card fields, some sign-in boxes.
- List every network request. It lists only those the page's own scripts make.
- Hide itself from the page. A page can see Claufari's code and interfere with it, so it could lie to Claude
  about its own content. It could do that already; it still cannot reach other tabs or skip the site question.
- Real clicks, tabs shared from the person's own windows, and a choice of Safari profile.

Each says so in plain words when asked for, and names the extension as the way to get it.

**Said openly in the README:** Claufari's site question covers what goes through Claufari. With both
permissions on, another app allowed to control Safari, or a command Claude runs in Terminal, could reach
signed-in tabs without that question.

## Proof so far (24 Dec, a Mac mini, real Safari, throwaway code)

- Page code alone: 17 of 19 checks.
- `background.js` unmodified, through the normal tools: 18 of 20. Passed: open, navigate, read, find, click,
  type, scripts, upload, batch, form with page change, back, console, second tab, and the refusal on a site
  not allowed. Failed: network list (above) and screenshot (Node has no picture canvas; `sips` replaces it).
- Most steps took 0.3 s or less.
- The Safari box stays ticked after restarting Safari and the Mac.

## Checked after approval (24 Dec)

- **Code tab:** Claude's documentation says desktop extensions also work in local Code tab sessions. Not yet
  seen by us.
- **Node inside the Claude app:** 24.23.0, new enough.
- **PDFs:** `osascript` reads them with the Mac's own reader (200 pages in 0.2 s).
- **Tabs:** AppleScript knows a tab only by its position, and closing one moves the others. So each of Claude's
  tabs gets a Safari window of its own; window ids last. If a window holds more than the one tab Claude opened,
  the engine does nothing in it and says so.

## As built

- **Where things are:** `server/quick/engine.js` (the worker), `browser.js` (the stand-in for Safari's extension
  interface), `osa.js` and `safari.js` (the long-lived `osascript`), `picture.js` and `draw.js` (screenshots, recordings), `pdf-reader.js`, `page.js`
  (what runs in the page), `panel.js` (all three windows: the site question, after a Stop, the two boxes).
- **`background.js` is not quite unmodified:** a few sentences differ in the quick start, where there is no
  toolbar button to point to, and a resume can take kept answers back.
- **The window after a Stop** also has a tick box, "Ask me about every website again". The full version has the
  list in its toolbar button; here there would be no way to take an "Always" back.
- **The bridge runs inside the Claude app's own process,** because that app's Node cannot start a second one.
- **A newer release** is only named, never installed. The bridge asks GitHub once a day; `autoUpdate: false`
  turns that off.
- **`get.sh`** asks which version to install only at a keyboard, and only where neither is there yet.
  `claufari setup` moves Claude Code from the quick start's copy to the app's.
- **Tried on a Mac that never had Claufari** (a new macOS 27.3.1 in a virtual Mac, 25 Dec 2026): macOS's question
  left open, refused and allowed later, the boxes unticked, Screen Recording refused. Not tried there: anything
  after the second box, because Safari asks for the Mac's password first. That part was tried on a Mac in daily use.
- **Nothing is asked of Safari that would be wrong later.** While a question of macOS or Safari is open, a request
  waits and is carried out even after Claufari gave up on it. So a harmless one goes first, then the window.

How it is tested: `test/quick*.test.js`, `test/bundle.test.js` and `test/get.test.js`; the whole harness with
`QUICK=1`, where `test/quick-limits.js` lists what the quick start cannot do.
