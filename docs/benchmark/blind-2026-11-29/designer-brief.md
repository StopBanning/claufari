# Design a browser-agent benchmark

Several AI browser-control tools will be compared on the same tasks: an AI model drives a real web browser through
the tool and must complete each task. You are designing the task set. You do not know which tools take part, and
should not try to guess or favour any.

## What to produce

`tasks.md` in this folder: 30 tasks, numbered, each with

- **Start URL** (exact).
- **Task**: what the agent is asked, in plain words, as a person would ask it.
- **Pass check**: how a grader decides pass/fail from the agent's final answer, objectively. For answers that can
  change over time, say how the grader verifies them at grading time (for example: "the title of the top story on
  <url> at grading time, give or take a change within the hour"). Pin Wikipedia articles to a fixed revision
  (`https://en.wikipedia.org/w/index.php?title=...&oldid=...`).
- **Source**: where the task came from (dataset name and task id, or "written").

Then a short note on how you chose them.

## How to choose them

- About 20 tasks drawn **at random** from a public benchmark of live-web tasks for browser agents (for example
  Online-Mind2Web or WebVoyager; check which is available and its licence). Say how you sampled (seed, method).
  Drop and redraw any task that breaks the rules below, and say how many you dropped and why.
- About 10 written by you: ordinary things people ask a browser assistant to do. Do not aim them at any particular
  technical feature.
- Spread over different kinds of sites. Each task should take a careful person under 5 minutes.

## Rules for every task

- No sign-in, no account, no purchase, no booking, no posting or sending anything, no personal data entered.
  Filling a form without submitting it is fine, as is submitting on a site made for practice.
- No CAPTCHAs or sites known to block automated browsers.
- Public sites that work from the United States today. Check that each start URL loads (fetch it).
- Do not use these sites at all (an earlier benchmark used them): en.wikipedia.org/wiki/Reykjav%C3%ADk,
  developer.mozilla.org, news.ycombinator.com, github.com/microsoft/playwright, books.toscrape.com,
  quotes.toscrape.com, the-internet.herokuapp.com, httpbin.org, demoqa.com, quilljs.com.

Write only `tasks.md` in this folder. Do not change anything else.
