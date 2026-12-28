# Changelog

## 0.9.1 (28 Dec 2026)

- **Clearer tool descriptions.** Every setting now says what it does and what it defaults to, and tools that overlap point to each other: `navigate` or `tabs_create`, `get_page_text` or `read_page`, `upload_image` or `file_upload`. Nothing works differently. The descriptions grew from about 16,400 to 18,600 characters, and a test keeps them from growing further unnoticed.

## 0.9.0 (25 Dec 2026)

- **Quick start: Claufari from one download, without Xcode, a certificate or a Safari extension.** Open `Claufari.mcpb`, press Install in the Claude app, tick two boxes in Safari. Claude can open, read, click, type, fill in forms, upload, take screenshots and read PDFs there. It asks before acting on a site, keeps the never-list and has the Stop button. In a terminal: `get.sh` with `quick`, which needs Node 22.
- **What it leaves to the full version:** frames from other sites, the complete network list, real clicks, sharing your own tabs, Safari profiles, updating itself. Asked for one of these, it says so. The README has the table, and says what Safari's second box also allows.
- **The full version stays, and installing it is the upgrade.** Once its extension is on, it does the work. `claufari setup` offers to switch Claude Code over from the quick start's copy.
- **`get.sh` asks which one you want** when it runs at a keyboard on a Mac that has neither. `bash -s -- full` or `quick` answers beforehand.

## 0.8.17 (24 Dec 2026)

- **Big files move in seconds, not a minute.** A 48 MB `save_download` took 35 seconds or more, and a 60 MB upload about 8. Claufari searched everything received so far again for every small piece that arrived. The same download now takes about 1.5 seconds and the upload about 2.2.
- **Finding a phrase in a long PDF no longer freezes the session.** `get_page_text` with `from` re-read all the text so far for every letter: 160 pages took over 2 seconds, and 500 pages were not done after 2 minutes. Those now take about 0.1 and 0.3 seconds, and land on the same place as before.

## 0.8.16 (21 Dec 2026)

- **A click on a disabled button presses nothing, and says so.** GitHub's "Authorize" button is disabled for its first few seconds. A click on it answered only "Clicked", and WebKit runs a click made by a script even on a disabled button, so Claufari could press what a person's click cannot. Now nothing is pressed and the answer says the button is disabled. One only marked `aria-disabled` is still clicked, with a note that the page may ignore it.
- **Typing across code boxes reads every box.** On pages that split a code over boxes that move the focus on (github.com/login/device), `type` named the first box and read back the last, as if the code had gone wrong. It now says the focus moved on through the boxes and gives what each holds.

## 0.8.15 (20 Dec 2026)

- **`save_download` saves a file a page offers.** Give it the page's Download button, or a link, and the file goes to ~/Downloads (or a folder you name). Files a page makes in memory are kept as the page makes them, even when it lets go of them at once, as ElevenLabs does. Safari's own download is not used, so its "allow downloads on this site?" question, which Claude cannot see or answer, no longer leaves a download stuck at nothing. Up to 50 MB. An existing file is never written over, names from the page cannot point outside the folder, and the file is marked as downloaded from the web, so macOS asks before opening anything that runs. It needs the same permission on the site as a click.
- **Every chat hears why a click was simulated.** When a real click falls back to a simulated one, the reason is said once per chat. Before, it was said once for all chats, so a second chat got a bare "(simulated click)".

## 0.8.14 (14 Dec 2026)

- **Whole tooltips and messages on request.** After a click, hover, type or key, new text in the change report is cut at 60 characters. Add `full_text: true` and each piece comes whole (up to 2,000 characters), up to ten of them; it works in `browser_batch` steps too.
- **Change reports leave out ad and tracker noise.** Failed requests and console errors from ad and tracking services (doubleclick, prebid, Criteo, Taboola and the like) no longer crowd the lines after an action. On an ad site's own pages they still show, and the console and network tools still list everything.
- **A plain description finds the one control that fits.** "60+ tab in Passive Tree section" used to fail because not every word was in the tab's name. When exactly one visible control of the kind named carries a word of the description, it is used, and the answer says which one it took. With none, or several, nothing is clicked, as before.
- **`javascript_tool` returns the value after a loop or `if` block.** A script with `await` whose last line came after a `for` or `if` block answered `undefined`. It now gives that last value.
- **Back and forward stay right on pages that report their address twice.** Safari can report the same address twice in quick succession; the late copy could make `forward` land on the wrong page.
- **Plainer words when a real click fell back.** "helper-timeout" now reads: the real-click helper was slow to answer, so the page got a simulated click instead.
- **Fixes from a full bug sweep:**
  - An action is not sent a second time when the bridge goes away in the middle of it.
  - Fields and `javascript_tool` values are hidden for whole secret words in their names (password, token), not for any name that merely contains those letters.
  - Text from the page inside an error message is marked as page content, like every other page text.
  - Full-page screenshots wait for pictures a lazy loader fills in late.
  - Drags hold on HTML drag-and-drop targets too, and a drag that starts inside a frame moves through it.
  - A PDF over 30 MB is refused before it is downloaded; `from` in a PDF lands right after letters that lower-case to two.
  - `wait` with a duration of 0 waits no time.
  - Offline, the update check waits half an hour before trying again, and the updater does not start twice for the release it just installed. After an update, the "reopen Safari" note goes by Safari's own checks only.
  - Command-line text arguments stay text; a Gemini settings file with comments still counts as set up; the installer stops only the bridge.
  - The README's uninstall steps remove everything install and setup add.

