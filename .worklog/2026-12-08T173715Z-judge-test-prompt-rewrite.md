- **Their words:**

  > "check of latest plugin version is install and orchestrate opus sonnet grok neon model to test plugin on a clena proejct way it would be test by judges. try to brake it and find edge case if we have any.
  >
  >
  > this can not be perfect obosuly but test this on real proejct you can use any of my real proejct more you use the better review rules i have and test each 6 job as real user would have test it. the goal is to find bugs or to find way this can be further optizme give each agent role differate languages and so on "
  >
  >
  > can you imrpve this promt i will run in a new thread. want this to run for a while we have lot of usage few haures is ok maby run in a gaol loop. does it make sesne. format and fix promt in a way that we get most value possisble before subbmition

- **What I did:**
  - I read the README, `try-plugin`, `check`, `evals/FAILURE_MODES.md`, `solution/.claude-plugin/plugin.json` and four recent work log entries to ground the prompt in what the plugin does and what was already tested.
  - I checked the repo state: local `HEAD` and `origin/main` are both `83ff34a`, the working tree has 9 modified files (41 insertions, 13 deletions) and two new eval cases that are not committed, and an installed copy exists under the plugin cache as `0.1.0`.
  - I rewrote their prompt for a new thread as a time-boxed goal loop: a first step that compares pushed, local, uncommitted and installed versions; test projects (clones of their own repos plus public repos in other stacks); four tester roles on Opus, Sonnet, Grok and Neon; a findings format with a repro; fix rules for the top two severities only; stop conditions; and one final report.
  - I answered that the loop makes sense, and named the changes I made to their idea: test a frozen snapshot, keep private repo copies with Claude testers only, limit fixes to the worst findings, and no push without them.
  - No helper agent was used. I changed nothing in the plugin and ran no tests.

- **Files changed:** `.worklog/2026-12-08T173715Z-judge-test-prompt-rewrite.md` (added). Nothing else.

- **Where it stands:** done. The prompt is in my reply for them to paste into a new thread. The deadline in it (Wednesday 9 December, 09:00 CET) comes from an earlier work log entry, not from a file, so I asked them to correct it if it is wrong.
