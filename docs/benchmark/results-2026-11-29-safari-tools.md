# Safari tools compared (29 Nov 2026): Claufari, safaridriver, safari-mcp, MCPSafari

Rounds one and two compared Claufari with Claude in Chrome. This round compares Claufari with the other ways an AI
agent can drive Safari today, on round two's hands-on tasks, under the same blind rules. The rules were written down
before any run: [protocol](blind-2026-11-29-safari-tools/protocol.md).

## The tools

- **Claufari** (this project): main at 8717204, built from the code of PR 54. Real clicks were on this time, since
  its setup offers them. In round two they were off.
- **safaridriver --mcp**: Apple's WebDriver with its built-in MCP server, as shipped with Safari 27.2.
- **safari-mcp** 2.24.2 from npm. Its helper was rebuilt from its own Swift source, as its install step does.
- **MCPSafari** 0.4.2 from Homebrew, with its Safari extension.

Each was set up fully, as its own docs say, including the permissions it asks for.

## How

- **Tasks:** round two's 30 tasks, unchanged. 23 were drawn at random from [WebGames](https://webgames.convergence.ai)
  and 7 are on real sites. Nobody on our side picked them: [tasks](blind-2026-11-29-round2/tasks.md).
- **Drivers:** one session per tool, all on the same model (Claude Sonnet 5.5) and the same
  [brief](blind-2026-11-29-safari-tools/driver-brief.md). Each was told to use only its own tool. They ran one at a
  time, since some tools move the real pointer or need Safari in front.
- **Grader:** a blank session saw the four answer sheets as A to D, in an order drawn at random and with tool names
  removed. It worked from the pass checks: [grades](blind-2026-11-29-safari-tools/grades.md),
  [labels](blind-2026-11-29-safari-tools/labels.txt).
- **Reruns:** as the protocol says, every task that one tool passed and another failed was run again under normal
  load by the same driver session.

## Results

| | Claufari | safari-mcp | safaridriver | MCPSafari |
|---|---|---|---|---|
| First try (graded blind) | 26 | **29** | 27 | 28 |
| After reruns | **29** | **29** | **29** | 28 |
| Missed on the first try | 1, 2, 22, 24 | 2 | 1, 2, 17 | 1, 2 |

Task 2 failed for every tool: the product it asks the agent to edit was not in the shop's list for any of them. So
29 is the most any tool reached.

**On the first try, no gap between any two tools is significant.** Claufari against safari-mcp differed on three
tasks, all Claufari misses (McNemar exact test, p = 0.25). Against MCPSafari the split was 2 to 0 (p = 0.5), and
against safaridriver 2 to 1 (p = 1).

**The reruns closed every gap but one.** Claufari passed all three of its reruns (1, 22, 24), and safaridriver
passed both of its own (1, 17). MCPSafari's rerun of task 1 did not finish, because its extension kept disconnecting.
A rerun is a second attempt by a driver that remembers its first, so it favours whoever is rerun. Every tool got one
for each of its disputed misses.

## Claufari's misses, looked into

- **Block Stack (1): a real gap in Claufari.** A physics game where the block has to be held above a line. Since PR
  54, Claufari's drag moves a frame at a time, but it still lets go as soon as it arrives, so the block drops at
  once. The rerun passed by holding the block with a page script for about 3 seconds. The other tools that passed
  also used page scripts (safaridriver's rerun dropped blocks from above one column instead of holding them). Next fix: a hold at the end of a drag.
- **Brick Buster (22): the driver gave up.** On the first try the driver stopped after one screenshot. The other
  three drivers each wrote a page script that steered the paddle. On the rerun Claufari's driver did the same and
  cleared all 70 bricks in about 2 minutes.
- **Wikipedia's first revision (24): an ambiguous question.** The task asks for "the very first revision listed".
  The driver gave the top row of the oldest-revisions page and added the true first edit as a note. The grader
  failed it for leading with the wrong date. On the rerun the driver led with the earliest edit.
- **Heavy load.** Claufari's run was the one that met the worst conditions. Other builds pushed the Mac's load
  average to about 20, and Safari crashed during task 26. The extension came back only after Safari was restarted.

Two tools passed task 18 ("wait 10 seconds, then reload") without waiting, because the page still showed the password
from earlier visits. The grader passed them as the pass check allows, but called those passes weak.

## What else showed up

- **safari-mcp took over the person's windows.** While it ran, it loaded its pages three times in a Safari window the
  person had just opened for themselves.
- **MCPSafari dropped its connection.** Its extension was lost on the first try (task 1) and again throughout the
  rerun, while nobody was using the Mac. Its own check (`mcp-safari doctor`) reported everything fine. Its server ran
  the whole time, but the extension's process had started again at 17:46 and at 18:07, which is during the rerun. So
  Safari, not the person, appears to have stopped and restarted the extension. This was not looked into further.
- **safaridriver works in its own automation window.** That window has none of the person's sign-ins. Turning it on
  takes `sudo safaridriver --enable` and a Safari setting.
- **Most tools needed page scripts for the same things:** pressing and holding, drags that a game must see held,
  real-time games and timed clicks. Built-in drags and holds are where the tools differ, and none of them covers all
  of these.

One flaw in the set-up: all four driver sessions were opened at the start, so every tool's server was running, idle,
during the other tools' runs. Wall times were 17 to 30 minutes per run. They are not a fair comparison: the runs were at different times on a Mac
that was sometimes busy.

## What it shows

On hands-on tasks nobody on our side picked, the four Safari tools come out about even. Claufari was last on the
first try and level with the best after the reruns. No result, either way, is a significant difference. The gap
that is Claufari's own (holding at the end of a drag) is the next fix.
