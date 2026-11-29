# Design a browser-agent benchmark of hands-on tasks

Several AI browser-control tools will be compared on the same tasks: an AI model drives a real web browser through
the tool and must complete each task. You are designing the task set. You do not know which tools take part, and
should not try to guess or favour any.

An earlier round used tasks that were mostly looking things up, and every tool passed them all. This round needs
tasks that require **doing things on the page**, not only reading it.

## What to produce

`tasks.md` in this folder: about 30 tasks, numbered, each with

- **Start URL** (exact).
- **Task**: what the agent is asked, in plain words.
- **Pass check**: how a grader decides pass/fail objectively from the agent's final report. Strongly prefer tasks
  whose success shows something the agent can copy into its answer (a completion code, password, score or
  confirmation message), or whose end state the agent can read back exactly.
- **Source**: the dataset or benchmark and its task id, or "written".

Then a short note on how you chose them.

## How to choose them

- About 20 to 25 drawn **at random** from a public benchmark of interactive web tasks for agents that is hosted live
  on the web and can be used without an account (look for what exists today; check the licence). Say how you sampled
  (seed, method), and how many you dropped and why.
- About 5 to 10 written by you: ordinary things a person asks a browser assistant to do that need clicking, typing
  or choosing on real public sites, not just reading. Never submit, buy, book, sign in or post: stop at the step
  before, and check by what the page shows.
- Do not pick tasks to suit or to trouble any particular kind of tool.

## Rules

- No sign-in, account, purchase, booking, posting or personal data. No CAPTCHAs.
- Each start URL must load from the United States today (fetch it).
- Each task should take a careful person under 5 minutes.

Write only `tasks.md` in this folder.
