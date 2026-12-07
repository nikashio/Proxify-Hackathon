**Their words:**
(no new message; the helper agent finished and I was called back)

**What I did:**
- The Opus helper agent wrote the fix: a `SubagentStart` hook that gives a starting subagent the active project-wide memories (capped at 1,000 tokens), a shown-once list kept per agent, contract and README updates, an eval driver step for subagents, and 6 new train cases. It reported 5 of the 6 failing against the unmodified plugin and the guard case passing before, as expected.
- I read the source diff, ran `node evals/runner.mjs` myself (208/208, holdout lock verified) and `./check` (no FAIL, 2 WARN: uncommitted worklog entries, and a personal path in an older entry).
- I repeated the live test with three headless Claude Code runs on Sonnet. A subagent now gets the project-wide rules at start; a scoped rule reaches the main agent and the subagent once each, in both orders; a block guard denied `npm install --dry-run left-pad` inside a subagent. In the first repeat run the subagent mistyped the file path, so I reran that order with an absolute path and it passed.
- I marked T-530 as agent tested on the board.

**Files changed:**
- solution/hooks/hooks.json
- solution/src/events.mjs
- solution/src/types.mjs
- docs/CONTRACT.md
- README.md
- evals/README.md
- evals/lib/engine.mjs
- evals/cases/tier1/JOB_3_SCOPED_APPLICATION/subagent-start-gets-global-memories.json
- evals/cases/tier1/JOB_3_SCOPED_APPLICATION/subagent-start-silent-without-globals.json
- evals/cases/tier1/JOB_3_SCOPED_APPLICATION/subagent-scoped-once-per-agent.json
- evals/cases/tier1/JOB_3_SCOPED_APPLICATION/subagent-first-main-still-gets-scoped.json
- evals/cases/tier1/JOB_3_SCOPED_APPLICATION/subagent-start-bounded.json
- evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/block-guard-inside-subagent.json

**Where it stands:**
The fix is done and verified in the working tree. Not committed and not in the installed copy of the plugin: waiting for them to say so.