## 0.8.13 (10 Dec 2026)

- **Uploads up to 200 MB.** `file_upload` used to stop at 20 MB, because a whole file travelled as one message; a 23.9 MB TikTok reel had to be shrunk first. Files now go to Safari 6 MB at a time. A 60 MB file takes about 8 seconds.
- **`type` says when a rich editor lost a letter.** TikTok's caption box (Draft.js) can drop a letter a moment after it showed, and `type` used to report every key as typed. Now it reads the editor back once it is still and, if the text is not all there, says what the editor reads.
- **`form_input` sets drawn radio buttons.** Elements with role "radio" (YouTube Studio's "not made for kids") got "not a form control". They now get a whole press, like drawn checkboxes.
- **"Post button" picks the button named "Post".** A target in words that fitted both "Post" and "Share Post" was a tie and nothing was clicked. The element named exactly those words now wins.
- **Skill notes:** a real click counts as a user gesture (audio, full screen, pop-ups) and a simulated one does not; uploads and hidden file inputs; `cmd+Right` in wrapped text; what Claufari draws on a tab while recording.

## 0.8.12 (9 Dec 2026)

- **`get_page_text` reads PDFs.** A PDF opened in Safari, or one a page shows in an embed or frame (blob: links included), used to come back as "(no readable text)". Now the extension fetches the file inside the page, so your sign-in comes along, and a small tool in the app reads every page's text with Apple's PDFKit, on your Mac. The answer is numbered by page and can be cut and continued like any other page. Scanned PDFs, which have no text, say so. The limit is 30 MB.
- **Claufari is also a Claude Code plugin.** `/plugin marketplace add StopBanning/claufari`, then `/plugin install claufari@claufari`, adds two skills: one that teaches Claude to use Claufari well (rich editors, drawn checkboxes, PDFs in a page, what to do when a call fails), and one that walks a new Mac through installing and fixing it. The plugin has no tools of its own; the Safari tools still come from the app.

## 0.8.11 (8 Dec 2026)

- **Real clicks on buttons move the focus as a mouse does.** With real clicks on, Save on a Reddit post being edited did nothing: Safari's Accessibility press left the focus in the editor, and Reddit takes in an edit only when the editor loses focus. Now, once the genuine mousedown has been through the page, the field being edited loses the focus, as it would under a mouse. The other way round, a press on an editor's toolbar button (one that cancels mousedown to keep the text selected) no longer takes the focus out of the editor.

## 0.8.10 (7 Dec 2026)

- **`form_input` ticks drawn checkboxes such as Google Forms'.** These are not real checkboxes but boxes the page draws, and they change only on a whole press. `form_input` sent a bare click, the box stayed empty, and the answer still read: Set checkbox ... to "unchecked". It now presses the box as a click does and reads it back; a box that does not change is an error, never reported as set. It also takes "true" and "false" as text.

## 0.8.9 (7 Dec 2026)

- **Pages that pass through a sign-in page on the never-list open.** Signed in to Google, a Google Form goes by accounts.google.com for a moment and comes straight back, and Claufari sent the tab back to its start page at that moment, so the form could not be opened. A tab now gets 4 seconds to move on from a never-listed page by itself; nothing of Claude's runs there meanwhile, and every tool still refuses such a page. A page that stops on one is sent back, and `navigate` and `tabs_create` now say so as an error naming the site. Before, the note was lost when Safari gave the tab a new id, and the answer read only "Now at ... start.html", as if the page had opened.

## 0.8.8 (7 Dec 2026)

- **`form_input` replaces the text in editors like TikTok's caption box instead of adding to it.** Draft.js keeps its own copy of where the caret is and learns that the text was selected only a moment later, so a caption put into a box that already held the video's file name went in front of it, and clearing the box emptied what it showed but not the editor's own text (TikTok still counted 146 characters). `form_input` now waits until the page has seen the selection before putting the text in.
- **`javascript_tool` stops a script that is still running after 40 s.** It used to answer "did not finish within 40 s" and leave the script running in the page: one that never ended kept growing a tab until it held 35.8 GB and froze a 16 GB Mac. Now Claufari checks whether the script is still running and, if it is, reloads the tab to stop it and says so. A loop with no pause holds the page so that Safari cannot reload it: the answer says that, and to close the tab.

## 0.8.7 (7 Dec 2026)

- **Tool descriptions are a third shorter.** What Claude reads about Claufari's tools in every session went from about 21,700 characters to 14,700: the same tools and arguments, with repeats and notes the tools' own answers already give taken out.
- **`file_upload` names the file even when the page clears its input at once.** X takes the file and empties its file input in the same moment, so the answer read "Attached to file-input <input>: ." with no file named, though the file had been given.
- **`claufari setup` no longer loads the Safari tools twice.** The Claude desktop app passes its extensions to its Code chats too, so with Claude Code registered as well, every Code chat there got two sets of tools. Setup now offers the app extension only when Claude Code does not have Claufari, and says so when both are switched on.

## 0.8.6 (2 Dec 2026)

- **New tool: `emulate_media` shows a tab in dark or light mode, or as it prints, without changing the Mac.** Claude can check how a site looks in the other mode or what its print styles do. It rewrites the page's style rules for dark mode and printing, including ones nested in other rules and stylesheets from other sites (fetched by the extension when the page may not read them), and the page's own `matchMedia` checks and their change listeners see the same. Form controls follow on pages that support both modes. It stays on in that tab across page loads until set back with `colorScheme: "system"` and `media: "screen"`. Print view is the print styles, not the printed page breaks.

## 0.8.5 (2 Dec 2026)

- **Claufari updates itself.** Once a day, while Claude uses Safari, the bridge looks for a newer release. When there is one, it waits until Claude has been quiet in Safari for 30 minutes, then builds and installs it; the pill at the bottom of Claude's tab says "Claufari updated to x.y.z" for a few seconds, and the next tool result says so too. A build that fails or hangs (10-minute limit) leaves the installed copy as it was and is tried again the next day; `claufari doctor` shows when it last checked and any failure. It never pops up a dialog: without Apple's command line tools it does nothing and says so, and a copy signed ad hoc (no Apple ID certificate) is left to `claufari update` by hand. A release whose code says another version is not installed. A folder someone is working in is never touched, and `"autoUpdate": false` in `config.json` turns it off. The installer asks to answer macOS's keychain question with Always Allow when it signs with a certificate, so later updates can sign by themselves.
- **The installer swaps the new app in only after it passes its check.** It used to delete the installed app before copying and checking the new one, so a failed copy or signature check left no app at all.
- **The one-line install installs the newest release.** It cloned, and on a second run pulled, the tip of `main`; it now checks out the newest release tag, and no longer downloads a shallow copy.
- **`claufari update` takes turns with the automatic update**, and a successful update by hand clears an earlier automatic failure from `claufari doctor`.
- **`claufari update` installs the newest release, not the newest commit.** It used to pull the tip of `main`, so between releases it could install work that had been merged but not yet released or reviewed. It now moves to the newest release tag, and leaves alone a folder with commits of its own. A download made with the one-line installer's old shallow clone is deepened first.

## 0.8.4 (1 Dec 2026)

- **The early start for pages loaded during an action no longer goes missing.** Switching it off five seconds after an action could overlap with the next action switching it on, and leave it marked on with nothing registered, so new pages lost it until the next quiet spell. The two now run one after the other, and `safari_status` with `trace` records each.
- **An option wrapping a link is listed once in what changed.** MDN's search suggestions are options that each hold a link of the same name, so every suggestion showed twice under "New:" and once more as new text. The inner one is listed, as `find` already does.
- **What changed after an action includes what appears inside web components.** The report watched the page but not its shadow roots, so on MDN typing in the search box brought suggestions and no mention of them. Shadow roots already on the page when the action starts are now watched too, and dialogs, menus and announcements inside them are noticed (one a component creates during the action is seen only for dialogs and announcements).
- **Suggestions rebuilt at each key are reported after typing.** A search box that redraws its list of suggestions on every key press (most do) got no mention in what changed: the list typed into being with the first key and drawn again with the next was taken for text that was there all along. Text that appeared during the action now counts as new.
- **`get_page_text` includes text kept in web components' shadow roots, where it stands.** On MDN every code example, and the syntax lines, sit in shadow roots, which the page's own text skips: "Array.prototype.flat()" read as headings and prose with no code at all. An element whose text lives only in its shadow root now has that text put back after the words just before it, line breaks kept (styles, hidden parts and a code editor's column of line numbers left out, while a program's output of 1, 2, 3 stays). Components whose text comes only through other components' slots are not read yet.
- **A one-word kind of control means that kind.** On Lexical's playground, `target: "editor"` was refused as a tie between five buttons named "Clear editor contents", "Export editor state"…, and the editing area was not among them. A query that is only "editor", "textbox", "checkbox" and the like now ranks elements of that kind first, however long their names (an editor's name is all its text), and "editor" puts a rich editing area before a plain field. A control named exactly that word (a "Menu" button) still comes first.
- **Names taken from `aria-labelledby` read as a screen reader reads them.** Amazon's colour swatches were named with a block of CSS ("/* Temporary CSS overrides for savings… */"), because the element that names them holds a `<style>`. Such names now leave out style, script and hidden parts, and take in pictures' alt text and descendants' own labels, with spaces between blocks: the swatch is "Agave Green $36.99 In Stock".
- **`find` puts elements parked off the page after everything on it.** On Amazon, "color options" listed nine keyboard-shortcut links first ("Cart, shift, option, c"), which sit 9,800 px off the left edge. An item merely scrolled aside in a carousel or table is not counted as parked.
- **Words in inline-block pieces are no longer run together** in what changed after an action ("Buy it againView All").

