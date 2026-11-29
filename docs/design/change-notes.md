# What changed after an action

After a click, a key press, typing or `form_input`, Claude usually needs to know what the page
did, and until now it had to read the page again to find out. Playwright MCP answers that by
sending the whole page back after every action, which costs many tokens. Claufari sends a few
lines instead, naming only what changed, with references Claude can act on at once.

## What it says

At most six lines, most useful first, about 800 characters in all:

- A dialog that opened or closed: `A dialog opened: "Sign in": textbox "Email" [ref_12], button
  "Continue" [ref_13]` (its first few controls, with references).
- What the page announced: the new text of an alert, a status line or a live region.
- Where the focus went, when it moved somewhere other than where the action put it.
- A menu or list box that opened, with its first items; an expanded or collapsed control.
- New text that appeared (up to three snippets), and controls that are gone.
- A field the page marked invalid (`aria-invalid`).
- After a click that changed nothing at all, not even an attribute: `Nothing on the page changed.`

When the page navigated, the existing "The page navigated to ..." line says it all.

## How

- Right before the action the background page asks the top frame to watch. The content script
  notes the dialogs, menus, live regions, expanded controls and the focused element that are
  showing, and starts a MutationObserver (child lists, text, and the attributes that show,
  hide, expand or invalidate things).
- After the action has settled it asks for the summary. Only changed nodes are examined, so a
  large page costs no more than a small one.
- Not news: Claufari's own outline and pointer; text typed into the field that has the focus;
  hidden elements; scripts and styles; text that was removed and added again unchanged (a
  re-render).
- Changes inside frames from other sites are not seen; the page's own frame is.
- Like everything else read from the page, the lines arrive inside the untrusted-page block.
