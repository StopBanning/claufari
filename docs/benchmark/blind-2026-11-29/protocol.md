# Benchmark protocol (written before any run, 29 Nov 2026)

Question: on tasks nobody on our side picked, how does Claufari (Safari) compare with Claude in Chrome, and is each
gap Safari's or Claufari's?

## Who does what (none of them sees the owner's notes, CLAUDE.md or memory)

- **Designer:** a blank Claude Code session (`claude -p` in an empty folder, `--setting-sources project`,
  `--strict-mcp-config` with no servers). Brief: `design/BRIEF.md`. It is not told which tools take part.
- **Drivers:** one blank session per arm, same model (Claude Opus 5.5, the CLI default), same brief
  (`run/DRIVER.md`), the task list without pass checks, and only that arm's browser tools. Web search and fetch,
  shell and other tools are not allowed. Both arms run at the same time, tasks in the same order.
  - Arm S: Claufari 0.7.0, loaded as an MCP server named `safari`, in Safari 27.2. Shipped defaults: real clicks
    OFF (the owner's Mac has them on; switched off for the run, back on after).
  - Arm C: Claude in Chrome (`--chrome`), as installed, in Chrome.
- **Grader:** a blank session given the tasks with pass checks and each arm's answers under labels A and B (which is
  which decided by a coin, `python3 -c "import random; print(random.choice('SC'))"`, recorded here only after
  grading). It may check live pages with web fetch. Each task: pass or fail, one line why.

## Measures

- **Primary:** tasks passed per arm, compared task by task. A difference counts only if McNemar's exact test on the
  tasks one arm passed and the other failed gives p < 0.05. With 30 tasks, a gap of 2 or 3 is not a result.
- **Secondary:** tool calls per task and tokens per arm, from each driver's transcript (stream-json); wall time.
- Tasks one arm passed and the other failed are rerun twice for both arms; the majority counts.

## Classifying each task Claufari fails and Chrome passes

1. Claufari's own error message, if it names the mechanism.
2. A probe: the same step by synthetic DOM events (all a Safari extension has) and by trusted input (Claufari's
   real-click helper). Neither works: WebKit. Only trusted input works: the extension API (Chrome's tool has the
   debugger). Synthetic works: Claufari's bug.

## Not changed after this point

The task file's SHA-256 is recorded below when the designer finishes, before any driver runs. Fixes made after the
run do not change this run's numbers; a rerun after fixes reruns both arms on the same tasks.

Task file SHA-256: 3d4335eaffc369904652e4778c78e18c5194ef65eabb29baad273d19c78d50fc (design/tasks.md, 2026-11-29 11:37)

State at the run (recorded before the drivers start): Claufari has "Allow everything" on (no per-site prompts);
Claude in Chrome as installed on this Mac. Real clicks switched off for the run with `claufari real-clicks off`.

Deviation (recorded before the Chrome run): `claude -p --chrome` from the command line could not reach Chrome
(list_connected_browsers returned [] with and without user settings, same account). Chrome answers only through the
desktop app. So arm C's driver is a desktop-app session started in an empty folder (run/C, no memory there), with
the same DRIVER.md and TASKS.md and told to use only the Chrome tools. Unlike arm S it sees ~/.claude/CLAUDE.md
(which names claufari only as a repo) and has the Safari tools loaded but forbidden. Arm S ran 11:38-11:45; arm C
runs later the same day, so live pages may have moved; the grader checks each arm against its own run time.
