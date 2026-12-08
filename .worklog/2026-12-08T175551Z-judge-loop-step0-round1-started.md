# Judge loop: step 0 done, round 1 testers started

- **Their words:**

  > GOAL
  > A judge spends an hour trying to break the never-say-it-twice plugin on a
  > project they picked, and finds nothing. Each of the 6 jobs works the first
  > time, in front of them, with no setup. Run this as a goal loop (use the
  > goal-loop skill). You orchestrate and judge. Helpers do the testing.

  [pasted: the rest of that prompt, about 110 lines: when the goal is met (A, B, C), when to stop, step 0, test projects, the testers table, how to test, findings format, each round, fix rules, final report]

  > want to run this agent in a way that they should not know about plugin code they should jsut now rule job it have but try to test withiyt reading plugin code run few agents this like that ok

- **What I did:**
  - I loaded the goal-loop skill. I did not ask for a contract approval, because the prompt already gives the stop conditions and says not to stop for things I can decide. I started the 6 hour clock at 17:39:48Z.
  - Step 0.1: I compared origin/main, local HEAD, the working tree and the installed copy in the plugin cache. At the start origin/main and HEAD were the same. The installed copy is an old snapshot from 4 Dec, installed from another local checkout, and it lacks the slash commands and 7 source files.
  - Step 0.2: I ran the four gates (plugin validate, evals runner, selftest, ./check) on 5990379 and again on 8f4846a. All pass, 257 of 257 cases. ./check has 2 WARN (uncommitted worklog entries, a personal path in an older entry).
  - Step 0.3: I installed the plugin from the GitHub marketplace into a clean config folder in my scratchpad and ran real sessions there, and ran real sessions through ./try-plugin. On both paths the hooks fire, the memory skill is listed and loads, and the three slash commands answer. For the clean folder I passed the login token from the keychain to the test process in memory only.
  - While I worked, a note arrived from another session (sent by its agent, not typed by the person): origin/main had moved to 8f4846a (saves need no approval, missing Node fails quietly, tool bans stay global). I checked it with git, fast-forwarded local main, reran the gates and took a new frozen copy.
  - I found that a marketplace install that already exists does not get new code: the version in plugin.json stays 0.1.0, so `claude plugin update` says it is up to date. After uninstall and install it matched 8f4846a, and a save with default permissions then worked with 0 denials.
  - Step 0.4: I froze solution/ at 8f4846a in the scratchpad for round 1.
  - I cloned 5 of their own repos (remote removed, no env files) and 9 public repos into the scratchpad. 2 of theirs and 2 public are kept unused for the confirming round.
  - I wrote a tester brief and started 5 helper agents for round 1: one Opus (the owner on a normal day), two Sonnet (first-time judges, README only), one Grok (breaker), one Gemini Neon (polyglot). After their second message I wrote a second brief for blind testers who know only the six jobs and may not read the plugin, and started 2 more helpers that way (one Opus, one Sonnet). The helpers are still running; I have no results from them yet.
  - I did not save their second message as a lasting rule: I read it as a steer for this test run.

- **Files changed:** none in the repo besides this entry. Local main was fast-forwarded from 5990379 to 8f4846a (commits made by another session).

- **Where it stands:** not finished. Round 1 is running with 7 helpers. Next I verify their P0 and P1 findings myself, fix, rerun the gates and start round 2.
