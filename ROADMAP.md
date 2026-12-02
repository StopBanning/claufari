# Roadmap

What Claufari means to do later, roughly in order. Fixes found by benchmarks and real use come first.

## Next

- **Update by itself.** `claufari update` works only when someone types it, and a person who is not a developer
  never will. Once a day, check GitHub for a newer release; when there is one and Safari is not being driven, pull,
  build, sign and install it, keep the old version if the build fails, and show a short "Claufari updated to x.y.z"
  note. The build signs on the Mac it runs on, so this needs the free Apple ID certificate set up once at install.
- **What changed, inside shadow roots.** On MDN, typing in the search box brings suggestions inside a web component,
  and the change report says nothing: it watches the page but not open shadow roots.
- **Toasts in a busy notification area.** `wait_for` notes what live regions announce, but only the start of each
  region, so a toast added to an area that already holds text is missed. Note only what was added, stop listening when
  a tab is no longer shared, and count announcements from the top frame only. Found in the 0.8.0 review.
- **Tables, compact and named.** `read_page` spends about 800 characters per table row (one line per cell, "offscreen"
  after every link), so 2,500 characters held three rows. A table could read as one line per row. Tables also have
  no names: take the caption or the heading above, so "tallest buildings table" finds it. A sortable column header
  is named "Sort ascending" after its sort button.
- **Suggestions that arrive after typing.** On weather.gov, typing "Gainesville, FL" brought ten suggestions a moment
  later (the page waits, then asks a geocoding service), after the typing report was written, so it said nothing about
  them. Wait briefly for requests the page starts just after the last key, as clicks wait for theirs.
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
