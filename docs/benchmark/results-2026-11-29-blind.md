# Blind benchmark, 2026-11-29: Claufari and Claude in Chrome

The [first benchmark](results-2026-11-29.md) had a weakness: one Claude session that knew Claufari picked the tasks,
drove both browsers, and graded them, Chrome first. This one was set up so that nobody with a stake chose the tasks,
drove the browsers or graded the answers. The rules were written down, and the task file's fingerprint recorded,
before any run: [protocol](blind-2026-11-29/protocol.md).

## How

- **Tasks:** a blank Claude Code session (no notes, no instructions, no browser tools, not told which tools take
  part) drew 20 tasks at random from [WebVoyager](https://github.com/MinorJerry/WebVoyager) (Apache-2.0, seed
  recorded) and wrote 10 everyday ones (weather, a tax figure, a park fee, a loan payment, an exchange rate...),
  checking every site and answer: [tasks](blind-2026-11-29/tasks.md), [its brief](blind-2026-11-29/designer-brief.md).
  The sites of the first benchmark were excluded, since Claufari had been tuned on them.
- **Drivers:** one session per tool, the same model (Claude Opus 5.5), the same brief and the task list without
  the pass checks: [brief](blind-2026-11-29/driver-brief.md). Claufari ran as shipped: real clicks off.
- **Grader:** a blank session with the pass checks and both sets of answers under the labels A and B, assigned by a
  coin flip and revealed only after grading; it checked live pages: [grades](blind-2026-11-29/grades.md).

## Results

| | Claude in Chrome | Claufari (Safari) |
|---|---|---|
| Tasks passed | 30 of 30 | 30 of 30 (29 on the strictest reading of task 6) |
| Browser tool calls | 144 | 128 |
| Wall time | about 13 min | about 7 min |

**No difference in tasks passed.** The grader was unsure about one Claufari answer: a recipe's oil amount came
from the page's hidden recipe data, which the driver chose to read with a script, not from the visible list. Even
counted as a fail, one task out of 30 is far from a real difference.

**The calls and time are not a clean comparison.** The Chrome driver had to run inside the Claude desktop app,
because a blank command-line session could not reach Chrome on this Mac. So it carried a much larger setup, and it
ran 13 minutes after the Claufari run. Token counts are left out for the same reason.

## What it shows, and what it does not

- On ordinary look-up tasks drawn at random from a public benchmark, Claufari did as well as Claude in Chrome.
- The tasks were mostly reading and searching, so both tools aced them. This run cannot show gaps in harder
  interaction: rich editors, uploads, drag and drop, dialogs, hover, canvas.
- Each driver's notes of what went wrong are in its answers file. None of Claufari's turned out to be a Claufari
  fault when checked: a script without `return`, and page text read on Google Maps before it had drawn the route.
  Measured afterwards, the text included the route once drawn.

## Next

A second blind set aimed at interaction tasks, from a public benchmark that has them, with both drivers in the same
kind of session.
