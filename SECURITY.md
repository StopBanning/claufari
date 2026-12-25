# Security

Claufari lets an AI model act in your real, signed-in Safari. This page says what stands
between a web page (or a confused model) and your accounts, and what does not. It describes the
full version, with the Safari extension. The quick start works differently in a few places:
[the quick start](#the-quick-start).

## What is protected

- **Other tabs.** A Claude session sees only the tabs in its own window and tabs you
  explicitly shared from the toolbar button. Sessions cannot see each other's tabs.
- **Safari profiles.** Safari runs a separate copy of the extension in each profile where
  you turn it on, and each copy sees only its own profile's windows. A Claude session works
  in one profile until Claude moves it or that profile's copy goes away; then the session is
  told so before it continues in another profile, which has other sign-ins. Stop and "Close
  everything Claude has open" apply to every profile. Claude can move a session to another
  profile where Claufari is on, or ask you to pick one; it cannot name profiles or choose
  where new sessions start, which only a real click in the toolbar button does. Sites you
  allow, "Allow everything" and
  never-list additions made from the toolbar belong to the profile where you made them; the
  built-in never-list and the sites in the settings file apply in every profile.
- **Acting on a site.** Clicking, typing, key presses, dragging, form filling, uploads and
  `javascript_tool` work only on sites you allowed. The question is asked in a panel of the
  Claufari app (or, as a fallback, a window of the extension). Its buttons answer only to a
  real click. No MCP tool can read, add or remove a permission.
- **Only websites.** Claude's tools read, click and run scripts only in websites. Its own
  start page and every other page of the extension refuse them, and a tab Claude can act in
  is never taken for the toolbar button or the approval window, whatever it shows. In 0.4.0
  to 0.5.0 a script Claude ran on its start page could load the toolbar button's page into
  that tab and switch on "Allow everything" without you; update if you run one of those.
- **Sites that should never be opened.** A never-list (banks, payment providers, password
  managers, Apple, Google and Microsoft account pages) is enforced when navigating, when
  opening tabs, and when a page redirects. Nothing overrides it but removing the entry.
- **The bridge.** The extension and the local bridge prove to each other that they hold a
  secret created on your Mac (`config.json`, readable only by you) before anything is
  accepted. The bridge listens on 127.0.0.1 only and refuses WebSocket connections that do
  not come from a Safari extension. Its one plain web answer is an empty, timed reply that
  ends the extension's short waits, given only to a request carrying a key made from the
  secret; anything else gets an empty 404. Nothing is sent to any server of this project;
  there is none.
- **Stored permissions.** They carry a keyed hash made with the bridge secret, so a script
  that manages to write into the extension's storage cannot forge a grant.
- **Secrets on the page.** Password and card fields never show their values in page reads,
  and values that look like credentials are hidden in `javascript_tool` results.
- **What the page's requests returned.** `read_network_requests` with `bodies` shows what the
  page's own scripts sent and got back, only in Claude's tabs, and only from frames on sites
  you allowed (a site's data feeds can hold more than the page shows). Which site a frame is
  on comes from Safari, not from the page. A frame from a never-list site (a payment or
  sign-in form inside a shop's page, say) is never shown, and a frame from another site than
  the page's own is shown only if you allowed that site by name: "Allow everything" is not
  enough for it.
  Passwords, PINs, one-time codes, tokens, session ids, cookies, authorization headers,
  signed links, private keys, keys with a well-known shape and card numbers are hidden the
  moment anything is kept, and each body is cut at 4,000 characters; what is kept is out of
  the page's reach, and only those cleaned copies ever leave it. Request headers are not
  recorded, and replies that stream without end are listed but never read. So that a page's
  first requests are seen, the recorder starts with every page that loads in the few seconds
  while Claude is opening one, before the extension can tell whose tab it is in, except on
  sites on the never-list, which it leaves out entirely when Safari accepts the list of sites
  to leave out (Safari 27.2 does; `safari_status` shows it in its trace as `early-registered`
  with the number left out). A Safari that does not gets the recorder there too, for those few
  seconds; what it keeps is never read, as for any tab that is not Claude's. In a tab that is
  not Claude's it is never read, and within 2.5 seconds it stops and drops what it kept (the
  console log works the same way).
- **Tabs you share.** When you stop sharing a tab, or press "Close everything Claude has open",
  the hook Claufari put into the page leaves it: dialog answers, the request recorder and what
  it kept, and the layer that keeps pages running. Claufari's page reader stays until the page
  reloads; it changes nothing on the page and acts only when the extension asks, which it does
  only for Claude's tabs. Sharing the tab again starts the hook afresh.
- **Dialogs.** `confirm()` and `prompt()` are answered Cancel unless Claude explicitly asked
  for OK beforehand, and each is reported.
- **The real-click helper** (optional). It holds macOS Accessibility, which is a broad
  permission, so it is deliberately narrow: one operation (press), only on an element the
  extension has just marked with a random class, only inside Safari's
  windows, only for the bridge after a mutual proof of the secret. It has no operation that
  takes screen coordinates, a key, a script or another app.

## What is not protected

- **A page lying to the model.** Text from pages is labelled as untrusted, but a model can
  still be misled by what it reads. Site permissions limit what a misled model can do; they
  do not stop it from being misled.
- **Opening addresses.** `navigate` is not gated (apart from the never-list). An injected
  instruction can make Claude open a link, including one that does something by being
  opened, or carry text it read into another site's address.
- **Sites you allowed.** There Claude can do whatever you could. Use a client that asks
  before sensitive actions.
- **An agent with a shell.** A model that can run shell commands on your Mac can edit
  Claufari's settings file (`allowedSites`, `realClicks`) or read the bridge secret. Claufari
  cannot defend against the account it runs under; that is your MCP client's job.
- **Screenshots and page reads** can contain anything visible on a page Claude opens, and
  go to the model provider your client uses. Whole-page and element screenshots are also saved as files on
  your Mac, in a private temporary folder (`$TMPDIR/claufari`, readable only by you) or in a
  folder Claude names, and stay there until macOS clears the temporary folder or you delete
  them. Screenshots of a tab you share are saved the same way.
- **After a real click**, a page has a genuine user gesture and may do what that allows:
  play sound, ask for a permission, a passkey or a payment sheet. Those wait for you. A file
  picker opened by script is stopped.

## The quick start

The quick start has no Safari extension. A program on your Mac steers Safari through macOS's own
way for apps to control each other, which needs two permissions from you: macOS's "control
Safari", and Safari's "Allow JavaScript from Apple Events". Safari asks for your password or
Touch ID before it turns that one on.

**The same as above:** the question before acting on a site, the never-list, Stop, hidden
passwords and secrets, labelled page text, dialogs answered Cancel, the bridge on 127.0.0.1.
Claude sees only tabs in windows Claufari opened; yours are never shared with it.

**Weaker than the full version:**

- **The two permissions are not only for Claufari.** Any app you allowed to control Safari can,
  with that box ticked, run code in any tab, signed in as you. macOS gives the permission to the
  program that starts Claufari: the Claude app, or your terminal. So a command Claude runs there
  could reach your tabs without Claufari's question. Your client's own question before it runs
  a command is what stands in between. Untick the box when you do not use the quick start.
- **The page can notice and interfere.** Claufari's code runs in the page's own world, not in one
  kept apart. A page can see it, change what it reports about that page, and fake a press of
  Stop. It cannot reach other tabs, answer the site question, or resume after a Stop.
- **Secrets in requests** are hidden in the page before Claude sees them, but the code that does
  so is within the page's reach. It is the page's own data either way.
- **Kept answers** ("Always") are in a file only your user can read, in Claufari's settings
  folder, with the same keyed hash.

The site question and the window after a Stop are windows of the Mac, not of a web page. No page
and no tool of Claufari can press their buttons.

## Reporting a problem

If you find a way around any of the protections above, please report it privately through
GitHub's "Report a vulnerability" on this repository's Security tab rather than in a public
issue. Include the steps and what you expected to be blocked.
