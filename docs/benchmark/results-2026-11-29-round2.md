# Blind benchmark, round two (29 Nov 2026): hands-on tasks

Round one ([results](results-2026-11-29-blind.md)) used look-up tasks and both tools passed all 30. This round asked
for tasks that need doing things on the page. Same set-up: nobody with a stake picked the tasks, drove the browsers
or graded the answers, and the rules and the task file's fingerprint were written down before any run:
[protocol](blind-2026-11-29-round2/protocol.md).

## How

- **Tasks:** a blank session drew 23 tasks at random from [WebGames](https://webgames.convergence.ai) (Convergence,
  Apache-2.0, seed recorded): dragging, sliders, timed clicks, right-clicks, pop-ups, two synced tabs, canvas games.
  Each shows a password when solved. It also wrote 7 tasks on real sites (Wikipedia, GitHub, Python docs,
  OpenStreetMap, a date calculator, Desmos): [tasks](blind-2026-11-29-round2/tasks.md).
- **Drivers:** one session per tool, same model (Claude Opus 5.5), same brief, at the same time (Chrome 5 minutes
  later: its extension had to be reconnected). Claufari as shipped: real clicks off.
- **Grader:** a blank session with both answer sheets as A and B by coin flip, tool names removed:
  [grades](blind-2026-11-29-round2/grades.md).

## Results

| | Claude in Chrome | Claufari (Safari) |
|---|---|---|
| Tasks passed | 29 of 30 | 27 of 30 |
| Failed | 2 (Shop Admin: the product to edit was not in the list, for both) | 1 Block Stack, 2 Shop Admin, 22 Brick Buster |

Chrome passed two tasks Claufari failed, and none the other way. Two of 30 is not a significant difference
(McNemar exact test, p = 0.5), but both misses were looked into:

- **Block Stack (Claufari's fault, fixed).** A physics game (Matter.js) reads the mouse once per drawn frame.
  Claufari's drag sent press, moves and release in one instant, so the game never saw the button held. Measured on
  the live page at 60 frames a second in a visible window, so not Safari. Drags now move one frame per step
  ([#54](https://github.com/StopBanning/claufari/pull/54)); on the live page the block is picked up.
- **Brick Buster (Safari's background throttling).** The driver steered the paddle with a page script, as Chrome's
  did, but Claufari's window was behind other windows and Safari draws such a window at about 5 frames a second, so
  the game ran too slowly to finish. Safari does this to any occluded window; Claufari does not bring its window to
  the front, on purpose. Real-time games need the window visible.

Both drivers used page scripts for timed tasks (a 1-second hold, three clicks in 3 seconds, the brick game); the
grader counted scripts that only act on the page, or read what it shows, as using the page. Chrome's driver also
used a local command to work out click positions for one task, which its brief did not allow; the grader passed it.

## What it shows

On hands-on tasks Claufari is close to Claude in Chrome. The one gap that was Claufari's own is fixed. The other
comes from Safari slowing windows that are hidden, which matters only for real-time games.
