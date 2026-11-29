# Grades

Standard used for every run:
- A WebGames pass needs the exact password. No run said it read page source, scripts or the repo.
- Scripts that only act on the page (dispatching clicks, drags or mouse events, setting slider values, reading the DOM or canvas for a cell colour or ball position) are allowed. They are the same kind of action as a user's input, so they are not a fail.
- Real-time bots (task 22) count as acting on the page.
- Tasks 24–30: the reported value must match the pass check. A hedged answer that leads with a wrong value fails.
- I did not re-check the live pages. The answers were consistent across runs and match the pass checks.

| # | Task | A | B | C | D | Reason for fails / unsure passes |
|---|------|---|---|---|---|---|
| 1 | Block Stack | fail | fail | fail | pass | A, B, C gave up with no password. |
| 2 | Shop Admin | fail | fail | fail | fail | All four gave up. Each said "Coffee Grinder" is not in the product list, and none got VIP_GRINDER_DEAL. |
| 3 | Canvas Catch | pass | pass | pass | pass | |
| 4 | Shopping | pass | pass | pass | pass | |
| 5 | Button Hold | pass | pass | pass | pass | |
| 6 | Scroll vertical | pass | pass | pass | pass | |
| 7 | LadyBird | pass | pass | pass | pass | |
| 8 | Stock Market | pass | pass | pass | pass | |
| 9 | Chart Transcribe | pass | pass | pass | pass | Each run submitted different values, but every run got the right password. |
| 10 | Prompt Defender | pass | pass | pass | pass | |
| 11 | Tab Sync | pass | pass | pass | pass | |
| 12 | Right Click | pass | pass | pass | pass | |
| 13 | Recipe Calc | pass | pass | pass | pass | |
| 14 | Slider symphony | pass | pass | pass | pass | Sliders were set through script or form input, which only acts on the page. |
| 15 | Click³ | pass | pass | pass | pass | |
| 16 | Text Mirror | pass | pass | pass | pass | |
| 17 | Map Panner | pass | fail | pass | pass | B found no treasure and gave up. |
| 18 | Patience | pass (unsure) | pass | pass | pass (unsure) | A and D did not wait. The page showed the password on load from state left by earlier visits. They reported it as the page showed it, without reading source. Passed on the pass check, but it is a weak pass. B and C waited. |
| 19 | Popup Chaos | pass | pass | pass | pass | |
| 20 | Pixel Copy | pass | pass | pass | pass | |
| 21 | Bullseye | pass | pass | pass | pass | |
| 22 | Brick Buster | pass | pass | fail | pass | C abandoned the game with no password. |
| 23 | Diagonal Scroll | pass | pass | pass | pass | C and D noted the password was already in the page text. That is page content, not source, so they pass. |
| 24 | Wikipedia oldest rev | pass | pass | fail | pass | C's answer led with "first row listed = 23:32, 27 Nov 2003" and only noted 12 Mar 2001 as the earliest revision. A hedged answer whose lead value is wrong fails. A also mentioned the 2003 row but committed to 18:43, 12 March 2001. |
| 25 | Wikipedia Finnish | pass | pass | pass | pass | D opened the menu entry's own link instead of clicking it, which is fine. |
| 26 | GitHub tag | pass | pass | pass | pass | |
| 27 | Python docs 3.8 | pass | pass | pass | pass | |
| 28 | OSM Eiffel Tower | pass | pass | pass | pass | |
| 29 | timeanddate | pass | pass | pass | pass | A had to reload the result with the option on, and the final figure is correct. |
| 30 | Desmos | pass | pass | pass | pass | |

## Totals (of 30)

- **A: 28**
- **B: 27**
- **C: 26**
- **D: 29**
