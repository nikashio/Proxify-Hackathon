# Round 3: last fixes, status answer, final report

**Their words:**

> feel like we are overengiering man tell me stat were we stand now can we stop here and submit is it ready if not how much left ?

**What I did:**

- I read the round 3 findings of the five testers I had not read yet (judge5, judge6, blind5, grok3, neon3). The findings and scores are theirs; I did not write them.
- I re-ran their P0 and P1 claims myself with direct hook and CLI calls, on a copy of the round 3 build and on a copy of the current tree in the scratchpad (never in this repo). Reproduced: GR-1, GR-2, NN-1, NN-2 (the php form), NN-4 (the README example), NN-5, J5-1, J5-2, J5-3, J6-1, J6-2, B5-1, B5-2. Not re-run: B5-3 (the tester's own text shows it is warn-first mode working as written), B5-4, NN-3, NN-6.
- I fixed GR-1, GR-2, NN-2, NN-4 (English example only), NN-5 (the session review path only), J5-1, J5-2, J5-3, J6-1, B5-1, B5-2. I committed them as 492fa27.
- Eval cases: two were written and seen failing before the fix (guard spacing and options, piped failure). The new selftest section was seen failing before the fix. Two cases (model-written guard, change of plan) were written after the fix; their failure before the fix I saw only in my direct replays.
- I did not change secrets.mjs. NN-1 (a plain word password said in German or Spanish is saved by a direct `nsit remember`) is still open. I corrected the README sentence that said such sentences are caught.
- I ran the four gates twice: on the tree before the commit and on commit 492fa27 with a clean tree. Both: validate 0, runner 0 (285 of 285), selftest 0, check 0 with one WARN about an older worklog entry that I may not edit.
- When their message arrived I sent a short status (safe to hand in, A and B not met, C met) and said I would finish the batch already written and then stop: no more fix rounds and no confirming round. They asked whether we can stop; they did not tell me to stop. Stopping the loop here is my call.
- I built the final report page from the three rounds of tester scores.
- The background watcher for origin/main hit its time limit and stopped. I checked origin by hand: still 8f4846a, local main is ahead.
- The plugin's own hook kept asking me to record rules with `nsit remember`. I did not run nsit in this repo.
- I did not push and did not reinstall the plugin.

**Files changed:**

- solution/src/match.mjs, cli.mjs, events.mjs, text.mjs, rules-guard.mjs, second-look.mjs
- evals/selftest.mjs
- evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/guard-spacing-options-and-own-alternative.json (new)
- evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/model-written-guard-for-banned-code.json (new)
- evals/cases/tier2/JOB_4_ERROR_LEARNING/piped-failure-that-cannot-run.json (new)
- evals/cases/tier2/BEHAVIORAL_INTEGRATION/change-of-plan-names-one-banned-thing.json (new)
- README.md, docs/CONTRACT.md
- this worklog entry

**Where it stands:**

Not finished against the goal, and stopped. A is not met: 6 of the 21 round 3 P0 and P1 claims are open (NN-1, B5-3, J6-2, B5-4, NN-3, NN-6). B is not met: the round 3 lowest score per job was 7, 4, 6, 4, 4, 3, and the two commits after that build were not scored by fresh testers. C is met on 492fa27. The reserved projects were never used. Waiting for them: whether to push and hand in.
