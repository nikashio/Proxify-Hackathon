- **Their words:**
  - yes marge to main and update install plugin

- **What I did:**
  - I committed the queue of unsaved rules, the restated-rule steer, the research report and the worklog on the branch (743bdb4).
  - origin/main had 4 new commits from another session: catching reworded duplicate rules, ignoring system reminders and PR-watch updates, and shared guard strikes. I merged them. Two conflicts:
    - In events.mjs both sides added names to the same text import; I kept both.
    - In the contract's SessionStart and UserPromptSubmit rows, both sides had edited the same lines; I kept main's PR-watcher and system-reminder sentences beside my text.
  - I made `restates()` use main's new `userWords()` so system reminders never count as the user restating a rule. I also moved `durableSignal`'s doc comment back above the function: main's commit had separated them, which added one type error. Then I updated the case counts to 169.
  - Merged suite: 169 of 169, selftest passed, type errors back to the same 7 as before, `./check` all good. I pushed to origin/main (81f6494).
  - I pulled the installed copy (`~/.t3/projects/nsit-live`, which `claude plugin list` shows the plugin is read from) and ran the Job 1 cases against it: 26 of 26.
  - Running `nsit proposals` on this repo's real history showed one wrong entry: a miss an older version had logged for a forked-session system reminder. I made the queue skip clips that start with a tag or read as sent by a tool or agent, and added that to an eval case. That case fails on the old copy and passes on the new one. Full suite 169 of 169. I pushed (6889572), pulled the installed copy again, and `nsit proposals` now says nothing is waiting here.
  - I marked board task T-527 done, agent-tested.

- **Files changed:** solution/src/proposals.mjs, solution/src/text.mjs, solution/src/events.mjs, docs/CONTRACT.md, README.md, evals/README.md, evals/cases/tier2/JOB_1_DECISION_PRESERVATION/flipped-rule-stays-proposed-despite-bad-history.json, plus the merge of origin/main and the earlier work, all now on main; the installed copy in ~/.t3/projects/nsit-live pulled to 6889572; this entry.

- **Where it stands:** done. Merged to main and installed; running sessions pick it up at their next start or `/reload-plugins`.
