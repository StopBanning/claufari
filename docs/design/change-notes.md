# What changed after an action

After a click, a key press, typing or `form_input`, Claude usually needs to know what the page
did, and until now it had to read the page again to find out. Playwright MCP answers that by
sending the whole page back after every action, which costs many tokens. Claufari sends a few
lines instead, naming only what changed, with references Claude can act on at once.

## What it says

At most six lines, most useful first, about 800 characters in all:

- A dialog that opened or closed: `A dialog opened: "Sign in", with textbox "Email" [ref_12],
  button "Continue" [ref_13]` (its first few controls, with references).
- What the page announced: the new text of an alert, a status line or a live region.
- Where the focus went, when it moved somewhere other than where the action put it.
- A menu or list box that opened, with its first items; an expanded or collapsed control.
- New controls, with references (`New: button "Delete" [ref_14]`); new or changed text (up to
  three snippets); controls that are gone.
- A field the page marked invalid (`aria-invalid`).

No lines does not mean nothing happened, and Claufari never says that nothing changed: field
values (a ticked checkbox), shadow roots and frames from other sites are not watched, and a
false "nothing changed" could send Claude to click a toggle a second time. (An early version
said it; the pre-release review found it said after clicks that had changed the page.)

After a real navigation the new page has no watcher and nothing is added to the "The page
  navigated to ..." line; a single-page app changing its route is the same document and is
  described.

## How

- Right before the action the background page asks the top frame to watch. The content script
  notes the dialogs, menus, live regions, expanded controls and the focused element that are
  showing, and starts a MutationObserver for added and removed nodes and text edited in place,
  within caps. An action that fails stops the watch; one that leads to a new address is still
  described (a single-page app changing its route is the same document).
- After the action has settled it asks for the summary. Only changed nodes are examined, so a
  large page costs no more than a small one.
- Not news: Claufari's own outline and pointer; text typed into the field that has the focus;
  hidden elements; scripts and styles; text that was removed and added again unchanged (a
  re-render, compared as plain text so upper-case styling does not count as new).
- "On screen" means as a person sees it: `aria-hidden` and `inert` hide things from assistive
  technology, not from the eye, and a modal sets them on a page that stays in view.
- A live region is quoted by what was added to it, not from its start (a long log).
- Changes inside frames from other sites are not seen; the page's own frame is.
- Like everything else read from the page, the lines arrive inside the untrusted-page block.
