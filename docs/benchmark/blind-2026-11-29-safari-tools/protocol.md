# Safari tools benchmark protocol (written before any run, 29 Nov 2026)

Question: on hands-on tasks nobody on our side picked, how do the Safari automation tools compare: Claufari, Apple's
safaridriver --mcp, safari-mcp and MCPSafari? Claude in Chrome's round-two score (29/30) is the reference.

- Tasks: round two's 30 tasks, unchanged (designer blind; SHA-256 e74a9f3223a5b98ff5fb77e2e5cee81053399fdbf5edd69558b05f1820a65135).
- Versions: Claufari main 8717204 (installed build c14e384 code: 0.7.0 plus PRs 41-54); safaridriver as shipped
  with Safari 27.2; safari-mcp 2.24.2 from npm (helper rebuilt from its own Swift source, signed ad hoc with its
  own stable identifier, as its postinstall does); MCPSafari 0.4.2 (Homebrew cask and formula).
- Set-up: every tool set up fully as its own docs say, including the permissions for real input. So Claufari
  runs with real clicks ON this time (its setup offers it); round two ran it with real clicks off.
- Drivers: one desktop-app session per tool, same model (Sonnet 5.5; switched from Opus before any arm finished, to save weekly usage; the safaridriver arm was stopped a few minutes in and restarted from task 1, its partial Opus answers kept aside as answers-opus-aborted.md and not graded), same DRIVER.md and TASKS.md, told to use only
  that tool. One tool at a time (two of them move the real pointer or need Safari in front), in this order:
  safaridriver, Claufari, safari-mcp, MCPSafari. Nobody uses the Mac during a run.
- Grader: one blank desktop-app session with all four answer sheets under labels A-D in an order drawn at random,
  tool names removed; the key is kept outside its folder until grading is done.
- Measures: tasks passed; McNemar exact test pairwise against Claufari (p < 0.05 counts); misses classified as
  before. Wall time per run is recorded but not a clean comparison.
Arm D (safaridriver) finished; arm S (Claufari, real clicks on) started 15:50.
Deviation (16:09): during arm S the Mac was under heavy load (Rust builds, load average about 20) and Safari crashed during task 26; the driver reconnected and carried on. Tasks one arm passed and another failed get rerun under normal load, as in the round-one protocol.
Arm S finished 16:16 (tasks 26-30 after Safari restart).
Setup checks passed (MCPSafari doctor ok; safari-mcp doctor 6/6). Arm M (safari-mcp) started 16:20.
Observed (16:24): during arm M, safari-mcp opened its pages in the owner's newly opened Safari windows (the front window) three times; the owner was using Safari at the time.
Arm M finished; arm P (MCPSafari) started 16:44.
Grader folder ready (30 entries per run checked); key moved outside.
Arm P finished 17:01.
Reruns (protocol): 17:57 held: load average was 21.8 at 17:57 (Rust builds and agent CLIs running), so reruns wait for load to drop: Claufari tasks 1, 22, 24, then safaridriver task 17; same driver sessions, answers in answers-rerun.md.
Reruns started 18:01, load: { 5.17 11.27 9.61 }
Claufari rerun done 18:07 (load ~6): tasks 1, 22, 24 all passed by the pass checks; task 1 and 22 via in-page scripts, as the other tools did. Second attempts, so a learning effect is possible. For the same chance, every tool's discordant misses are rerun: safaridriver 1 and 17, then MCPSafari 1.
safaridriver rerun done 18:09: tasks 1 and 17 passed. MCPSafari task 1 rerun started.
MCPSafari rerun done 18:11: task 1 not completed; its extension kept disconnecting ('No Safari extension connected') and tab ids vanished. Reruns finished.
