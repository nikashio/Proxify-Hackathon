**Their words:**

Yes, fix it

**What I did:**

- I changed `nsit lint` so it no longer goes into a subfolder that has its own `.git` (an agent worktree under `.claude/worktrees`, a submodule, a nested clone). The folder lint starts from is never skipped, so a session inside a worktree still lints that worktree.
- I added the eval case `j5-nested-checkouts-not-linted`. It fails on the old code (worktree duplicates reported) and passes on the new.
- I updated the `nsit lint` section of docs/CONTRACT.md and the day-four paragraph in the README.
- I ran all evals (164/164 pass; Tier 1 timing is over its 3 s budget because the machine is loaded, same as before this change), the selftest (passes) and `./check` (no FAIL, 1 WARN about uncommitted worklog entries).
- On the real NextJs-FP checkout, the old lint printed 1,977 lines, 1,976 of them from worktrees. The new lint prints 2 lines, none from worktrees. Inside one of its worktrees the new lint also prints 2 lines.
- I committed the change on this branch. Not merged to main and not pulled into the live plugin copy.

**Files changed:**

- solution/src/lint.mjs
- evals/cases/tier1/JOB_5_CLEANUP_DEDUPLICATION/nested-checkouts-not-linted.json
- docs/CONTRACT.md
- README.md

**Where it stands:**

Done on the branch. Waiting for them to say whether to ship it (merge to main and update the live copy).
