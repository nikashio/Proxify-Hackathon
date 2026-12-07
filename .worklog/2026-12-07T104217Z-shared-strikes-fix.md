**Their words:**
fix 1 and 2

**What I did:**
I logged the work as T-526 on the board. For 1, I added an opt-in `NSIT_SHARED_STRIKES=1`: a watch guard's first two strikes now go into the committed memory file instead of the local log, so a guard that blocks on one Mac also blocks on the others after a pull. The default stays per machine. CLAUDE.md rules, private memories and another worktree's copy still count locally. I documented it in the README and added the eval case `j6-shared-strikes-follow-the-repo`, which fails on the old `store.mjs` and passes now. The full eval suite passes 162/162 and `./check` shows no FAIL.
For 2, I simulated two Macs with two clones and found no bug. Before the pull, the clone that is behind keeps the rule active, which matches its code. After `git pull` it retires the rule. So I made no code change for 2.
I also found that this Mac's global git ignore has `.claude/memory/`, so shared memories don't travel between Macs at all right now. I reported it and didn't change it. No helper agents. I committed nothing.

**Files changed:**
solution/src/store.mjs, solution/src/events.mjs, README.md, evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/shared-strikes-follow-the-repo.json

**Where it stands:**
Done but not committed. Waiting for them to say commit, and to decide on the global `.claude/memory/` ignore.
