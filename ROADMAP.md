# Roadmap

What Claufari means to do later, roughly in order. Fixes found by benchmarks and real use come first.

## Next

- **Press and hold on a click.** A "hold the button for 1 second" task needed a page script with every Safari tool in
  the [Safari tools benchmark](docs/benchmark/results-2026-11-29-safari-tools.md). Drags can hold since PR 58
  (WebGames Block Stack now passes with Claufari's own drag); a click cannot yet.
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
