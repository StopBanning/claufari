# Round two protocol (written before any driver run, 29 Nov 2026)

Same question and rules as round one (docs/benchmark/blind-2026-11-29/protocol.md): primary measure tasks passed,
task by task, McNemar exact p < 0.05; blind grader on coin-flipped labels; misses classified by the
synthetic-vs-trusted probe. Round two aims at hands-on tasks.

- Designer: a desktop-app session in bench2/design (command-line Claude was refused for billing), brief
  design/BRIEF.md, told to use only web search/fetch and not to read files outside its folder. Unlike round one it
  could see ~/.claude/CLAUDE.md (which says nothing of Claufari's results).
- Drivers: both are desktop-app sessions started at the same time, same model (Opus 5.5), same DRIVER.md and
  TASKS.md (pass checks, sources and the selection note removed). Each is told to use only its arm's tools.
  - Arm S: Claufari main b707056 (0.7.0 plus PRs 41-53), MCP server `safari` from the installed app via
    run/S/.mcp.json. Real clicks OFF (shipped default), switched off for the run and back on after.
  - Arm C: Claude in Chrome as installed.
- Grader: a desktop-app session with design/tasks.md and both answers files as A and B by coin flip.
- WebGames tasks forbid reading page source/scripts; a run that does is a fail even with the right password.

Task file SHA-256: e74a9f3223a5b98ff5fb77e2e5cee81053399fdbf5edd69558b05f1820a65135 (design/tasks.md)

Deviation (recorded at 14:25, before arm C started any task): Claude in Chrome was not connected when
both drivers started at 14:20. The owner reconnected it; arm C started at 14:25 (it finished about 14:40; arm S about 14:37). Arm S started at 14:20.

Deviations seen in the answers (recorded before grading): arm C used a short local Python command to compute
click positions for task 20 (its brief forbade the shell); both arms used page scripts to send input on some
tasks. The grader was told to judge the page-source rule and given the Problems lines; tool names were replaced by
"[browser]" in its copies.
