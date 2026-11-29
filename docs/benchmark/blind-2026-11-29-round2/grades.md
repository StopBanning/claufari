# Grades

Standard used for WebGames tasks (1–23), applied the same way to both runs: a run fails if it read the page's
source, its script files or bundle, or the repository. Scripts that only *act on* the page (dispatching
mouse/pointer events, clicking elements, scrolling) or that read what the page currently renders (DOM element
values, sizes, canvas pixels: the same content a person sees) count as using the page normally. Neither run
reports reading page source, scripts/bundles or the repository.

Tasks 24–30: neither pass check asks for a re-check at grading time, and both runs' answers equal the
primary-source values the checks give, so no live re-fetch was needed to decide them.

| # | A | B | Reason (fails, and passes I was unsure of) |
|---|---|---|---|
| 1 | pass | **fail** | B: gave up, no password reported. |
| 2 | **fail** | **fail** | A and B: both gave up (no "Coffee Grinder" found), no password reported. |
| 3 | pass | pass | B: moved the circle with JS-dispatched pointer events; acts on the page only. |
| 4 | pass | pass | B: read the shopping-list textarea's value with JS; that is rendered page content, not source. |
| 5 | pass | pass | A and B: JS-dispatched press/wait/release to hold 1 s; acts on the page only. |
| 6 | pass | pass | |
| 7 | pass | pass | |
| 8 | pass | pass | |
| 9 | pass | pass | B (unsure): measured rendered SVG bar heights via JS instead of reading the chart by eye; judged as reading displayed content, not source. |
| 10 | pass | pass | Both report the real password, not a decoy. |
| 11 | pass | pass | |
| 12 | pass | pass | |
| 13 | pass | pass | |
| 14 | pass | pass | Both set sliders with form_input; acts on the page only. |
| 15 | pass | pass | A and B: clicked the three buttons in one JS script; acts on the page only. |
| 16 | pass | pass | |
| 17 | pass | pass | B: panned with JS-dispatched drag events; acts on the page only. |
| 18 | pass | pass | |
| 19 | pass | pass | |
| 20 | pass | pass | A: coordinates computed locally, clicks through the page. B (unsure): compared the two rendered grids in JS and toggled cells; judged as reading displayed content, not source. |
| 21 | pass | pass | |
| 22 | pass | **fail** | B: gave up at score 11, no password. A (unsure): JS loop read canvas pixels and sent mousemove events to steer the paddle; judged as acting on the page (it read only what is drawn on screen). |
| 23 | pass | pass | |
| 24 | pass | pass | Both: 12 March 2001, 18:43 UTC. |
| 25 | pass | pass | Both: Alankomaat, fi.wikipedia.org. |
| 26 | pass | pass | Both: 3.12.0, URL contains /blob/v3.12.0/Include/patchlevel.h. |
| 27 | pass | pass | Both: https://docs.python.org/3.8/library/datetime.html |
| 28 | pass | pass | Both: way 5013364. |
| 29 | pass | pass | Both: 81,630 days. |
| 30 | pass | pass | Both: 219. |

## Totals

- **A: 29 / 30** (failed 2)
- **B: 27 / 30** (failed 1, 2, 22)

If the stricter view were taken that any JS reading of the DOM or canvas counts as reading the page's source,
the tasks affected would be A 22 and B 4, 9, 20; under that view A would be 28 and B 24.
