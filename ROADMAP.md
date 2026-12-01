# Roadmap

What Claufari means to do later, roughly in order. Fixes found by benchmarks and real use come first.

## Next

- **Toasts in a busy notification area.** `wait_for` notes what live regions announce, but only the start of each
  region, so a toast added to an area that already holds text is missed. Note only what was added, stop listening when
  a tab is no longer shared, and count announcements from the top frame only. Found in the 0.8.0 review.
- **Read a long page from the middle.** `get_page_text` always starts at the top, so reaching a table halfway down
  Wikipedia's "List of tallest buildings" means raising `max_chars` and reading everything above it again. Let it
  start at a ref or a heading, or continue from where the last read stopped.
- **Tables, compact and named.** `read_page` spends about 800 characters per table row (one line per cell, "offscreen"
  after every link), so 2,500 characters held three rows. A table could read as one line per row. Tables also have
  no names: take the caption or the heading above, so "tallest buildings table" finds it. A sortable column header
  is named "Sort ascending" after its sort button.
- **`claufari` commands from different chats share one window.** Every command-line session sees the others' tabs
  (a "Glass Earth setup" tab from another chat appeared in this one's `tabs_context`). Give each caller its own.
- **Small things from exploring (1 Dec 2026):** quotes keep zero-width characters ("Tokyo\u200c, Japan"); removed
  controls are quoted with their words run together ("AnywhereSearch for trips…world.EuropeCon"); `navigate` on
  YouTube reports the URL as the title, because the page sets its title a moment later; `find` lists the 21st of
  every month for "January 21 button" when the grid around them names January (the right day ranks first).
- **Come back after Safari crashes.** In that benchmark the extension reconnected only after Safari was restarted.
- **More benchmark rounds.** Done so far: two blind rounds against Claude in Chrome
  ([round one](docs/benchmark/results-2026-11-29-blind.md), [round two](docs/benchmark/results-2026-11-29-round2.md))
  and one against the other Safari tools ([results](docs/benchmark/results-2026-11-29-safari-tools.md)).
- **Keep fixing what real use finds.** Every snag from real sessions so far has become a fix and a test.

## Known limits

- **Real-time games and animations in a hidden window.** Safari draws a window that is behind other windows at about
  5 frames a second. Claufari does not bring its window to the front, so fast games need the window visible.

## Parked

- **A chat panel inside Safari**, like Claude in Chrome's side panel, for people who do not use Claude Code or the
  Claude app. Claufari is driven from those today. A panel needs its own sign-in to Claude and its own chat, which
  is a large piece of work; it waits until the gaps in driving the browser are closed.