## 0.8.3 (1 Dec 2026)

- **"first" and "last" count through a series, whatever the length of its numbers.** On Hacker News, `target: "first comments link"` would have clicked the lone "comments" in the top menu, not the first story's "324 comments": an ordinal counted only among names of exactly the same length, so "9 comments" and "324 comments" were not counted together. Names that differ only in their numbers are now one series, and the biggest series is counted through.
- **Each chat's `claufari` commands get their own Safari window.** Without `--session`, every caller shared one window named "default", so one chat saw another's tabs ("Your tabs: 4296 (Reddit…)") and `claufari done` could close them. A Claude Code chat is now told apart by its session id, anything else by the program that runs its shell (a plain Terminal or iTerm tab gets its own; panes of tmux or VS Code's terminal share one). `--session NAME` still picks a window by name, and the new `CLAUFARI_SESSION=NAME` does the same. `claufari done` now closes only the window of the chat or terminal it runs in.
- **`get_page_text` can read a long page from the middle.** `from` starts at the first place a phrase appears (a heading, say), ignoring case and spacing; `ref_id` reads only one part of the page; and a cut answer now says where it stopped ("at character 2,447 of 3,675: continue with offset 2447"), which `offset` takes (with the same `ref_id`, when one was given). If the page changes between reads, the numbers move with it. Reaching a table halfway down Wikipedia's "List of tallest buildings" meant raising `max_chars` and reading everything above it again.
- **A control wrapped in clickable boxes is listed once, and naming it is no longer a tie.** Google wraps one field in up to three boxes made clickable by its scripts, each carrying the field's name: `read_page` listed "Where to?" four times, and `target: "Done button"` or `"Search button"` was refused as a tie between the box and the button. A clickable box with no words of its own around a control (one that is not disabled) is now left out, and when a wrapper and the control inside it share a name (a calendar cell and its day button), the inner one is the match.
- **Empty elements a script listens on are not listed as clickable.** Google puts an empty, zero-width ripple-effect span in every button, and each showed as a nameless "clickable" in `read_page` and among `find`'s closest matches.
- **A word fits a class name only whole.** `find "tallest buildings table"` on Wikipedia listed three column headers, because their class "unsortable" contains "table". Class names are split at hyphens, underscores and camelCase ("searchButton" is "search button").
- **`get_page_text` includes what a long text box holds.** On GitHub a file's code is read through a text box, its drawn lines hidden from reading, so the page text held only the line numbers. Text boxes of 200 characters or more that show the page's own text (read-only, or unchanged since the page loaded) now follow the page text, labelled; what a person typed into one, a draft say, stays out.
- (Found by a session exploring Wikipedia, Google Flights, GitHub, YouTube and Google Maps with Claufari.)

## 0.8.2 (30 Nov 2026)

- **`get_page_text` leaves out text parked off the page.** Amazon's pages ended with a run of invisible labels ("Test: amzn-nv-flyout-healthy-choiceTest: nav-rufus-disc-txt…"), kept 9999 px off the left edge. Text in an element placed (absolute or fixed) off the page's left or top edge is now skipped; when the same words also show on the page, the copy nearest the parked element is the one taken out. Screen-reader text clipped in place stays, because it often carries the meaning: Amazon's full price "$998.00" is only there.
- **What changed after an action leaves out text a person cannot see.** After a filter click on Amazon, the "New text" line quoted its invisible test labels ("Test: amzn-nv-flyout-healthy-choice"): text parked off the page edge, or clipped or shrunk to a pixel, as sites do for screen readers. Such text is now skipped, and a quote no longer runs a hidden label into the visible text beside it. What the page announces to screen readers is still reported. (Field notes from a session shopping Amazon's Cyber Monday deals.)

## 0.8.1 (30 Nov 2026)

- **`form_input` into a rich editor says when a long text went in whole:** "It shows all 214 characters given, exactly (spacing aside)". The read-back is cut at 120 characters, so a reader had to read the field again to be sure (Reddit's reply box); when the editor shows something else, it says so.
- **`claufari --value <tool> ...` prints only the page content a tool returned,** without the wrapper or notes, for a shell variable (other tools print their text as usual). The text is then plain data in your script: it no longer carries the marker that tells a model it came from a web page. The value used to move down a line when a note came first.
- **Real clicks can be kept off for one project:** a `.claufari.json` with `{"realClicks": false}` in the folder a session works in, or any folder above it. `CIS_NO_REAL_CLICKS=1` still works for one command.
- **Claufari's instructions say when to pick it:** sites that need the person's own sign-in, anything that must happen in Safari, and clicking or typing there, which screen-reading tools cannot do. A session reached for a read-only screen tool instead.
- **A hung Safari is named, not waited on.** (Needs the 0.8.1 extension: Safari loads it after a restart; until then a timeout says an older extension is still running.) Twice on 30 Nov the connection to Safari stayed up while every tab request hung until Safari was quit and reopened, and `claufari doctor` said only "cannot reach the extension". Now a call that times out asks the extension whether Safari still answers its tab and window requests, and the error says which it is: Safari has hung (quit and reopen it; retrying will not help), the page or action was only slow (it may still finish: read before repeating), or the extension did not answer at all. `safari_status` checks first and answers in seconds, and doctor names the cause.
- **A target or `find` can name the container around an element:** "Reply button under bob_r's comment". On Reddit every Reply is named just "Reply" and the commenter's name is on the comment around it, so such a target matched nothing. Words that fit the nearest named container (a comment, list item, row, region or dialog) now count a little, and "under", "inside", "within" or "below" may go unmatched only when some word fits the container. A word must also fit the element itself, not only its role: "Side drawer button" does not pick a button by its drawer alone. An action still needs every word to fit, and "insert row below" still needs "below" when nothing around the button is named "row". (Field notes from a session replying on Reddit.)

## 0.8.0 (29 Nov 2026)

- **A `claufari` command session keeps its Safari window for 30 minutes after its last command** (was 10), and when the window is gone the "no tabs yet" message says why.
- **The note that a script ran in the isolated world is said in full once per site in a tab;** after that, "(isolated world, as before)". Reading back several fields repeated the three-line note each time.
- **An open dialog wins a tie when naming an element in words.** "Post button" with a Post button on the page and another in the open "New thread" dialog used to be refused as a tie; the one in the open dialog is now clicked.
- **`form_input` into rich editors keeps blank lines and reads back what the editor shows.** On Threads, "a\n\nb" lost its gap: each blank line is now one more Return (an empty paragraph). And Threads' editor draws a moment later, so the result said the field was set to "" while it held the text, which invites a retry that puts the text in twice; the read-back now waits for the editor, and if it still shows nothing says to read the field before trying again.
- **`find` lists the best partial matches when nothing fits every word,** ranked by how many words fit, where it used to give up past a few missing words ("davida404 comment and its replies, Reply button" found nothing). Curly and straight quotes match each other ("What's new" finds Threads' "What’s new?"), a plural finds the singular ("replies" finds Reply), joining words such as "and" and "its" are not required (direction words such as "next" or "below" still are), and "time" or "date" finds a link that shows a time stamp, as each post on X and Threads has. Actions named in words still act only on a full match.
- **`wait_for` counts a toast that came and went.** X's "Your post was sent" shows for a moment; when it was gone before `wait_for` looked, the wait timed out though the post was live. The page's announcements (alerts, status lines, live regions) since the last action now count, and a wait that times out lists what the page announced meanwhile.
- **A click on a button in a dialog that stays open says "The dialog … is still open."** After X's "Post all" the report named only where the focus went, which left it unclear whether the post had gone out.
- **A simulated click says why the helper could not press the element,** where the page can tell: outside the visible part, covered by another element, in a pop-up list or a dialog the page draws.
- **"Safari gave this tab a new id" is said in full once per session;** after that, one short line. The old ids keep working.
- **`form_input` over text already in a rich editor reports the new text.** In Threads' Edit post box the result echoed the old post, because the editor draws the edit a moment later; a reader could trust it and put the text in again. The read-back now waits (up to 0.6 s) for the new text, and if the editor still shows the old text it says so instead of quoting it.
- **Drags reach games and canvas apps that read the mouse once per frame.** A drag sent all its mouse events in one instant, so a physics game (Matter.js, as in WebGames' block stack) never saw the button held and nothing moved; Claude in Chrome passed that task and Claufari did not. A drag that is not HTML drag and drop now moves one drawn frame per step, as a hand does (about a tenth of a second for a whole drag at 60 frames a second in a visible window; up to about 2.5 s in a hidden one, which Safari slows).
- **A drag can hold at the end before letting go:** `left_click_drag` with `hold` (seconds, up to 10) keeps the button pressed on the spot, for pages that must see an item held, such as WebGames' block stack, where a block has to stay above a line. In the benchmark against the other Safari tools, every tool that passed that game did it with a page script. Checked on the live page: block stack passes with Claufari's own drag and `hold`.
- **A click can press and hold:** `left_click` or `right_click` with `hold` (seconds, up to 10) keeps the button down before releasing, for "hold the button for 1 second" and press-and-hold menus. A held click is always simulated (the helper's real click cannot be held). Every Safari tool needed a page script for WebGames' button hold.

## 0.7.0 (29 Nov 2026)

- **Whole-page and element screenshots.** `computer` with `action: "screenshot"` and
  `full_page: true` scrolls through the page a screen at a time and stitches one picture, up to
  16,000 px tall; with `ref` or `target` it pictures just that element, sharp, even when it is
  taller than the window. Fixed headers appear once, sticky bars stay in their place, pictures
  that load as they scroll into view are waited for, and the page is scrolled back and left as
  it was. All the waiting is done by the extension, not the page, so it works while Claude's
  window is in the background, where Safari holds back a page's timers. The full-size picture is saved as a file (a private
  temporary folder, or the folder in `path`) and Claude gets a preview that fits.
- **Hover shows what CSS `:hover` shows.** A caption, menu or tooltip that a page reveals with a
  CSS `:hover` rule stayed hidden when Claude hovered, because a script cannot put Safari into its
  hover state (the benchmark's one Claufari miss). Hover now copies the page's `:hover` rules onto
  the hovered element and its parents, including rules inside media queries, and takes them off
  when the hover moves on. Rules written nested (`.btn { &:hover {...} }`) and rules inside
  `@container` work too. Stylesheets served from another site cannot be read, and the result
  says how many were skipped. When you stop sharing a tab, the hover look goes with Claufari.
- **Naming elements in words works more often, found by a benchmark against Claude in Chrome**
  ([results](docs/benchmark/results-2026-11-29.md)): a name that only starts another's no longer
  ties with it ("flat()" and "flatMap()"), class names count a little (a date picker's month
  dropdown), words for how a control looks ("filter chip") are optional, and when nothing fits
  the closest elements are listed by ref. `file_upload` takes a target in words, and an option
  a tool does not have is reported instead of silently ignored.
- **A stalled connection heals itself.** On 2026-11-28 the connection between Safari and the
  bridge stalled yet looked open for four hours, and every call timed out until the bridge
  happened to restart. The extension now pings the bridge every 20 seconds and connects afresh
  when nothing comes back for a minute; the bridge drops a copy that has gone silent, and a call
  that finds one silent waits a few seconds for it to come back instead of a minute, then says
  plainly what is wrong.
- **Typing into editors like X's and Threads' post boxes.** Text came out twice there, and Safari
  changed "iphone" to "iPhone": Claufari did not send the `textInput` event a browser sends
  before typed text, and Draft.js (X's post box) broke on the browser's own insertion. Claufari
  now types the way a keyboard does, with spelling correction off on the field while it types.
  `form_input` into a rich editor keeps paragraphs and line breaks (Reddit's editor got a whole
  post as one paragraph).
- **What the page's requests returned.** `read_network_requests` with `bodies: true` shows what
  the page's own scripts sent and got back (fetch and XMLHttpRequest), up to 4,000 characters
  each. Passwords, tokens, authorization headers, card numbers and security codes, signed and
  webhook links and the like are hidden in the page the moment anything is kept. Only from
  frames on sites you allowed, and only in Claude's tabs: never a never-list site's frame, and
  a frame from another site than the page's own (a hosted card form, say) only if you allowed
  that site by name, even with "Allow everything" on. Useful when Claude helps debug a site.
  A page Claude opens is recorded from its first request, so the data it loads is there too,
  and so is a reply the page never read, such as an error it only checked the status of. The
  page gets exactly what it asked for: bodies are recorded as the page reads them, and a
  stream is never copied, so a page can stop one at once (a slow reply it starts reading late
  can take up to a second and a half).
- **A shared tab is handed back** when you stop sharing it or press "Close everything Claude
  has open": its dialogs are no longer answered for it, and the request recorder and the layer
  that keeps pages running leave it. Before, it kept answering its own `confirm()` dialogs
  "Cancel", and kept that layer, until it reloaded.
- **Each action says what changed on the page.** After a click, a key press, typing or
  `form_input`, a few lines name what the page did: a dialog that opened (with its controls
  and references Claude can use at once) or closed, what the page announced, where the focus
  went, a menu that opened, an expanded control, new controls (with references), new or
  changed text, a control that is gone, or a field marked invalid. Claude no longer has to
  read the page again just to find out. No lines does not mean nothing happened: field values,
  shadow roots and frames are not watched, so Claufari never claims that nothing changed.
  Only changed nodes are examined; Claufari's own marks, text typed into the focused field and
  redraws of unchanged text are not news. A review before merging found six faults in the
  first version, all fixed with checks. See
  [docs/design/change-notes.md](docs/design/change-notes.md).
- **Typing works in the popular web editors.** A typing pass over seven of them in real
  Safari (type, Enter, more text, Backspace, undo) found three faults, now fixed; all seven
  pass: CodeMirror, ProseMirror, TipTap, Quill, Lexical, Slate and Monaco.
  - Keys arrive one turn of the page apart, as a person's do. Lexical kept only the first of
    several letters typed in one burst, and Slate crashed.
  - What a page does with an edit stands. Claufari wrote a letter into the page itself when
    the editor had not shown it yet, behind the back of editors that draw a moment later
    (Slate), and forced letters into fields that refused them. A key press the page cancels
    counts as handled, as in a browser: ProseMirror and TipTap got the first letter twice
    when typing over a selection ("CClaufari").
  - A click on a text field by reference gives it the focus even when the page cancels the
    mousedown. Monaco does that over its hidden text box, and typing went to the field
    before, or nowhere.
- Typed text was already genuine input to pages (the browser's own insert command), as
  measured in the test rig; only the key presses around it are simulated.

## 0.6.0 (28 Nov 2026)

- **Security: Claude's tools work only in websites.** Claude's own start page is a page of
  the extension. A script Claude ran there could load the toolbar button's page into the
  same tab and, from there, switch on "Allow everything" without you (shown in the test rig;
  the first step also in real Safari). Anything that could steer Claude, such as text on a
  page it read, could have used this to get past your per-site permission clicks. Now
  Claude's tools refuse every tab that is not on a website, and the extension ignores
  settings messages from a tab Claude can act in. Releases 0.4.0, 0.4.1 and 0.5.0 have this
  hole.
- **Actions answer sooner when Safari holds the extension back.** Safari can hold back the
  timers of the extension's background page: a 25 ms wait was measured taking 125 to 225 ms,
  and in real Safari two hovers took 231 and 283 ms where the others took about 85. Every
  action waits a little to see whether the page reacts, in short steps, and each step
  stretched. Those steps now end on an answer from the local bridge, which keeps time. In the
  test rig scroll and hover went from 127 to 135 ms to 64 to 91 ms.
- **Choose the Safari profile.** Name each profile and tick "Claude starts here" from its
  toolbar button. Claude gets the tools Claude in Chrome has for picking a browser:
  `list_connected_browsers`, `select_browser`, and `switch_browser`, which asks you to click
  "Use this profile" in the profile you want. Without a tick, new sessions start in "Profile
  1". A Claude session's own server remembers its profile, so a bridge restart no longer
  moves it (the `claufari` command starts a new server for each command, so for it only the
  bridge remembers).
- **The popup's switches answer only a real click.** In WebKit a script's click on a
  checkbox fires a "change" event marked as trusted (measured), and "Allow everything"
  listened for that. Web pages cannot run script in the popup; Claude could, through the
  hole above, until this release. The switch now answers the click itself.
- **Two Safari profiles no longer fight.** Safari runs a separate copy of the extension in
  each profile where it is turned on. Two copies used to push each other off the bridge
  about once a second (13 times in 10 seconds in the test rig), failing actions and sending
  them into the wrong profile. Now each copy keeps its own connection and each Claude session
  stays in one profile; if that profile's copy goes away, the session is told so before it
  continues in another. A session that was working while you updated from 0.5 follows its
  profile without being told it moved. Stop and "Close everything Claude has open" apply to
  every profile.
  See [docs/design/safari-profiles.md](docs/design/safari-profiles.md).
- **The bridge notices an extension that left without closing the connection** (its
  process quit). It used to keep sending it requests, each waiting 60 seconds.
- Stop now survives an extension reload: a copy that reconnects learns it was stopped, as
  long as the bridge kept running.

## 0.5.0 (28 Nov 2026)

- **Install in one line.** `curl -fsSL .../scripts/get.sh | bash` checks for Node and Apple's
  command line tools first, downloads the source, builds, installs and starts setup.
- **`claufari update`** gets the newest version and installs it. A source folder someone is
  working in is left alone.
- **Setup walks through an unsigned build.** Without an Apple certificate Safari hides the
  extension until unsigned extensions are allowed; setup used to point at a tick box that
  was not there. It now gives the three steps and says what a restart of Safari needs.
- The `claufari` command is always installed (it used to be skipped when `~/.local/bin` did
  not exist), and the installer says how to put it on the path.
- **In the Claude desktop app.** `Claufari.mcpb`, inside the installed app, is an extension
  for the Claude app that starts the same local server; setup offers it. Nothing new runs and
  nothing goes through a server outside the Mac.
- **Other AI tools.** Setup offers to register Claufari with Codex, Gemini CLI, Antigravity
  and Cursor when they are on the Mac, each only after a yes.
- **Naming things in words works on more pages** (found by trying public practice sites):
  "first checkbox" and "last Delete button" pick among elements that fit equally; "text
  area", "drop down" and "check box" are understood; `form_input` prefers a form control
  over a heading with the same words; a checkbox without a label is known by the words
  beside it; `find` shows the closest things when nothing fits every word (actions never
  settle for those).
- **`left_click_drag` can name its ends** by ref or in words (`start_ref`, `start_target`,
  `ref`, `target`), not only by coordinates.
- **`get_page_text` reads frames from the same site**, so pages built from frames no longer
  come back empty.
- A cancelled request to another site (an analytics ping) is no longer reported as a failure
  after every action. An empty string returned by a script is shown as one.
- Fix: the README and `claufari doctor` named the wrong place for Safari's unsigned switch.
  In Safari 27 it is Settings > Developer.

## 0.4.1 (28 Nov 2026)

- **`claufari setup`**: first-time setup as a few questions asked once, with the right
  settings page opened for each. "Allow everything" remains a real click in the toolbar
  button; setup guides to it and checks it, but cannot flip it.
- The README opens with a picture of Claude at work, made by the test harness from a demo
  page of our own.

## 0.4.0 (28 Nov 2026)

- **Real clicks (optional).** A helper app presses elements through macOS Accessibility, so
  pages receive genuine clicks and text fields get real focus. Off until switched on with
  `claufari real-clicks on`. Checked in Safari 27.2: the pointer does not move and Safari
  stays in the background.
- **The approval question is a floating panel** of the Claufari app, on the display in use
  and above other apps. The Safari window remains as a fallback.
- **A visible pointer** shows where Claude just clicked or hovered, in six styles to pick
  from in the toolbar button (Orb by default).
- **Speed.** Actions can name their element in words (`target`), `read_page` can list only
  what is on screen (`scope: "viewport"`), hover and scroll answer faster.
- **Actions wait for the page** to settle and report console errors and failed requests they
  caused. New tool `wait_for`.
- **`claufari` command** for sessions that were already open, with `claufari done` and
  `claufari doctor`.
- **Cleanup.** Abandoned sessions are released and their windows closed; sessions survive an
  extension reload; "Close everything Claude has open" in the toolbar button.
- Fixes: a call lost right after the extension reconnected to the bridge; two bridges
  starting at once leaving one that could not be reached; a tab's earlier ids lost across an
  extension reload; the installer leaving an old bridge running after an update.

## 0.3.0 (27 Nov 2026)

- **Site permissions.** Claude reads any site but acts only where the person allowed it by a
  real click; never-list; page text labelled as untrusted.
- Renamed to Claufari; new icon.

## 0.2.0 (27 Nov 2026)

- Frames embedded from other sites: read, find, click, type and fill forms inside them.

## 0.1.0 (27 Nov 2026)

- First version: Safari web extension, local bridge and MCP server with the tools of Claude
  in Chrome; own window per session; Stop button; hidden pages kept alive.
