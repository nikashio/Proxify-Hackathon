- **Their words:**
  > Yes, fix both

- **What I did:**
  Duplicates: `nearDuplicate` missed the Mac mini rule that was saved twice, because the new one only added a clause (word overlap 0.44). I added a third test: the shorter rule has 10 or more content words and 0.65 of them are in the other rule. I ran it over 290,000 pairs of real CLAUDE.md lines and memories on this machine first, and it flags only that one pair. New eval case `j5-restated-rule-with-added-clause`: it fails on the old code and passes on the new.
  Collector: the "repeated rule" was T3 Code's PR-watch update, which arrives as a user prompt. I added it to the plugin's machine-sent filter, exported that filter, and made the collector skip machine-sent and pasted text when it counts silent rules and repeats. Timed-out hooks now get their own column instead of counting toward hook p95.
  When I reran the collector, it surfaced a real plugin bug from today. A forked side chat's first prompt carries a system reminder saying "continue from here on whatever they ask", and the plugin nudged and held Stop on the prompt `pwd`. System reminders are now removed before a prompt is classified or matched. I added 3 steps to `j1-harness-notifications-stay-quiet` (the PR update, the fork notice with `pwd`, and a fork notice followed by a real rule that should still nudge). The case fails on the old code.
  Updated docs/CONTRACT.md and the README. Full eval suite 162/162, self-test passes, `./check` has no FAIL. Tier 1 ran over its 3 s budget, but the old code did too (34.8 s vs 25.6 s): the machine was at load average 89.
  Collector after the fix: 145 candidates down to 98, repeats 13 to 0, silent rules 49 to 12.
  I committed on the branch. I left `.worklog/2026-12-07T103025Z-side-chat-pwd.md` uncommitted: the forked side chat wrote it, not me.

- **Files changed:** solution/src/text.mjs, solution/src/events.mjs, evals/flywheel/collect.mjs, evals/cases/tier1/JOB_5_CLEANUP_DEDUPLICATION/restated-rule-with-added-clause.json, evals/cases/tier2/JOB_1_DECISION_PRESERVATION/harness-notifications-stay-quiet.json, docs/CONTRACT.md, README.md, this entry and the previous one.

- **Where it stands:** done and committed on claude/usage-logs-review-a1e590. Not pushed or merged, and the live plugin copy (`~/.t3/projects/nsit-live`) isn't updated yet.
